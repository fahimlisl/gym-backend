import { DigitalSubscription } from "../../models/digitalSubscription.models.js";
import { OnlinePTSession } from "../../models/onlinePT.models.js";
import { ApiError } from "../../utils/ApiError.js";
import { paidDigitalWindow } from "../mobile/entitlement.service.js";
import { creditOutcome } from "./policy.js";

export const activeOnline = (start, end) => ({ category: "ONLINE_PT", ...paidDigitalWindow(start, end) });
const legacyWindow = (now) => ({
  credit: { $exists: false },
  $or: [{ status: "scheduled", endAt: { $gte: now } }, { status: "live", liveDeadline: { $gte: now } }],
});
const charged = ["reserved", "consumed"];
export function effectiveAllowance(row) {
  if (!Number.isSafeInteger(row.sessionAllowance) || row.sessionAllowance < 1) return null;
  return row.sessionAllowanceOverride ?? row.sessionAllowance;
}

export function validateAllowanceAdjustment(value, committed) {
  if (!Number.isSafeInteger(value) || value < 0) throw new ApiError(400, "Enter a whole number of sessions, zero or more");
  if (value < committed) throw new ApiError(409, `Allowance must cover the ${committed} reserved and used sessions`);
  return value;
}

const same = (a, b) => String(a) === String(b);
const creditPlans = (users, now) => ({
  user: users, category: "ONLINE_PT", paymentStatus: "paid", status: { $in: ["active", "upcoming"] },
  endDate: { $gte: now },
});

function covers(subscription, start, end) {
  return subscription.startDate <= start && subscription.endDate >= end;
}

async function usage(rows, tx) {
  if (!rows.length) return [];
  return OnlinePTSession.aggregate([
    { $match: { "credit.subscription": { $in: rows.map((item) => item._id) }, "credit.state": { $in: charged } } },
    { $group: { _id: { subscription: "$credit.subscription", state: "$credit.state" }, count: { $sum: 1 } } },
  ]).session(tx);
}

export async function reserveCredit(member, start, end, session, tx) {
  const now = new Date();
  const rows = await DigitalSubscription.find({
    ...creditPlans(member, now), sessionAllowance: { $gte: 1 },
  }).select("startDate endDate sessionAllowance sessionAllowanceOverride").sort({ endDate: 1, _id: 1 }).session(tx).lean();
  const counts = await usage(rows, tx);
  const used = new Map(rows.map(({ _id }) => [String(_id), 0]));
  for (const { _id, count } of counts) used.set(String(_id.subscription), used.get(String(_id.subscription)) + count);
  const credit = session?.credit;
  if (credit?.state === "reserved" && used.has(String(credit.subscription))) {
    used.set(String(credit.subscription), used.get(String(credit.subscription)) - 1);
  }

  const uncovered = await OnlinePTSession.find({
    member, ...legacyWindow(now),
    ...(session && { _id: { $ne: session._id } }),
  }).select("startAt endAt").sort({ startAt: 1, _id: 1 }).session(tx).lean();
  const available = (row) => effectiveAllowance(row) > used.get(String(row._id));
  // Existing open bookings retain capacity even if they predate the credit ledger.
  for (const booking of uncovered) {
    const matches = rows.filter((row) => covers(row, booking.startAt, booking.endAt));
    const row = matches.find(available) ?? matches[0];
    if (row) used.set(String(row._id), used.get(String(row._id)) + 1);
  }
  const eligible = rows.filter((row) => covers(row, start, end));
  const preferred = eligible.find((row) => same(row._id, credit?.subscription) && available(row));
  const selected = preferred ?? eligible.find(available);
  if (!selected) {
    throw new ApiError(409, eligible.length
      ? "No Online PT sessions remain for those dates"
      : "A paid subscription with a configured Online PT allowance must cover these dates");
  }
  return { credit: { subscription: selected._id, state: "reserved" }, accessUntil: selected.endDate };
}

export async function allowanceSummaries(members, tx = null, { includeHistory = false } = {}) {
  if (!members.length) return new Map();
  const now = new Date();
  const users = { $in: members };
  const filter = includeHistory
    ? { user: users, category: "ONLINE_PT", paymentStatus: "paid" }
    : creditPlans(users, now);
  const query = DigitalSubscription.find(filter)
    .select("user plan startDate endDate status duration sessionAllowance sessionAllowanceOverride sessionAllowanceRevision")
    .sort({ endDate: 1, _id: 1 }).session(tx);
  if (includeHistory) query.populate("plan", "title");
  const paid = await query.lean();
  const counts = await usage(paid, tx);
  const legacy = await OnlinePTSession.find({ member: { $in: members }, ...legacyWindow(now) })
    .select("member startAt endAt").sort({ startAt: 1, _id: 1 }).session(tx).lean();
  const byMember = new Map();
  const indexed = new Map();
  for (const row of paid) {
    const key = String(row.user);
    if (!byMember.has(key)) byMember.set(key, []);
    const eligible = ["active", "upcoming"].includes(row.status) && row.endDate >= now;
    const view = {
      id: String(row._id), startsAt: row.startDate, expiresAt: row.endDate, upcoming: row.startDate > now,
      eligible, status: eligible ? row.startDate > now ? "upcoming" : "active" : row.status === "cancelled" ? "cancelled" : row.endDate < now ? "expired" : row.status,
      allocated: effectiveAllowance(row), purchased: row.sessionAllowance ?? null,
      revision: row.sessionAllowanceRevision ?? 0,
      ...(includeHistory && { title: row.plan?.title ?? "Alpha Online", duration: row.duration }),
      reserved: 0, consumed: 0, available: null,
    };
    indexed.set(view.id, view);
    byMember.get(key).push(view);
  }
  for (const { _id, count } of counts) indexed.get(String(_id.subscription))[_id.state] = count;
  for (const booking of legacy) {
    const views = (byMember.get(String(booking.member)) ?? []).filter((row) =>
      row.eligible && row.allocated !== null && row.startsAt <= booking.startAt && row.expiresAt >= booking.endAt);
    const row = views.find(({ allocated, consumed, reserved }) => allocated > consumed + reserved) ?? views[0];
    if (row) row.reserved++;
  }
  for (const view of indexed.values()) {
    if (view.allocated !== null) view.available = view.eligible ? Math.max(0, view.allocated - view.reserved - view.consumed) : 0;
  }
  return byMember;
}

export const CREDIT_SETTLEMENT_DELAY = 15 * 60_000;

export function applyCreditOutcome(session, now) {
  const outcome = creditOutcome(session);
  if (session.credit?.state === "consumed" && outcome === "released") {
    session.set({ "credit.state": outcome, "credit.settledAt": now });
    return;
  }
  if (session.credit?.state !== "reserved") return;
  if (session.status === "missed" && session.startedAt &&
      +now < +session.endedAt + CREDIT_SETTLEMENT_DELAY) return;
  if (outcome) session.set({ "credit.state": outcome, "credit.settledAt": now });
}

export async function checkCreditReconciliation(session, result, tx) {
  if (result !== "consumed" || session.credit.state === "consumed") return;
  const subscription = await DigitalSubscription.findById(session.credit.subscription).session(tx).lean();
  const used = await OnlinePTSession.countDocuments({
    "credit.subscription": session.credit.subscription, "credit.state": { $in: charged },
  }).session(tx);
  const current = subscription && (await allowanceSummaries([subscription.user], tx)).get(String(subscription.user))
    ?.find(({ id }) => same(id, subscription._id));
  const capacity = subscription && effectiveAllowance(subscription);
  if (!capacity || used >= capacity || current?.available === 0) {
    throw new ApiError(409, "The subscription has no available credit to reconcile this session");
  }
}
