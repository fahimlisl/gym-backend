import { StreamClient } from "@stream-io/node-sdk";
import { ApiError } from "../../utils/ApiError.js";
import { OnlinePTSession, OnlinePTPresence, OnlinePTWebhookReceipt } from "../../models/onlinePT.models.js";
import { attendanceSummary } from "./policy.js";
import { changeSession, findLiveSession, liveSessionFor, locked, settleSessionCredit, streamUserId } from "./sessions.js";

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

export async function openVideoRoom(client, session) {
  try {
    const [{ grants }, { app }] = await Promise.all([
      client.video.getCallType({ name: CALL_TYPE }),
      client.getApp(),
    ]);
    if (!privateGrants(grants) || app?.disable_auth_checks !== false || app.disable_permissions_checks !== false) {
      throw new ApiError(503, "Stream must enforce member-only access for Online PT");
    }
    const userIds = participantIds(session);
    await client.upsertUsers(userIds.map((id) => ({ id, role: "user" })));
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
  return changeSession(actor, id, "start", body, "trainer", (session) => openVideoRoom(stream().provider, session));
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

function providerDate(value) {
  const result = value ? new Date(value) : null;
  return result && Number.isFinite(+result) ? result : null;
}

export async function receiveVideoEvent(rawBody, headers) {
  const { provider: client, key } = stream();
  const deliveryId = headers["x-webhook-id"];
  if (headers["x-api-key"] !== key || typeof headers["x-signature"] !== "string" ||
      typeof deliveryId !== "string" || !/^[\w-]{1,128}$/.test(deliveryId) || !Buffer.isBuffer(rawBody)) {
    throw new ApiError(401, "Invalid video webhook");
  }
  let event;
  try {
    event = client.verifyAndParseWebhook(rawBody, headers["x-signature"]);
  } catch {
    throw new ApiError(401, "Invalid video webhook");
  }
  const kinds = ["call.session_participant_joined", "call.session_participant_left", "call.session_ended", "call.ended"];
  if (!kinds.includes(event.type) || typeof event.call_cid !== "string") return;
  const [type, id, extra] = event.call_cid.split(":");
  if (!type || !id || extra !== undefined) return;
  const first = await OnlinePTSession.findOne({ callId: id, callType: type }).lean();
  const timestamp = providerDate(event.created_at);
  if (!first?.startedAt || !timestamp || timestamp < first.startedAt || +timestamp > Date.now() + 60_000) return;

  await locked([`trainer:${first.trainer}`, `member:${first.member}`], async (tx) => {
    if (await OnlinePTWebhookReceipt.exists({ _id: deliveryId }).session(tx)) return;
    const session = await OnlinePTSession.findById(first._id).session(tx);
    if (!session?.startedAt || (session.status !== "live" && !session.endedAt)) return;
    await OnlinePTWebhookReceipt.create([{ _id: deliveryId }], { session: tx });
    const cutoff = session.endedAt ?? session.liveDeadline;
    const at = new Date(Math.min(+timestamp, +cutoff));
    const providerSessionId = typeof event.session_id === "string" && event.session_id.length <= 200 ? event.session_id : null;
    const closureKey = providerSessionId && `closure:${session.callId}:${providerSessionId}`;
    if (event.type === "call.ended") {
      if (session.status === "live") {
        session.endedAt = at;
        session.revision++;
      }
      await OnlinePTPresence.updateMany({ session: session._id, leftAt: null, joinedAt: { $lte: at } },
        { $set: { leftAt: at } }, { session: tx });
    } else if (event.type === "call.session_ended") {
      if (!closureKey) return;
      await OnlinePTWebhookReceipt.updateOne({ _id: closureKey }, { $min: { endedAt: at } }, { upsert: true, session: tx });
      await OnlinePTPresence.updateMany({
        session: session._id, providerSessionId, leftAt: null, joinedAt: { $lte: at },
      }, { $set: { leftAt: at } }, { session: tx });
    } else {
      const participant = event.participant;
      const userId = participant?.user?.id;
      const role = userId === streamUserId("member", session.member) ? "member"
        : userId === streamUserId("trainer", session.trainer) ? "trainer" : null;
      const joined = providerDate(participant?.joined_at);
      if (!role || !joined || joined < session.startedAt || joined > at ||
          !closureKey || typeof participant.user_session_id !== "string" || participant.user_session_id.length > 200) return;
      const closure = await OnlinePTWebhookReceipt.findById(closureKey).select("endedAt").session(tx).lean();
      if (closure?.endedAt < joined) return;
      const leftAt = event.type.endsWith("_left") ? new Date(Math.min(+at, +(closure?.endedAt ?? at))) : closure?.endedAt;
      const visitKey = JSON.stringify([providerSessionId, participant.user_session_id, joined.toISOString()]);
      await OnlinePTPresence.updateOne({ session: session._id, visitKey }, {
        $setOnInsert: { role, providerSessionId, joinedAt: joined },
        ...(leftAt && { $min: { leftAt } }),
      }, { session: tx, upsert: true });
    }
    const visits = await OnlinePTPresence.find({ session: session._id }).session(tx).lean();
    const attendance = attendanceSummary(visits, session.startedAt, session.endedAt ?? new Date(Math.min(Date.now(), +cutoff)));
    session.set(attendance);
    if (session.endedAt) {
      session.status = attendance.actualDurationSeconds > 0 ? "completed" : "missed";
      await settleSessionCredit(session, tx);
    }
    await session.save({ session: tx });
  });
}
