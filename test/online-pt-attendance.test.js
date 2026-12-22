import assert from "node:assert/strict";
import test from "node:test";
import { readFinalAttendance } from "../src/service/onlinePT/attendance.js";
import { attendanceSummary, creditOutcome } from "../src/service/onlinePT/policy.js";

const start = Date.parse("2026-12-22T12:31:00Z");
const time = (seconds) => (start + seconds * 1000) * 1_000_000;
const session = { callType: "online_pt", callId: "call-123", trainer: "t", member: "m",
  startedAt: new Date(start), endedAt: new Date(start + 203_000) };
const body = { call_id: session.callId, call_type: session.callType };
const entry = (role, id, joined, left) => ({
  user_id: role === "trainer" ? "trainer-t" : "member-m", user_session_id: id,
  joined_at: time(joined), left_at: time(left),
});

function fixture(reports, rows) {
  return { video: {
    getCall: async () => ({ call: {
      type: session.callType, id: session.callId, ended_at: time(204),
      current_session_id: reports.at(-1) ?? "",
    } }),
    queryCallSessionStats: async ({ next }) => ({
      call_stats: (next ? reports.slice(1) : reports.slice(0, 1)).map((id) => ({
        ...body, call_session_id: id, call_ended_at: time(204), generated_at: time(210),
      })),
      next: !next && reports.length > 1 ? "reports-page-2" : undefined,
    }),
    queryCallParticipantSessions: async ({ session: id, next }) => ({
      ...body, call_session_id: id, total_participant_sessions: rows[id].length,
      participants_sessions: next ? rows[id].slice(1) : rows[id].slice(0, 1),
      next: !next && rows[id].length > 1 ? "participants-page-2" : undefined,
    }),
  } };
}

test("closed Stream reports recover overlap across provider sessions and member rejoins", async () => {
  const client = fixture(["first", "second"], {
    first: [entry("trainer", "t1", 0, 100), entry("member", "m1", 5, 70), entry("member", "m2", 75, 100)],
    second: [entry("trainer", "t2", 107, 205), entry("member", "m3", 113, 205)],
  });
  const visits = await readFinalAttendance(client, session, ["first"]);
  assert.equal(visits.length, 5);
  assert.deepEqual(attendanceSummary(visits, session.startedAt, session.endedAt), {
    actualDurationSeconds: 180, trainerAttended: true, memberAttended: true,
  });
});

test("a verified trainer-only report keeps the approved missed credit policy", async () => {
  const visits = await readFinalAttendance(fixture(["first"], { first: [entry("trainer", "t1", 0, 204)] }), session, []);
  const summary = attendanceSummary(visits, session.startedAt, session.endedAt);
  assert.deepEqual(summary, { actualDurationSeconds: 0, trainerAttended: true, memberAttended: false });
  assert.equal(creditOutcome({ status: "missed", ...summary }), "consumed");
  assert.equal(creditOutcome({ status: "verifying", ...summary }), null);
});

test("missing or partial provider records stay pending", async () => {
  const client = fixture([], {});
  assert.equal(await readFinalAttendance(client, session, [], start + 220_000), null);
  assert.equal(await readFinalAttendance(client, session, ["known-session"], start + 400_000), null);
  assert.deepEqual(await readFinalAttendance(client, session, [], start + 400_000), []);
  const partial = fixture(["first"], { first: [{ ...entry("member", "m1", 0, 203), left_at: undefined }] });
  assert.equal(await readFinalAttendance(partial, session, ["first"]), null);
});
