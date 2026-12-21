import assert from "node:assert/strict";
import test from "node:test";
import { DigitalSubscription } from "../src/models/digitalSubscription.models.js";
import { OnlinePTSession } from "../src/models/onlinePT.models.js";
import { Plan } from "../src/models/plans.models.js";
import { applyCreditOutcome, reserveCredit, CREDIT_SETTLEMENT_DELAY, effectiveAllowance, validateAllowanceAdjustment } from "../src/service/onlinePT/credits.js";
import { canManageOnlinePT } from "../src/service/onlinePT/audit.js";

const id = "5ad531e81c68912ccc4951d8";
const endedAt = new Date("2027-02-18T11:00:00.000Z");
const later = new Date(+endedAt + CREDIT_SETTLEMENT_DELAY);

test("a live missed session holds a reservation briefly for delayed attendance", () => {
  const session = new OnlinePTSession({
    status: "missed", trainerAttended: true, memberAttended: false, startedAt: new Date(+endedAt - 60000), endedAt,
    credit: { subscription: id, state: "reserved" },
  });
  applyCreditOutcome(session, new Date(+later - 1));
  assert.equal(session.credit.state, "reserved");
  applyCreditOutcome(session, later);
  assert.equal(session.credit.state, "consumed");
  session.memberAttended = true;
  applyCreditOutcome(session, new Date(+later + 1000));
  assert.equal(session.credit.state, "released");
});

test("cancellations and sessions neither started nor attended release the reservation", () => {
  for (const status of ["cancelled", "missed"]) {
    const session = new OnlinePTSession({ status, endedAt, credit: { subscription: id, state: "reserved" } });
    applyCreditOutcome(session, endedAt);
    assert.equal(session.credit.state, "released");
  }
});

test("new Online PT subscriptions snapshot the persisted plan allowance", async (context) => {
  let planAllowance = 8;
  context.mock.method(Plan, "findOne", (filter) => {
    assert.equal(filter.category, "ONLINE_PT");
    return { select: () => ({ session: () => ({ lean: async () => ({ sessionAllowance: planAllowance }) }) }) };
  });
  const fields = {
    user: id, plan: id, category: "ONLINE_PT", duration: "monthly", startDate: endedAt, endDate: later,
    baseAmount: 500, finalAmount: 500, paymentStatus: "paid", paymentMethod: "card",
  };
  const original = new DigitalSubscription({ ...fields, sessionAllowance: 32, sessionAllowanceOverride: 50, sessionAllowanceRevision: 5 });
  await original.validate();
  assert.equal(original.sessionAllowance, 8);
  assert.equal(original.sessionAllowanceOverride, undefined);
  assert.equal(original.sessionAllowanceRevision, 0);
  planAllowance = 10;
  const next = new DigitalSubscription(fields);
  await next.validate();
  assert.equal(original.sessionAllowance, 8);
  assert.equal(next.sessionAllowance, 10);
});

test("Online PT read-only and write permissions are enforced separately", () => {
  const user = { online_pt: { allow: true, isReadOnly: true } };
  assert.equal(canManageOnlinePT(user), true);
  assert.equal(canManageOnlinePT(user, true), false);
  assert.equal(canManageOnlinePT({}, true), false);
  assert.equal(canManageOnlinePT({ isSuperAdmin: true }, true), true);
  assert.equal(canManageOnlinePT({ online_pt: { allow: true } }, true), true);
});

function bookingFixtures(context, { used, legacy = [], includeRenewal = true }) {
  const first = { _id: "first", startDate: new Date("2027-02-01"), endDate: new Date("2027-03-01"), sessionAllowance: 1 };
  const renewal = { _id: "second", startDate: new Date("2027-03-01"), endDate: new Date("2027-04-01"), sessionAllowance: 1 };
  const chain = (value) => ({
    select: () => chain(value), sort: () => chain(value), session: () => chain(value), lean: async () => value,
  });
  context.mock.method(DigitalSubscription, "find", () => chain(includeRenewal ? [first, renewal] : [first]));
  context.mock.method(OnlinePTSession, "aggregate", () => ({ session: async () => used }));
  context.mock.method(OnlinePTSession, "find", () => chain(legacy));
  return { first, renewal };
}

test("an existing reservation can be retained or moved only to a subscription covering the new date", async (context) => {
  const { first, renewal } = bookingFixtures(context, { used: [{ _id: { subscription: "first" }, count: 1 }] });
  const current = { _id: id, credit: { subscription: first._id, state: "reserved" } };
  const sameWindow = await reserveCredit(id, endedAt, later, current, null);
  assert.equal(sameWindow.credit.subscription, first._id);
  const moved = await reserveCredit(id, new Date("2027-03-10"), new Date("2027-03-11"), current, null);
  assert.equal(moved.credit.subscription, renewal._id);
});

test("existing reservations and legacy open sessions block a second booking of the last credit", async (context) => {
  bookingFixtures(context, { used: [], legacy: [{ startAt: endedAt, endAt: later }], includeRenewal: false });
  await assert.rejects(reserveCredit(id, endedAt, later, null, null), /No Online PT sessions remain/);
});

test("adjustments preserve the purchase and can never reduce capacity below committed credits", () => {
  assert.equal(effectiveAllowance({ sessionAllowance: 8 }), 8);
  assert.equal(effectiveAllowance({ sessionAllowance: 8, sessionAllowanceOverride: 12 }), 12);
  assert.equal(effectiveAllowance({ sessionAllowance: 8, sessionAllowanceOverride: 0 }), 0);
  assert.equal(effectiveAllowance({ sessionAllowanceOverride: 3 }), null);
  assert.equal(validateAllowanceAdjustment(0, 0), 0);
  assert.equal(validateAllowanceAdjustment(5, 5), 5);
  assert.throws(() => validateAllowanceAdjustment(4, 5), /reserved and used/);
  assert.throws(() => validateAllowanceAdjustment(5.5, 5), /whole number/);
});

test("bookings use the adjusted allowance with the original purchase untouched", async (context) => {
  const { first } = bookingFixtures(context, { used: [{ _id: { subscription: "first" }, count: 1 }], includeRenewal: false });
  await assert.rejects(reserveCredit(id, endedAt, later, null, null), /No Online PT sessions remain/);
  first.sessionAllowanceOverride = 2;
  assert.equal((await reserveCredit(id, endedAt, later, null, null)).credit.subscription, first._id);
  assert.equal(first.sessionAllowance, 1);
});
