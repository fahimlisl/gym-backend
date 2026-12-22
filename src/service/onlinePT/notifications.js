import { ApiError } from "../../utils/ApiError.js";
import {
  OnlinePTNotification, OnlinePTPushDevice, OnlinePTOutbox, OnlinePTPresence, OnlinePTSession,
} from "../../models/onlinePT.models.js";
import { date, notificationFor, sessionId } from "./policy.js";
import { expireSession, locked, settleSessionCredit } from "./sessions.js";
import { closeVideo, verifyEndedAttendance } from "./video.js";

export async function processOnlinePTJob(id) {
  const job = await OnlinePTOutbox.findById(id).lean();
  if (!job || job.doneAt) return;
  if (job.dueAt > new Date()) throw new Error("Online PT job is not due");
  const first = await OnlinePTSession.findById(job.session).lean();

  if (job.kind === "close-video") {
    if (first?.endedAt && first.callType) await closeVideo(first);
    await OnlinePTOutbox.updateOne({ _id: id }, { $set: { doneAt: new Date() } });
    return;
  }
  if (job.kind === "verify-attendance") {
    if (first?.endedAt && first.revision === job.revision) await verifyEndedAttendance(first);
    await OnlinePTOutbox.updateOne({ _id: id }, { $set: { doneAt: new Date() } });
    return;
  }

  if (!first) {
    await OnlinePTOutbox.updateOne({ _id: id }, { $set: { doneAt: new Date() } });
    return;
  }

  await locked([`trainer:${first.trainer}`, `member:${first.member}`], async (tx) => {
    const pending = await OnlinePTOutbox.findOne({ _id: id, doneAt: null }).session(tx);
    if (!pending) return;
    const session = await OnlinePTSession.findById(job.session).session(tx);
    const now = new Date();
    if (session && session.revision === pending.revision) {
      if (job.kind === "expire") {
        await expireSession(session, now, tx);
      } else if (job.kind === "settle-credit") {
        await settleSessionCredit(session, tx);
        await session.save({ session: tx });
      } else {
        const message = notificationFor(pending, session, now);
        const alreadyJoined = job.kind === "not-joined" && await OnlinePTPresence.exists({
          session: session._id, role: "member", joinedAt: { $ne: null },
        }).session(tx);
        if (message && !alreadyJoined) {
          await OnlinePTNotification.updateOne({ _id: id }, { $setOnInsert: {
            member: session.member, session: session._id, kind: job.kind, title: message[0], body: message[1],
          } }, { upsert: true, session: tx });
        }
      }
    }
    pending.doneAt = now;
    await pending.save({ session: tx });
  });
}

export async function listNotifications(member, cursor) {
  const filter = { member };
  if (typeof cursor === "string") {
    const split = cursor.lastIndexOf("_");
    const createdAt = date(cursor.slice(0, split));
    const id = eventId(cursor.slice(split + 1));
    filter.$or = [{ createdAt: { $lt: createdAt } }, { createdAt, _id: { $lt: id } }];
  }
  const [records, unread] = await Promise.all([
    OnlinePTNotification.find(filter).select("title body kind session createdAt readAt").sort({ createdAt: -1, _id: -1 }).limit(41).lean(),
    OnlinePTNotification.countDocuments({ member, readAt: null }),
  ]);
  const page = records.slice(0, 40);
  const last = page.at(-1);
  return {
    notifications: page.map(({ _id, session, ...fields }) => ({
      id: _id, sessionId: String(session), ...fields,
    })),
    unread, next: records.length > 40 ? `${last.createdAt.toISOString()}_${last._id}` : null,
  };
}

function eventId(id) {
  if (typeof id !== "string" || !/^[a-f\d]{24}-\d+-[a-z\d-]+$/i.test(id)) {
    throw new ApiError(400, "Invalid notification identifier");
  }
  return id;
}

export async function readNotification(member, id) {
  const result = await OnlinePTNotification.updateOne({ member, _id: eventId(id), readAt: null }, { $set: { readAt: new Date() } });
  if (!result.matchedCount && !await OnlinePTNotification.exists({ member, _id: id })) {
    throw new ApiError(404, "Notification not found");
  }
}

export async function readAllNotifications(member) {
  await OnlinePTNotification.updateMany({ member, readAt: null }, { $set: { readAt: new Date() } });
}

function pushToken(token) {
  if (typeof token !== "string" || token.length > 200 || !/^(?:ExponentPushToken|ExpoPushToken)\[[A-Za-z0-9_-]+\]$/.test(token)) {
    throw new ApiError(400, "Invalid Expo push token");
  }
  return token;
}

export async function savePushDevice(member, mobileSessionId, body) {
  const token = pushToken(body?.token);
  if (!["ios", "android"].includes(body?.platform)) throw new ApiError(400, "Invalid device platform");
  await OnlinePTPushDevice.findOneAndUpdate({ _id: token }, { $set: { member, mobileSessionId, platform: body.platform } },
    { upsert: true, runValidators: true });
}

export async function removePushDevice(member, body) {
  await OnlinePTPushDevice.deleteOne({ _id: pushToken(body?.token), member: sessionId(String(member)) });
}
