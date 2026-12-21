import mongoose from "mongoose";
import { DigitalSubscription } from "../../models/digitalSubscription.models.js";
import { OnlinePTAssignment, OnlinePTPresence, OnlinePTSession } from "../../models/onlinePT.models.js";
import { Trainer } from "../../models/trainer.models.js";
import { User } from "../../models/user.models.js";
import { Physique } from "../../models/physique.models.js";
import { HealthProfile } from "../../models/healthProfile.models.js";
import { ApiError } from "../../utils/ApiError.js";
import { allowanceSummaries, validateAllowanceAdjustment } from "./credits.js";
import { writeAudit } from "./audit.js";
import { date, sessionId, text, validateAllowance } from "./policy.js";
import { locked, publicPerson } from "./sessions.js";

const oid = (value) => new mongoose.Types.ObjectId(sessionId(String(value)));
const restrictions = (profile) => [...new Set([
  ...(profile?.trainingRestrictions ?? []),
  ...(profile?.conditions ?? []).filter(({ status }) => status !== "resolved").flatMap((entry) => entry.trainingRestrictions),
])];

export async function memberProfile(trainer, member) {
  sessionId(member);
  const related = await OnlinePTAssignment.exists({ trainer, member });
  if (!related) throw new ApiError(404, "Assigned member not found");
  const user = await User.findOne({ _id: member, isArchived: { $ne: true } }).select("username avatar gender").lean();
  if (!user) throw new ApiError(404, "Assigned member not found");
  const [fitness, profile, allowances] = await Promise.all([
    Physique.findOne({ user: member }).select("goal heightCm activityLevel fitnessLevel targetWeightKg").lean(),
    HealthProfile.findOne({ user: member, disclosureStatus: "reported", trainingShareWith: trainer })
      .select("trainingRestrictions conditions.trainingRestrictions conditions.status").lean(),
    allowanceSummaries([user._id]),
  ]);
  if (!await OnlinePTAssignment.exists({ trainer, member })) throw new ApiError(404, "Assigned member not found");
  return {
    ...publicPerson(user), gender: user.gender ?? null, fitness,
    trainingRestrictions: restrictions(profile), allowances: allowances.get(String(user._id)) ?? [],
  };
}

export async function adminMemberProfile(member) {
  sessionId(member);
  const user = await User.findById(member).select("username avatar createdAt isArchived").lean();
  if (!user) throw new ApiError(404, "Online PT member not found");
  const [assignment, allowances] = await Promise.all([
    OnlinePTAssignment.findOne({ member }).populate("trainer", "fullName avatar").lean(),
    allowanceSummaries([user._id], null, { includeHistory: true }),
  ]);
  const subscriptions = allowances.get(String(user._id)) ?? [];
  if (!assignment && !subscriptions.length && !await OnlinePTSession.exists({ member })) {
    throw new ApiError(404, "Online PT member not found");
  }
  const { totals } = await performanceReport(null, { member });
  return {
    ...publicPerson(user), trainer: publicPerson(assignment?.trainer), allowances: subscriptions,
    archived: user.isArchived === true, joinedAt: user.createdAt ?? null, totals,
  };
}

export async function sharingPreference(member) {
  const [assignment, profile] = await Promise.all([
    OnlinePTAssignment.findOne({ member }).select("trainer").lean(),
    HealthProfile.findOne({ user: member, disclosureStatus: "reported" })
      .select("trainingShareWith trainingRestrictions conditions.trainingRestrictions conditions.status").lean(),
  ]);
  return {
    hasRestrictions: Boolean(assignment && restrictions(profile).length),
    shared: Boolean(assignment && profile?.trainingShareWith?.equals(assignment.trainer)),
  };
}

export async function shareRestrictions(member, body) {
  if (typeof body?.shared !== "boolean") throw new ApiError(400, "Choose whether to share training restrictions");
  await locked([`member:${member}`], async (tx) => {
    if (!body.shared) {
      await HealthProfile.updateOne({ user: member }, { $unset: { trainingShareWith: 1 } }, { session: tx });
      return;
    }
    const assignment = await OnlinePTAssignment.findOne({ member }).session(tx).lean();
    if (!assignment || String(assignment.trainer) !== body.trainerId) throw new ApiError(409, "Your trainer assignment changed. Refresh and try again");
    const profile = await HealthProfile.findOne({ user: member, disclosureStatus: "reported" }).session(tx);
    if (!restrictions(profile).length) throw new ApiError(409, "There are no training restrictions to share");
    profile.trainingShareWith = assignment.trainer;
    await profile.save({ session: tx });
  });
  return sharingPreference(member);
}

export async function initializeAllowance(admin, id, body) {
  sessionId(id);
  const amount = validateAllowance(body?.allowance);
  const reason = text(body?.reason, 500, "allowance reason");
  const existing = await DigitalSubscription.findOne({ _id: id, category: "ONLINE_PT", paymentStatus: "paid" }).select("user").lean();
  if (!existing) throw new ApiError(404, "Paid Online PT subscription not found");
  await locked([`member:${existing.user}`], async (tx) => {
    const result = await DigitalSubscription.collection.updateOne({
      _id: existing._id, category: "ONLINE_PT", paymentStatus: "paid", sessionAllowance: null,
    }, { $set: { sessionAllowance: amount, updatedAt: new Date() } }, { session: tx });
    if (!result.modifiedCount) throw new ApiError(409, "This subscription already has a fixed allowance");
    await writeAudit(admin, "allowance.initialized", id, { reason, before: { allowance: null }, after: { allowance: amount } }, tx);
  });
  return { id, allowance: amount };
}

export async function adjustAllowance(admin, id, body) {
  sessionId(id);
  const amount = validateAllowanceAdjustment(body?.allowance, 0);
  const reason = text(body?.reason, 500, "allowance reason");
  if (!Number.isSafeInteger(body?.revision) || body.revision < 0) throw new ApiError(400, "Refresh the allowance before editing");
  const existing = await DigitalSubscription.findOne({ _id: id, category: "ONLINE_PT", paymentStatus: "paid" }).select("user").lean();
  if (!existing) throw new ApiError(404, "Paid Online PT subscription not found");
  return locked([`member:${existing.user}`], async (tx) => {
    const row = (await allowanceSummaries([existing.user], tx)).get(String(existing.user))
      ?.find(({ id: subscription }) => subscription === String(existing._id));
    if (!row) throw new ApiError(409, "Only current or upcoming paid allowances can be adjusted");
    if (row.purchased === null) throw new ApiError(409, "Set the original allowance first");
    if (body.revision !== row.revision) throw new ApiError(409, "The allowance changed. Refresh and try again");
    if (amount === row.allocated) return { id, allowance: amount, revision: row.revision };
    validateAllowanceAdjustment(amount, row.reserved + row.consumed);
    const revision = row.revision + 1;
    const change = await DigitalSubscription.updateOne({
      _id: existing._id, user: existing.user, category: "ONLINE_PT", paymentStatus: "paid",
      status: { $in: ["active", "upcoming"] }, endDate: { $gte: new Date() },
    }, {
      $set: { sessionAllowanceOverride: amount, sessionAllowanceRevision: revision },
    }, { runValidators: true, session: tx });
    if (!change.modifiedCount) throw new ApiError(409, "The subscription changed. Refresh and try again");
    await writeAudit(admin, "allowance.adjusted", id, {
      reason, before: { member: existing.user, purchased: row.purchased, allowance: row.allocated },
      after: { member: existing.user, purchased: row.purchased, allowance: amount, reserved: row.reserved, consumed: row.consumed },
    }, tx);
    return { id, allowance: amount, revision };
  });
}

export async function performanceReport(actor, query) {
  const filter = {};
  if (actor || query.trainer) filter.trainer = oid(actor ?? query.trainer);
  if (query.member) filter.member = oid(query.member);
  if (query.from || query.to) {
    const from = date(query.from);
    const to = date(query.to);
    if (to <= from) throw new ApiError(400, "Report end must follow its start");
    filter.startAt = { $gte: from, $lt: to };
  }
  const grouped = await OnlinePTSession.aggregate([
    { $match: filter },
    { $lookup: {
      from: OnlinePTPresence.collection.name, localField: "_id", foreignField: "session", as: "legacyAttendance",
      let: { needsTrainer: { $eq: [{ $ifNull: ["$trainerAttended", null] }, null] }, started: "$startedAt", ended: "$endedAt" },
      pipeline: [
        { $match: { role: "trainer", $expr: { $and: [
          "$$needsTrainer", { $gte: ["$joinedAt", "$$started"] }, { $lt: ["$joinedAt", "$$ended"] },
          { $gt: [{ $ifNull: ["$leftAt", "$$ended"] }, "$joinedAt"] },
        ] } } },
        { $limit: 1 },
      ],
    } },
    { $group: {
      _id: "$trainer", total: { $sum: 1 },
      upcoming: { $sum: { $cond: [{ $in: ["$status", ["scheduled", "live"]] }, 1, 0] } },
      completed: { $sum: { $cond: [{ $eq: ["$status", "completed"] }, 1, 0] } },
      missed: { $sum: { $cond: [{ $eq: ["$status", "missed"] }, 1, 0] } },
      cancelled: { $sum: { $cond: [{ $eq: ["$status", "cancelled"] }, 1, 0] } },
      absentTrainer: { $sum: { $cond: [{ $and: [
        { $eq: ["$status", "missed"] },
        { $not: [{ $ifNull: ["$trainerAttended", { $gt: [{ $size: "$legacyAttendance" }, 0] }] }] },
      ] }, 1, 0] } },
      absentMember: { $sum: { $cond: [{ $and: [{ $eq: ["$status", "missed"] }, { $ne: ["$memberAttended", true] }] }, 1, 0] } },
    } },
  ]);
  const empty = { total: 0, upcoming: 0, completed: 0, missed: 0, cancelled: 0, absentTrainer: 0, absentMember: 0 };
  const totals = { ...empty };
  for (const row of grouped) for (const key of Object.keys(totals)) totals[key] += row[key];
  if (actor || query.member) return { totals };
  const trainers = await Trainer.find(filter.trainer ? { _id: filter.trainer } : {})
    .select("fullName avatar").sort({ fullName: 1 }).lean();
  const assigned = await OnlinePTAssignment.aggregate([
    ...(filter.trainer ? [{ $match: { trainer: filter.trainer } }] : []),
    { $group: { _id: "$trainer", count: { $sum: 1 } } },
  ]);
  const reports = new Map(grouped.map(({ _id, ...values }) => [String(_id), values]));
  const roster = new Map(assigned.map(({ _id, count }) => [String(_id), count]));
  return {
    totals, assignedMembers: assigned.reduce((sum, row) => sum + row.count, 0),
    trainers: trainers.map((item) => ({
      ...publicPerson(item), assigned: roster.get(String(item._id)) ?? 0, ...(reports.get(String(item._id)) ?? empty),
    })),
  };
}
