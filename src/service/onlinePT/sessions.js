import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import { ApiError } from "../../utils/ApiError.js";
import { User } from "../../models/user.models.js";
import { Trainer } from "../../models/trainer.models.js";
import { DigitalSubscription } from "../../models/digitalSubscription.models.js";
import {
  OnlinePTAssignment, OnlinePTSession, OnlinePTLock, OnlinePTOutbox, OnlinePTPresence,
} from "../../models/onlinePT.models.js";
import { HealthProfile } from "../../models/healthProfile.models.js";
import { activeOnline as paidOnline, allowanceSummaries, applyCreditOutcome, checkCreditReconciliation, CREDIT_SETTLEMENT_DELAY, reserveCredit } from "./credits.js";
import { writeAudit } from "./audit.js";
import { attendanceSummary, creditOutcome, date, FINAL_STATUSES, REMINDER_MINUTES, sessionId, text, windowFrom } from "./policy.js";

const MINUTE = 60000;
const EARLY_START = 15 * MINUTE;

const names = "fullName avatar experience";
const memberNames = "username avatar";

export function streamUserId(role, id) {
  return `${role}-${id}`;
}

export async function locked(keys, work) {
  const ids = [...new Set(keys)].sort();
  for (const id of ids) {
    try {
      await OnlinePTLock.updateOne({ _id: id }, { $setOnInsert: { revision: 0 } }, { upsert: true });
    } catch (error) {
      if (error.code !== 11000) throw error;
    }
  }
  return mongoose.connection.transaction(async (tx) => {
    for (const id of ids) {
      await OnlinePTLock.updateOne({ _id: id }, { $inc: { revision: 1 } }, { session: tx });
    }
    return work(tx);
  });
}

async function eligible(member, start, end, tx = null) {
  const user = await User.exists({ _id: member, isArchived: { $ne: true } }).session(tx);
  const paid = user && await DigitalSubscription.findOne({ user: member, ...paidOnline(start, end) })
    .sort({ endDate: -1 }).select("endDate").session(tx).lean();
  if (!paid) throw new ApiError(403, "An active Alpha Online subscription must cover this session");
  return paid.endDate;
}

export async function saveAssignment(admin, member, trainer, explanation) {
  const reason = text(explanation, 500, "assignment reason");
  sessionId(member);
  if (trainer !== null) sessionId(trainer);
  return locked([`member:${member}`], async (tx) => {
    const existing = await OnlinePTAssignment.findOne({ member }).session(tx);
    if ((!existing && trainer === null) || (existing && String(existing.trainer) === trainer)) return { member, trainer };
    if (await OnlinePTSession.exists({ member, status: { $in: ["scheduled", "live"] } }).session(tx)) {
      throw new ApiError(409, "Resolve open sessions before changing the assignment");
    }
    if (trainer === null) {
      if (existing) await existing.deleteOne({ session: tx });
    } else {
      const now = new Date();
      await eligible(member, now, now, tx);
      if (!await Trainer.exists({ _id: trainer }).session(tx)) throw new ApiError(404, "Trainer not found");
      await OnlinePTAssignment.updateOne({ member }, { $set: { trainer, assignedBy: admin } },
        { upsert: true, runValidators: true, session: tx });
    }
    await HealthProfile.updateOne({ user: member }, { $unset: { trainingShareWith: 1 } }, { session: tx });
    await writeAudit(admin, "assignment.changed", member, { reason,
      before: { trainer: existing?.trainer ?? null }, after: { trainer },
    }, tx);
    return { member, trainer };
  });
}

export function publicPerson(person) {
  if (!person?._id) return null;
  return {
    id: String(person._id), name: person.fullName ?? person.username ?? "Member",
    avatar: person.avatar?.url ?? null, experience: person.experience ?? null,
  };
}

export async function trainerProfile(member) {
  const now = new Date();
  await eligible(member, now, now);
  const assignment = await OnlinePTAssignment.findOne({ member }).populate("trainer", names).lean();
  return publicPerson(assignment?.trainer);
}

export async function assignedMembers(trainer, query = {}) {
  const assignments = await OnlinePTAssignment.find({ trainer }).select("member").lean();
  const ids = assignments.map((item) => item.member);
  const filter = { _id: { $in: ids, ...(query.after && { $gt: sessionId(query.after) }) }, isArchived: { $ne: true } };
  if (query.q) filter.username = searchPattern(query.q);
  const rows = await User.find(filter).select(memberNames).sort({ _id: 1 }).limit(51).lean();
  const page = rows.slice(0, 50);
  const pageIds = page.map(({ _id }) => _id);
  const [allowances, counts] = await Promise.all([
    allowanceSummaries(pageIds),
    OnlinePTSession.aggregate([
      { $match: { trainer, member: { $in: pageIds }, status: { $in: ["completed", "scheduled", "live"] } } },
      { $group: { _id: { member: "$member", status: "$status" }, count: { $sum: 1 } } },
    ]),
  ]);
  const byMember = new Map();
  for (const { _id, count } of counts) {
    const key = String(_id.member);
    const current = byMember.get(key) ?? { completed: 0, scheduled: 0 };
    current[_id.status === "completed" ? "completed" : "scheduled"] += count;
    byMember.set(key, current);
  }
  return {
    members: page.map((row) => ({
      ...publicPerson(row), allowances: allowances.get(String(row._id)) ?? [],
      counts: byMember.get(String(row._id)) ?? { completed: 0, scheduled: 0 },
    })),
    next: rows.length > 50 ? String(page.at(-1)._id) : null,
  };
}

export function searchPattern(value) {
  const query = text(value, 70, "search");
  return new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
}

export async function assignmentDirectory({ after, q, trainer, history }) {
  if (after) sessionId(after);
  const trainerId = trainer ? sessionId(trainer) : null;
  const membership = history === "true" ? { category: "ONLINE_PT", paymentStatus: "paid" } : paidOnline(new Date());
  const members = await DigitalSubscription.aggregate([
    { $match: { ...membership, ...(after && { user: { $gt: new mongoose.Types.ObjectId(after) } }) } },
    { $group: { _id: "$user" } },
    { $sort: { _id: 1 } },
    { $lookup: {
      from: User.collection.name, localField: "_id", foreignField: "_id", as: "member",
      pipeline: [{ $match: { isArchived: { $ne: true } } }, { $project: { username: 1, avatar: 1 } }],
    } },
    { $unwind: "$member" },
    ...(q ? [{ $match: { "member.username": searchPattern(q) } }] : []),
    ...(trainerId ? [
      { $lookup: { from: OnlinePTAssignment.collection.name, localField: "_id", foreignField: "member", as: "assignment" } },
      { $match: { "assignment.trainer": new mongoose.Types.ObjectId(trainerId) } },
    ] : []),
    { $limit: 51 },
    { $replaceWith: "$member" },
  ]);
  const page = members.slice(0, 50);
  const [assigned, trainers, allowances] = await Promise.all([
    OnlinePTAssignment.find({ member: { $in: page.map(({ _id }) => _id) } }).select("member trainer").lean(),
    Trainer.find({}).select(names).sort({ fullName: 1 }).lean(),
    allowanceSummaries(page.map(({ _id }) => _id)),
  ]);
  const trainerByMember = new Map(assigned.map((item) => [String(item.member), String(item.trainer)]));
  return {
    members: page.map((item) => ({ ...publicPerson(item), trainerId: trainerByMember.get(String(item._id)) ?? null,
      allowances: allowances.get(String(item._id)) ?? [],
    })),
    trainers: trainers.map(publicPerson),
    next: members.length > 50 ? String(page.at(-1)._id) : null,
  };
}

async function ensureWindow(trainer, member, startAt, endAt, currentId, tx) {
  if (startAt <= new Date()) throw new ApiError(400, "Schedule a session in the future");
  const assignment = await OnlinePTAssignment.exists({ trainer, member }).session(tx);
  if (!assignment) throw new ApiError(403, "This member is not assigned to you");
  await eligible(member, startAt, endAt, tx);
  const conflict = await OnlinePTSession.exists({
    ...(currentId && { _id: { $ne: currentId } }),
    startAt: { $lt: endAt },
    $and: [
      { $or: [{ trainer }, { member }] },
      { $or: [
        { status: "scheduled", endAt: { $gt: startAt } },
        { status: "live", liveDeadline: { $gt: startAt } },
      ] },
    ],
  }).session(tx);
  if (conflict) throw new ApiError(409, "The trainer or member already has a session at that time");
}

async function enqueue(session, kind, dueAt, tx) {
  const _id = `${session._id}-${session.revision}-${kind}`;
  await OnlinePTOutbox.updateOne({ _id }, { $setOnInsert: {
    session: session._id, kind, dueAt, revision: session.revision,
  } }, { upsert: true, session: tx });
}

async function enqueueSchedule(session, kind, tx) {
  const now = new Date();
  await enqueue(session, kind, now, tx);
  for (const minutes of REMINDER_MINUTES) {
    const due = new Date(+session.startAt - minutes * MINUTE);
    if (due > now) await enqueue(session, `reminder-${minutes}`, due, tx);
  }
  await enqueue(session, "expire", session.endAt, tx);
}

const actorFilter = (role, id, actor) => ({ _id: sessionId(id), ...(role !== "admin" && { [role]: actor }) });
const bookingLocks = (trainer, member) => [`trainer:${trainer}`, `member:${member}`];

export async function scheduleSession(trainer, body, idempotencyKey, admin = null) {
  const reason = admin ? text(body?.adminReason, 500, "administrative reason") : undefined;
  const member = sessionId(body?.memberId);
  const title = text(body?.title, 100, "session title");
  const { startAt, endAt } = windowFrom(body);
  if (typeof idempotencyKey !== "string" || !/^[a-zA-Z0-9_-]{16,100}$/.test(idempotencyKey)) {
    throw new ApiError(400, "A valid idempotency key is required");
  }
  const fingerprint = JSON.stringify([member, title, startAt, endAt]);
  const id = await locked(bookingLocks(trainer, member), async (tx) => {
    const existing = await OnlinePTSession.findOne({ trainer, requestKey: idempotencyKey }).session(tx);
    if (existing) {
      if (existing.requestFingerprint !== fingerprint) throw new ApiError(409, "This request key was used for a different booking");
      return existing._id;
    }
    await ensureWindow(trainer, member, startAt, endAt, null, tx);
    const { credit } = await reserveCredit(member, startAt, endAt, null, tx);
    const [session] = await OnlinePTSession.create([{
      trainer, member, title, startAt, endAt, callId: randomUUID(),
      requestKey: idempotencyKey, requestFingerprint: fingerprint, credit,
    }], { session: tx });
    await enqueueSchedule(session, "scheduled", tx);
    if (admin) await writeAudit(admin, "session.scheduled", session._id, { reason, after: auditSession(session) }, tx);
    return session._id;
  });
  return sessionDetail(admin ? "admin" : "trainer", admin ?? trainer, String(id));
}

const previews = (query) => query
  .populate("member", memberNames)
  .populate("trainer", names);

export function sessionView(session, visits) {
  return {
    id: String(session._id),
    title: session.title, status: session.status, startAt: session.startAt, endAt: session.endAt,
    startedAt: session.startedAt ?? null, endedAt: session.endedAt ?? null,
    cancellationReason: session.cancellationReason ?? null, remarks: session.remarks ?? null,
    completedAt: session.completedAt ?? null, revision: session.revision,
    member: publicPerson(session.member), trainer: publicPerson(session.trainer),
    memberAttended: session.memberAttended, trainerAttended: session.trainerAttended ?? false,
    actualDurationSeconds: session.actualDurationSeconds,
    creditState: session.credit?.state ?? null,
    creditNeedsReview: Boolean(session.credit?.settledAt && creditOutcome(session) !== session.credit.state),
    ...(visits && {
      presence: Object.fromEntries(["trainer", "member"].map((role) => {
        const rows = visits.filter((item) => item.role === role && item.joinedAt);
        const connected = session.status === "live" && rows.some((row) => !row.leftAt);
        return [role, {
          connected,
          joins: rows.length, reconnects: Math.max(0, rows.length - 1),
          visits: rows.map(({ joinedAt, leftAt }) => ({
            joinedAt, leftAt: leftAt ?? session.endedAt ?? null,
          })),
        }];
      })),
    }),
  };
}

export async function listSessions(role, actor, query) {
  const direction = query.scope === "history" ? -1 : 1;
  const filter = role === "admin" ? {} : { [role]: actor };
  const clauses = [];
  if (role === "trainer") {
    const assigned = await OnlinePTAssignment.distinct("member", { trainer: actor });
    const requested = query.member && sessionId(query.member);
    filter.member = { $in: requested ? assigned.filter((id) => String(id) === requested) : assigned };
  } else if (role === "admin") {
    if (query.member) filter.member = sessionId(query.member);
    if (query.trainer) filter.trainer = sessionId(query.trainer);
  }
  if (query.q) {
    const pattern = searchPattern(query.q);
    if (role === "admin") {
      const [members, trainers] = await Promise.all([
        User.distinct("_id", { username: pattern }), Trainer.distinct("_id", { fullName: pattern }),
      ]);
      clauses.push({ $or: [{ title: pattern }, { member: { $in: members } }, { trainer: { $in: trainers } }] });
    } else filter.title = pattern;
  }
  if (query.scope === "history") filter.status = { $in: FINAL_STATUSES };
  else if (query.scope === "upcoming") filter.status = { $in: ["scheduled", "live"] };
  if (query.status) {
    if (![...FINAL_STATUSES, "live", "scheduled"].includes(query.status)) throw new ApiError(400, "Invalid session status");
    filter.status = query.status;
  }
  if (query.from || query.to) {
    const { startAt, endAt } = windowFrom({ startAt: query.from, endAt: query.to });
    filter.startAt = { $lt: endAt };
    filter.endAt = { $gt: startAt };
  }
  if (typeof query.cursor === "string") {
    const [value, id] = query.cursor.split("_");
    const comparison = direction === 1 ? "$gt" : "$lt";
    clauses.push({ $or: [
      { startAt: { [comparison]: date(value) } },
      { startAt: date(value), _id: { [comparison]: sessionId(id) } },
    ] });
  }
  if (clauses.length) filter.$and = clauses;
  const rows = await previews(OnlinePTSession.find(filter))
    .sort({ startAt: direction, _id: direction }).limit(51).lean();
  const page = rows.slice(0, 50);
  const last = page.at(-1);
  const legacyTrainerVisits = await OnlinePTPresence.find({
    session: { $in: page.filter((row) => row.trainerAttended == null && row.startedAt).map(({ _id }) => _id) },
    role: "trainer",
  }).select("session role joinedAt leftAt").lean();
  return {
    sessions: page.map((row) => sessionView(row.trainerAttended != null ? row : {
      ...row, trainerAttended: attendanceSummary(legacyTrainerVisits.filter((visit) => visit.session.equals(row._id)),
        row.startedAt, row.endedAt ?? new Date()).trainerAttended,
    })),
    next: rows.length > 50 ? `${last.startAt.toISOString()}_${last._id}` : null,
  };
}

export async function sessionDetail(role, actor, id) {
  const row = await previews(OnlinePTSession.findOne(actorFilter(role, id, actor))).lean();
  if (!row || (role === "trainer" && !await OnlinePTAssignment.exists({ trainer: actor, member: row.member?._id }))) {
    throw new ApiError(404, "Session not found");
  }
  const visits = row.startedAt ? await OnlinePTPresence.find({ session: id }).sort({ joinedAt: 1 }).lean() : [];
  return sessionView(row.startedAt ? {
    ...row, ...attendanceSummary(visits, row.startedAt, row.endedAt ?? new Date(Math.min(Date.now(), +row.liveDeadline))),
  } : row, visits);
}

async function markEnded(session, when, tx) {
  const visits = await OnlinePTPresence.find({ session: session._id }).session(tx).lean();
  const attendance = attendanceSummary(visits, session.startedAt, when);
  session.set({
    ...attendance, endedAt: when, status: attendance.actualDurationSeconds > 0 ? "completed" : "missed",
  });
  await settleSessionCredit(session, tx);
  await enqueue(session, "close-video", new Date(), tx);
}

export async function settleSessionCredit(session, tx) {
  applyCreditOutcome(session, new Date());
  if (session.status === "missed" && session.credit?.state === "reserved") {
    await enqueue(session, "settle-credit", new Date(+session.endedAt + CREDIT_SETTLEMENT_DELAY), tx);
  }
}

const auditSession = (session) => ({
  trainer: session.trainer, member: session.member, title: session.title,
  startAt: session.startAt, endAt: session.endAt, status: session.status,
  credit: session.credit?.state, subscription: session.credit?.subscription,
});

export async function changeSession(actor, id, action, body, role = "trainer", openVideoRoom) {
  const admin = role === "admin" ? actor : null;
  const reason = admin ? text(body?.adminReason, 500, "administrative reason") : undefined;
  const filter = actorFilter(role, id, actor);
  const first = await OnlinePTSession.findOne(filter).select("member trainer").lean();
  const trainer = first?.trainer;
  if (!first) throw new ApiError(404, "Session not found");
  await locked(bookingLocks(trainer, first.member), async (tx) => {
    const session = await OnlinePTSession.findOne(filter).session(tx);
    if (!session || (!admin && !await OnlinePTAssignment.exists({ trainer, member: first.member }).session(tx))) {
      throw new ApiError(404, "Session not found");
    }
    const before = admin ? auditSession(session) : null;
    const now = new Date();
    if (action === "start" && session.status === "live") return;
    if (action === "cancel" && session.status === "cancelled") return;
    if (action === "end" && session.endedAt) return;
    if (action === "complete" && session.completedAt) return;
    if (!Number.isInteger(body?.revision) || body.revision !== session.revision) {
      throw new ApiError(409, "The session changed. Refresh it and try again");
    }
    if (action === "edit") {
      if (session.status !== "scheduled" || session.endAt <= now) throw new ApiError(409, "Only scheduled sessions can be edited");
      const title = text(body?.title, 100, "session title");
      const { startAt, endAt } = windowFrom(body);
      if (title === session.title && +startAt === +session.startAt && +endAt === +session.endAt) return;
      await ensureWindow(trainer, session.member, startAt, endAt, session._id, tx);
      const { credit } = await reserveCredit(session.member, startAt, endAt, session, tx);
      session.set({ title, startAt, endAt, credit });
      session.revision++;
      await enqueueSchedule(session, "rescheduled", tx);
    } else if (action === "cancel") {
      if (session.status !== "scheduled" || session.endAt <= now) throw new ApiError(409, "Only scheduled sessions can be cancelled");
      session.set({
        status: "cancelled", cancelledAt: now,
        cancellationReason: body?.reason ? text(body.reason, 500, "cancellation reason") : undefined,
      });
      session.revision++;
      applyCreditOutcome(session, now);
      await enqueue(session, "cancelled", now, tx);
    } else if (action === "start") {
      if (session.status !== "scheduled" || +session.startAt - +now > EARLY_START || session.endAt <= now) {
        throw new ApiError(409, "Start is available from 15 minutes before the session until its scheduled end");
      }
      await eligible(session.member, now, now, tx);
      const { credit, accessUntil } = await reserveCredit(session.member, new Date(Math.min(+session.startAt, +now)), session.endAt, session, tx);
      session.credit = credit;
      const busy = await OnlinePTSession.exists({
        _id: { $ne: session._id },
        $and: [
          { $or: [{ trainer }, { member: session.member }] },
          { $or: [
            { status: "live", liveDeadline: { $gt: now } },
            { status: "scheduled", startAt: { $lt: session.startAt }, endAt: { $gt: now } },
          ] },
        ],
      }).session(tx);
      if (busy) throw new ApiError(409, "The trainer or member has another session in progress or due now");
      const next = await OnlinePTSession.findOne({
        _id: { $ne: session._id }, $or: [{ trainer }, { member: session.member }],
        status: "scheduled", startAt: { $gte: session.endAt },
      }).sort({ startAt: 1 }).select("startAt").session(tx).lean();
      const grace = Math.max(+session.endAt, +now + (+session.endAt - +session.startAt)) + 30 * MINUTE;
      const liveDeadline = new Date(Math.min(grace, +accessUntil, next ? +next.startAt : Infinity));
      const callType = await openVideoRoom(session);
      const startedAt = new Date();
      if (startedAt >= session.endAt || startedAt >= liveDeadline) {
        throw new ApiError(409, "The session window closed while opening video");
      }
      session.set({
        status: "live", startedAt, liveDeadline, callType,
      });
      session.revision++;
      await enqueue(session, "started", startedAt, tx);
      await enqueue(session, "not-joined", new Date(+startedAt + 5 * MINUTE), tx);
      await enqueue(session, "expire", session.liveDeadline, tx);
    } else if (action === "end") {
      if (session.status !== "live") throw new ApiError(409, "Only live sessions can be ended");
      session.revision++;
      await markEnded(session, now, tx);
    } else if (action === "complete") {
      if (!session.endedAt || !["completed", "missed"].includes(session.status)) {
        throw new ApiError(409, "End the session before submitting remarks");
      }
      session.set({
        remarks: body?.remarks ? text(body.remarks, 2000, "trainer remarks") : undefined,
        completedAt: now,
      });
      // Keep the end-call job's revision valid while adding remarks.
    } else if (action === "reconcile-credit" && admin) {
      const result = creditOutcome(session);
      if (!result || !session.credit?.settledAt) throw new ApiError(409, "This session has no settled credit to reconcile");
      if (result === session.credit.state) return;
      await checkCreditReconciliation(session, result, tx);
      session.set({ "credit.state": result, "credit.settledAt": now });
    } else {
      throw new ApiError(404, "Unknown session action");
    }
    await session.save({ session: tx });
    if (admin) await writeAudit(admin, `session.${action}`, session._id, { reason, before, after: auditSession(session) }, tx);
  });
  return sessionDetail(role, actor, id);
}

export async function expireSession(session, now, tx) {
  if (session.status === "scheduled" && session.endAt <= now) {
    session.status = "missed";
    session.endedAt = session.endAt;
    session.revision++;
    await settleSessionCredit(session, tx);
    await session.save({ session: tx });
  } else if (session.status === "live" && session.liveDeadline <= now) {
    session.revision++;
    await markEnded(session, session.liveDeadline, tx);
    await session.save({ session: tx });
  }
}

export async function findLiveSession(role, actor, id) {
  const session = await OnlinePTSession.findOne(actorFilter(role, id, actor))
    .select("trainer member status liveDeadline callId callType credit.subscription").lean();
  if (!session) throw new ApiError(404, "Session not found");
  if (session.status !== "live" || session.liveDeadline <= new Date()) {
    throw new ApiError(409, "The session is not live");
  }
  return session;
}

export async function liveSessionFor(role, actor, id) {
  const session = await findLiveSession(role, actor, id);
  const { member, trainer } = session;
  const subscription = session.credit?.subscription;
  const paid = DigitalSubscription.findOne({
    user: member, ...paidOnline(new Date()), ...(subscription && { _id: subscription }),
  }).select("endDate").lean();
  const [assignment, user, active] = await Promise.all([
    OnlinePTAssignment.exists({ member, trainer }),
    User.exists({ _id: member, isArchived: { $ne: true } }),
    subscription ? paid : paid.sort({ endDate: -1 }),
  ]);
  if (!assignment) throw new ApiError(403, "The trainer is no longer assigned");
  if (!user || !active || (session.credit && !subscription)) {
    throw new ApiError(403, subscription
      ? "The subscription reserved for this session is no longer active"
      : "An active Alpha Online subscription must cover this session");
  }
  return { ...session, accessUntil: active.endDate };
}
