import assert from "node:assert/strict";
import test from "node:test";
import { attendanceSummary, creditOutcome, date, notificationFor, validateAllowance, windowFrom } from "../src/service/onlinePT/policy.js";

const start = new Date("2027-02-18T10:00:00.000Z");
const at = (seconds) => new Date(+start + seconds * 1000);
const visit = (role, from, to) => ({ role, joinedAt: at(from), leftAt: to == null ? undefined : at(to) });

test("booking timestamps normalize offsets and reject local or invalid calendar input", () => {
  assert.equal(date("2027-02-18T15:30:00+05:30").toISOString(), start.toISOString());
  assert.throws(() => date("2027-02-18T10:00:00"), /timezone/);
  assert.throws(() => date("2027-02-30T10:00:00Z"), /calendar date/);
  assert.throws(() => date({ toString: 1 }), /timezone/);
  assert.throws(() => windowFrom({ startAt: start.toISOString(), endAt: at(-1).toISOString() }), /end must follow/);
});

test("attendance counts only the union of simultaneous verified time, including reconnects", () => {
  const visits = [
    visit("member", 24, null), visit("trainer", 0, 12), visit("member", 5, 14),
    visit("member", 7, 11), visit("trainer", 18, 29), visit("trainer", 26, null),
  ];
  assert.deepEqual(attendanceSummary(visits, start, at(35)), { trainerAttended: true, memberAttended: true, actualDurationSeconds: 18 });
  assert.deepEqual(attendanceSummary([visit("member", 5, 10)], start, at(35)), { trainerAttended: false, memberAttended: true, actualDurationSeconds: 0 });
  assert.deepEqual(attendanceSummary([visit("trainer", 0, 10)], start, at(35)), { trainerAttended: true, memberAttended: false, actualDurationSeconds: 0 });
});

test("old revisions, cancelled sessions and overdue reminders cannot deliver", () => {
  const now = at(-1800);
  const job = { kind: "reminder-30", revision: 3, dueAt: now };
  const session = { status: "scheduled", revision: 3, startAt: start };
  assert.deepEqual(notificationFor(job, session, now), ["Online PT starts soon", "Your session starts in 30 minutes."]);
  assert.equal(notificationFor(job, { ...session, revision: 4 }, now), null);
  assert.equal(notificationFor(job, { ...session, status: "cancelled" }, now), null);
  assert.equal(notificationFor(job, session, at(-1600)), null);
});

test("trainer-start and no-show reminders require a live, unexpired session", () => {
  const session = { revision: 4, status: "live", liveDeadline: at(900) };
  assert.ok(notificationFor({ revision: 4, kind: "started" }, session, at(0)));
  assert.ok(notificationFor({ revision: 4, kind: "not-joined" }, session, at(300)));
  assert.equal(notificationFor({ revision: 4, kind: "not-joined" }, session, at(900)), null);
  assert.equal(notificationFor({ revision: 4, kind: "started" }, { ...session, status: "completed" }, at(350)), null);
});

test("missed sessions consume only for a verified trainer present and member absent", () => {
  for (const trainerAttended of [true, false]) {
    for (const memberAttended of [true, false]) {
      assert.equal(creditOutcome({ status: "missed", trainerAttended, memberAttended }),
        trainerAttended && !memberAttended ? "consumed" : "released");
    }
  }
  assert.equal(creditOutcome({ status: "completed" }), "consumed");
  assert.equal(creditOutcome({ status: "cancelled" }), "released");
  assert.equal(creditOutcome({ status: "scheduled" }), null);
});

test("allowances accept only positive whole numbers", () => {
  assert.equal(validateAllowance(6), 6);
  for (const invalid of [undefined, null, "6", 0, -2, 1.25, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => validateAllowance(invalid), /positive whole number/);
  }
});
