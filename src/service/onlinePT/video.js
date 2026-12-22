import { StreamClient } from "@stream-io/node-sdk";
import { ApiError } from "../../utils/ApiError.js";
import { Trainer } from "../../models/trainer.models.js";
import { User } from "../../models/user.models.js";
import { OnlinePTSession, OnlinePTPresence, OnlinePTWebhookReceipt } from "../../models/onlinePT.models.js";
import { attendanceSummary } from "./policy.js";
import { changeSession, findLiveSession, liveSessionFor, locked, markEnded, settleSessionCredit, streamUserId } from "./sessions.js";
import { providerDate, readFinalAttendance } from "./attendance.js";

const CALL_TYPE = "online_pt";
const MEMBER_PERMISSIONS = new Set(["read-call", "join-call", "send-audio", "send-video"]);
let provider;

function stream() {
  const key = process.env.STREAM_API_KEY;
  const secret = process.env.STREAM_API_SECRET;
  if (!key || !secret) throw new ApiError(503, "Online PT video is awaiting configuration");
  provider ??= new StreamClient(key, secret);
  return { provider, key };
}

const statusOf = (error) => error?.metadata?.responseCode ?? error?.apiError?.status_code;

function privateGrants(grants) {
  if (!grants || typeof grants !== "object" || Array.isArray(grants)) return false;
  const { call_member: member, ...otherRoles } = grants;
  return Array.isArray(member) && member.every((permission) => MEMBER_PERMISSIONS.has(permission)) &&
    new Set(member).size === MEMBER_PERMISSIONS.size &&
    Object.values(otherRoles).every((permissions) => Array.isArray(permissions) && permissions.length === 0);
}

function participantIds(session) {
  return [streamUserId("trainer", session.trainer), streamUserId("member", session.member)];
}

function checkRoom({ call, members }, userIds) {
  if (call?.ended_at) throw new ApiError(409, "The video call has ended");
  if (!Array.isArray(members) || members.length !== userIds.length || userIds.some((id) =>
    !members.some((member) => member.user_id === id && member.role === "call_member" && !member.deleted_at))) {
    throw new ApiError(503, "The private video room has an unexpected participant list");
  }
}

export async function openVideoRoom(client, session, names = []) {
  try {
    const [{ grants }, { app }] = await Promise.all([
      client.video.getCallType({ name: CALL_TYPE }),
      client.getApp(),
    ]);
    if (!privateGrants(grants) || app?.disable_auth_checks !== false || app.disable_permissions_checks !== false) {
      throw new ApiError(503, "Stream must enforce member-only access for Online PT");
    }
    const userIds = participantIds(session);
    await client.upsertUsers(userIds.map((id, index) => ({
      id, role: "user", ...(names[index] && { name: names[index] }),
    })));
    const room = await client.video
      .call(CALL_TYPE, session.callId)
      .getOrCreate({
        members_limit: 3,
        data: {
          created_by_id: userIds[0],
          members: userIds.map((user_id) => ({ user_id, role: "call_member" })),
          settings_override: {
            audio: {
              default_device: "speaker",
              mic_default_on: false,
            },
            video: {
              enabled: true,
              camera_default_on: false,
              target_resolution: {
                width: 1280,
                height: 720,
              },
            },
          },
        },
      });
    checkRoom(room, userIds);
    return CALL_TYPE;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(503, "Could not open the private video room. Check the Stream setup or try again.");
  }
}

export function startVideoSession(actor, id, body) {
  return changeSession(actor, id, "start", body, "trainer", async (session) => {
    const [trainer, member] = await Promise.all([
      Trainer.findById(session.trainer).select("fullName").lean(),
      User.findById(session.member).select("username").lean(),
    ]);
    return openVideoRoom(stream().provider, session, [trainer?.fullName, member?.username]);
  });
}

export async function closeVideo(session) {
  if (!session.callType) return;
  const { provider: client } = stream();
  try {
    await client.video.endCall({ type: session.callType, id: session.callId });
  } catch (error) {
    if (statusOf(error) !== 404) throw error;
  }
}

export async function videoCredentials(role, actor, id) {
  const timings = process.env.ONLINE_PT_PERF === "1" ? {} : null;
  const start = performance.now();
  let step = start;
  const mark = (name) => {
    if (!timings) return;
    const now = performance.now();
    timings[name] = +(now - step).toFixed(2);
    step = now;
  };
  let outcome = "failed";
  try {
    const { callType, callId } = await findLiveSession(role, actor, id);
    mark("sessionMs");
    if (callType !== CALL_TYPE) throw new ApiError(409, "This session has no active video room");
    const { provider: client, key } = stream();
    const room = await client.video.getCall({ type: callType, id: callId, members_limit: 3 }).catch(() => null);
    mark("streamRoomMs");

    // Check access after the provider read, so revocations or an end during that read can still block issuance.
    const current = await liveSessionFor(role, actor, id);
    mark("accessMs");
    if (current.callType !== callType || current.callId !== callId) throw new ApiError(409, "The video room changed");
    if (!room) throw new ApiError(503, "Could not connect to the private video room. Try again.");
    const userIds = participantIds(current);
    checkRoom(room, userIds);
    const userId = role === "trainer" ? userIds[0] : userIds[1];
    const validity = Math.min(300, Math.floor((Math.min(+current.liveDeadline, +current.accessUntil) - Date.now()) / 1000));
    if (validity < 1) throw new ApiError(409, "The session has ended");
    mark("roomCheckMs");
    const token = client.generateUserToken({ user_id: userId, validity_in_seconds: validity });
    mark("tokenMs");
    outcome = "ok";
    return { apiKey: key, callId, callType, userId, token };
  } finally {
    if (timings) console.info("[online-pt-perf] credentials", { ...timings, totalMs: +(performance.now() - start).toFixed(2), outcome });
  }
}

export async function verifyEndedAttendance(first) {
  if (first.status !== "verifying") return;
  const observed = await OnlinePTPresence.distinct("providerSessionId", { session: first._id });
  const { provider: client } = stream();
  const visits = await readFinalAttendance(client, first, observed);
  if (!visits) throw new Error("Final Stream attendance is not ready");
  await locked([`trainer:${first.trainer}`, `member:${first.member}`], async (tx) => {
    const session = await OnlinePTSession.findById(first._id).session(tx);
    if (session?.status !== "verifying" || session.revision !== first.revision) return;
    const recorded = await OnlinePTPresence.find({ session: session._id, joinedAt: { $lt: session.endedAt } })
      .select("providerSessionId role joinedAt leftAt").session(tx).lean();
    if (recorded.some((proof) => (!proof.leftAt || proof.joinedAt < proof.leftAt) &&
      !visits.some((visit) => visit.providerSessionId === proof.providerSessionId && visit.role === proof.role))) {
      throw new Error("Stream attendance is missing a recorded participant");
    }
    if (visits.length) await OnlinePTPresence.bulkWrite(visits.map((visit) => ({
      updateOne: { filter: { session: session._id, visitKey: visit.visitKey }, update: { $set: visit }, upsert: true },
    })), { session: tx });
    const attendance = attendanceSummary(visits, session.startedAt, session.endedAt);
    session.set({
      ...attendance, attendanceVerifiedAt: new Date(),
      status: attendance.actualDurationSeconds > 0 ? "completed" : "missed",
    });
    await settleSessionCredit(session, tx);
    await session.save({ session: tx });
  });
}

const CLOCK_SKEW_MS = 5000;

export function providerVisit(event, session, at) {
  const participant = event.participant;
  const userId = participant?.user?.id;
  const role = userId === streamUserId("member", session.member) ? "member"
    : userId === streamUserId("trainer", session.trainer) ? "trainer" : null;
  const joined = providerDate(participant?.joined_at);
  if (!role || !joined || +joined < +session.startedAt - CLOCK_SKEW_MS || +joined > +at + CLOCK_SKEW_MS ||
    typeof participant.user_session_id !== "string" || !participant.user_session_id || participant.user_session_id.length > 200) return null;
  const joinedAt = new Date(Math.max(+joined, +session.startedAt));
  const visitKey = JSON.stringify([event.session_id, participant.user_session_id, joined.toISOString()]);
  return { role, joinedAt, visitKey };
}

function webhookDiagnostic(result, type) {
  if (process.env.ONLINE_PT_PERF === "1") console.info("[online-pt-webhook]", result, type ?? "");
}

export async function receiveVideoEvent(rawBody, headers) {
  const { provider: client, key } = stream();
  const deliveryId = headers["x-webhook-id"];
  if (headers["x-api-key"] !== key || typeof headers["x-signature"] !== "string" ||
      typeof deliveryId !== "string" || !/^[\w-]{1,128}$/.test(deliveryId) || !Buffer.isBuffer(rawBody)) {
    webhookDiagnostic("invalid-headers");
    throw new ApiError(401, "Invalid video webhook");
  }
  let event;
  try {
    event = client.verifyAndParseWebhook(rawBody, headers["x-signature"]);
  } catch {
    webhookDiagnostic("invalid-signature-or-body");
    throw new ApiError(401, "Invalid video webhook");
  }
  const kinds = ["call.session_participant_joined", "call.session_participant_left", "call.session_ended", "call.ended"];
  if (!kinds.includes(event.type) || typeof event.call_cid !== "string") return;
  const [type, id, extra] = event.call_cid.split(":");
  if (!type || !id || extra !== undefined) return;
  const first = await OnlinePTSession.findOne({ callId: id, callType: type }).lean();
  const timestamp = providerDate(event.created_at);
  if (!first?.startedAt || !timestamp || +timestamp < +first.startedAt - CLOCK_SKEW_MS || +timestamp > Date.now() + 60_000) {
    webhookDiagnostic("session-or-timestamp-rejected", event.type);
    return;
  }

  const result = await locked([`trainer:${first.trainer}`, `member:${first.member}`], async (tx) => {
    if (await OnlinePTWebhookReceipt.exists({ _id: deliveryId }).session(tx)) return "duplicate";
    const session = await OnlinePTSession.findById(first._id).session(tx);
    if (!session?.startedAt || (session.status !== "live" && !session.endedAt)) return "session-unavailable";
    if (session.attendanceVerifiedAt) return "already-verified";
    const cutoff = session.endedAt ?? session.liveDeadline;
    const at = new Date(Math.max(+session.startedAt, Math.min(+timestamp, +cutoff)));
    const providerSessionId = typeof event.session_id === "string" && event.session_id.length <= 200 ? event.session_id : null;
    const closureKey = providerSessionId && `closure:${session.callId}:${providerSessionId}`;
    const participantEvent = event.type.startsWith("call.session_participant_");
    const visit = participantEvent ? providerVisit(event, session, at) : null;
    if (event.type !== "call.ended" && (!closureKey || (participantEvent && !visit))) return "payload-rejected";
    await OnlinePTWebhookReceipt.create([{ _id: deliveryId }], { session: tx });
    if (event.type === "call.ended") {
      if (session.status === "live") {
        session.revision++;
        await markEnded(session, at, tx, false);
      }
      await OnlinePTPresence.updateMany({ session: session._id, leftAt: null, joinedAt: { $lte: at } },
        { $set: { leftAt: at } }, { session: tx });
    } else if (event.type === "call.session_ended") {
      await OnlinePTWebhookReceipt.updateOne({ _id: closureKey }, { $min: { endedAt: at } }, { upsert: true, session: tx });
      await OnlinePTPresence.updateMany({
        session: session._id, providerSessionId, leftAt: null, joinedAt: { $lte: at },
      }, { $set: { leftAt: at } }, { session: tx });
    } else {
      const { role, joinedAt, visitKey } = visit;
      const closure = await OnlinePTWebhookReceipt.findById(closureKey).select("endedAt").session(tx).lean();
      if (closure?.endedAt < joinedAt || joinedAt > cutoff) return "visit-outside-session";
      const leftAt = event.type.endsWith("_left")
        ? new Date(Math.max(+joinedAt, Math.min(+at, +(closure?.endedAt ?? at)))) : closure?.endedAt;
      await OnlinePTPresence.updateOne({ session: session._id, visitKey }, {
        $setOnInsert: { role, providerSessionId, joinedAt },
      }, { session: tx, upsert: true });
      if (leftAt) await OnlinePTPresence.updateOne({
        session: session._id, visitKey, $or: [{ leftAt: null }, { leftAt: { $gt: leftAt } }],
      }, { $set: { leftAt } }, { session: tx });
    }
    const visits = await OnlinePTPresence.find({ session: session._id }).session(tx).lean();
    const attendance = attendanceSummary(visits, session.startedAt, session.endedAt ?? new Date(Math.min(Date.now(), +cutoff)));
    session.set(attendance);
    await session.save({ session: tx });
    return "committed";
  });
  webhookDiagnostic(result, event.type);
}
