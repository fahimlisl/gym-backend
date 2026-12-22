import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import mongoose from "mongoose";
import { openVideoRoom, providerVisit, receiveVideoEvent, verifyEndedAttendance, videoCredentials } from "../src/service/onlinePT/video.js";
import { attendanceSummary } from "../src/service/onlinePT/policy.js";
import { OnlinePTAssignment, OnlinePTLock, OnlinePTPresence, OnlinePTSession, OnlinePTWebhookReceipt } from "../src/models/onlinePT.models.js";
import { DigitalSubscription } from "../src/models/digitalSubscription.models.js";
import { User } from "../src/models/user.models.js";

const session = { callId: "session-room", trainer: "assigned-trainer", member: "assigned-member" };
const members = [
  { user_id: "trainer-assigned-trainer", role: "call_member" },
  { user_id: "member-assigned-member", role: "call_member" },
];
const permissions = ["send-video", "read-call", "send-audio", "join-call"];

function streamFixture({
  grants = { call_member: permissions, user: [] },
  app = { disable_auth_checks: false, disable_permissions_checks: false },
  room = { call: {}, members },
} = {}) {
  const writes = [];
  const client = {
    getApp: async () => ({ app }),
    upsertUsers: async (users) => writes.push(users),
    video: {
      getCallType: async ({ name }) => {
        assert.equal(name, "online_pt");
        return { grants, settings: { limits: { max_participants_exclude_owner: null } } };
      },
      call: (type, id) => {
        assert.equal(type, "online_pt");
        assert.equal(id, session.callId);
        return {
          getOrCreate: async (request) => {
            writes.push(request);
            return room;
          },
        };
      },
    },
  };
  return { client, writes };
}

test("creates a private room with the scheduled pair and accepts harmless settings defaults", async () => {
  const { client, writes } = streamFixture();
  assert.equal(await openVideoRoom(client, session), "online_pt");
  assert.deepEqual(writes, [
    members.map(({ user_id }) => ({ id: user_id, role: "user" })),
    {
      members_limit: 3,
      data: {
        created_by_id: members[0].user_id,
        members,
        settings_override: {
          audio: { mic_default_on: false, default_device: "speaker" },
          video: { camera_default_on: false, enabled: true, target_resolution: { width: 1280, height: 720 } },
        },
      },
    },
  ]);
});

test("refuses unsafe permissions before writing to Stream", async () => {
  const cases = [
    { grants: { call_member: permissions, anonymous: ["join-call"] } },
    { grants: { call_member: permissions, user: ["read-call-any-team"] } },
    { grants: { call_member: [...permissions, "end-call-owner"] } },
    { grants: { call_member: permissions.filter((permission) => permission !== "send-audio") } },
    { app: { disable_auth_checks: true, disable_permissions_checks: false } },
    { app: { disable_auth_checks: false, disable_permissions_checks: true } },
  ];
  for (const config of cases) {
    const { client, writes } = streamFixture(config);
    await assert.rejects(openVideoRoom(client, session), /enforce member-only access/);
    assert.deepEqual(writes, []);
  }
});

test("refuses an ended room and a room with an unexpected participant", async () => {
  const ended = streamFixture({ room: { call: { ended_at: "2026-12-21T08:00:00Z" }, members } });
  await assert.rejects(openVideoRoom(ended.client, session), /video call has ended/);
  const extra = streamFixture({ room: { call: {}, members: [...members, { user_id: "outsider", role: "call_member" }] } });
  await assert.rejects(openVideoRoom(extra.client, session), /unexpected participant list/);
});

test("verifies the original webhook bytes with the Stream SDK", async (context) => {
  const key = "local-test-key";
  const secret = "local-only-webhook-test-secret";
  context.mock.property(process, "env", { STREAM_API_KEY: key, STREAM_API_SECRET: secret });
  const rawBody = Buffer.from('{"type":"call.created"}');
  const headers = {
    "x-api-key": key,
    "x-webhook-id": "test-delivery",
    "x-signature": createHmac("sha256", secret).update(rawBody).digest("hex"),
  };
  await receiveVideoEvent(rawBody, headers);
  await assert.rejects(receiveVideoEvent(Buffer.concat([rawBody, Buffer.from(" ")]), headers), /Invalid video webhook/);
  await assert.rejects(receiveVideoEvent(rawBody, { ...headers, "x-api-key": "wrong-app" }), /Invalid video webhook/);
});

test("verified joins tolerate small clock skew and use the same attendance visit on leave", () => {
  const startedAt = new Date("2026-12-21T10:00:00Z");
  const end = new Date("2026-12-21T10:00:22Z");
  const current = { ...session, startedAt };
  const memberEvent = { session_id: "stream-session", participant: {
    user: { id: members[1].user_id }, user_session_id: "member-visit", joined_at: "2026-12-21T09:59:58Z",
  } };
  const member = providerVisit(memberEvent, current, startedAt);
  const trainer = providerVisit({ ...memberEvent, participant: {
    user: { id: members[0].user_id }, user_session_id: "trainer-visit", joined_at: "2026-12-21T10:00:02Z",
  } }, current, end);
  assert.equal(member.visitKey, providerVisit(memberEvent, current, end).visitKey);
  assert.equal(+member.joinedAt, +startedAt);
  assert.deepEqual(attendanceSummary([member, trainer], startedAt, end), {
    memberAttended: true, trainerAttended: true, actualDurationSeconds: 20,
  });
  assert.equal(providerVisit({ ...memberEvent, participant: {
    ...memberEvent.participant, user: { id: "unassigned" },
  } }, current, end), null);
});

test("signed participant joins commit attendance and shared duration once per delivery", async (context) => {
  const key = "local-test-key";
  const secret = "local-only-webhook-test-secret";
  context.mock.property(process, "env", { STREAM_API_KEY: key, STREAM_API_SECRET: secret });
  const startedAt = new Date(Date.now() - 30_000);
  const live = { ...session, _id: "room-id", status: "live", startedAt,
    liveDeadline: new Date(Date.now() + 60_000), set(values) { Object.assign(this, values); }, async save() {} };
  const receipts = new Set();
  const visits = [];
  context.mock.method(mongoose.connection, "transaction", (work) => work({}));
  context.mock.method(OnlinePTLock, "updateOne", async () => {});
  context.mock.method(OnlinePTSession, "findOne", () => ({ lean: async () => live }));
  context.mock.method(OnlinePTSession, "findById", () => ({ session: async () => live }));
  context.mock.method(OnlinePTWebhookReceipt, "exists", ({ _id }) => ({ session: async () => receipts.has(_id) }));
  context.mock.method(OnlinePTWebhookReceipt, "create", async ([receipt]) => { receipts.add(receipt._id); });
  context.mock.method(OnlinePTWebhookReceipt, "findById", () => ({
    select: () => ({ session: () => ({ lean: async () => null }) }),
  }));
  const saveVisit = context.mock.method(OnlinePTPresence, "updateOne", async (_, fields) => {
    visits.push(fields.$setOnInsert);
  });
  context.mock.method(OnlinePTPresence, "find", () => ({ session: () => ({ lean: async () => visits }) }));
  const send = (user, index) => {
    const body = Buffer.from(JSON.stringify({
      type: "call.session_participant_joined", call_cid: "online_pt:" + live.callId, session_id: "stream-session",
      created_at: (+startedAt + 2000 + index) * 1_000_000,
      participant: { user: { id: user.user_id }, user_session_id: `visit-${index}`, joined_at: (+startedAt + index) * 1_000_000 },
    }));
    return receiveVideoEvent(body, { "x-api-key": key, "x-webhook-id": `test-${index}`,
      "x-signature": createHmac("sha256", secret).update(body).digest("hex") });
  };
  await send(members[0], 0);
  await send(members[1], 1);
  await send(members[1], 1);
  assert.equal(saveVisit.mock.callCount(), 2);
  assert.equal(live.memberAttended, true);
  assert.equal(live.trainerAttended, true);
  assert.ok(live.actualDurationSeconds >= 29);
});

test("checks the current booking, entitlement and Stream roster before issuing a token", async (context) => {
  context.mock.property(process, "env", { STREAM_API_KEY: "local-test-key", STREAM_API_SECRET: "local-only-webhook-test-secret" });
  const id = "683432ade1453437e84f193c";
  const future = new Date(Date.now() + 60_000);
  const live = { ...session, status: "live", callType: "online_pt", liveDeadline: future, credit: { subscription: id } };
  let current = live;
  let assignment = { _id: id };
  let paid = { endDate: future };
  let roster = members;
  const findSession = context.mock.method(OnlinePTSession, "findOne", () => ({
    select: () => ({ lean: async () => current }),
  }));
  context.mock.method(OnlinePTAssignment, "exists", async () => assignment);
  context.mock.method(User, "exists", async () => ({ _id: id }));
  const findSubscription = context.mock.method(DigitalSubscription, "findOne", (filter) => {
    assert.equal(filter._id, id);
    return { select: () => ({ lean: async () => paid }) };
  });
  const getRoom = context.mock.method(globalThis, "fetch", async () => Response.json({ call: {}, members: roster }));

  const credentials = await videoCredentials("member", session.member, id);
  assert.equal(credentials.userId, members[1].user_id);
  assert.equal(credentials.callId, live.callId);
  assert.equal(findSession.mock.callCount(), 2);
  assert.equal(findSubscription.mock.callCount(), 1);
  assert.equal(getRoom.mock.callCount(), 1);

  paid = null;
  await assert.rejects(videoCredentials("member", session.member, id), /reserved for this session is no longer active/);
  paid = { endDate: future };
  assignment = null;
  await assert.rejects(videoCredentials("member", session.member, id), /no longer assigned/);
  assignment = { _id: id };
  roster = [members[0]];
  await assert.rejects(videoCredentials("member", session.member, id), /unexpected participant list/);

  getRoom.mock.mockImplementation(async () => {
    current = { ...live, status: "completed" };
    return Response.json({ call: {}, members });
  });
  await assert.rejects(videoCredentials("member", session.member, id), /session is not live/);
});

test("worker holds credits while the report is pending and applies recovered attendance once", async (context) => {
  context.mock.property(process, "env", {
    STREAM_API_KEY: "local-test-key", STREAM_API_SECRET: "local-only-webhook-test-secret",
  });
  const startedAt = new Date("2026-12-22T12:31:00Z");
  const endedAt = new Date(+startedAt + 185_000);
  const ns = (date) => +date * 1_000_000;
  const record = { ...session, _id: "room-id", status: "verifying", revision: 3, callType: "online_pt",
    startedAt, endedAt, credit: { state: "reserved" },
    set(values) {
      for (const [key, value] of Object.entries(values)) {
        if (key.startsWith("credit.")) this.credit[key.slice(7)] = value;
        else this[key] = value;
      }
    },
    async save() {},
  };
  const input = { ...record };
  const ids = { call_id: record.callId, call_type: record.callType, call_session_id: "provider-session" };
  let reportReady = false;
  context.mock.method(globalThis, "fetch", async (url) => {
    const path = new URL(url).pathname;
    if (path.endsWith("/call_stats")) return Response.json({ call_stats: reportReady ? [{
      ...ids, call_ended_at: ns(endedAt), generated_at: ns(endedAt) + 5_000_000_000,
    }] : [] });
    if (path.endsWith("/participant_sessions")) return Response.json({ ...ids, total_participant_sessions: 2,
      participants_sessions: members.map(({ user_id }, index) => ({
        user_id, user_session_id: `participant-${index}`, joined_at: ns(startedAt) + index * 5_000_000_000, left_at: ns(endedAt),
      })),
    });
    return Response.json({ call: { id: record.callId, type: record.callType, current_session_id: ids.call_session_id, ended_at: ns(endedAt) } });
  });
  context.mock.method(mongoose.connection, "transaction", (work) => work({}));
  context.mock.method(OnlinePTLock, "updateOne", async () => {});
  context.mock.method(OnlinePTSession, "findById", () => ({ session: async () => record }));
  context.mock.method(OnlinePTPresence, "distinct", async () => []);
  context.mock.method(OnlinePTPresence, "find", () => ({ select: () => ({ session: () => ({ lean: async () => [] }) }) }));
  const upsert = context.mock.method(OnlinePTPresence, "bulkWrite", async () => {});
  const save = context.mock.method(record, "save", async () => {});
  await assert.rejects(verifyEndedAttendance(input), /not ready/);
  assert.equal(record.credit.state, "reserved");
  assert.equal(save.mock.callCount(), 0);
  reportReady = true;
  await verifyEndedAttendance(input);
  await verifyEndedAttendance(input);
  assert.equal(record.status, "completed");
  assert.equal(record.actualDurationSeconds, 180);
  assert.equal(record.credit.state, "consumed");
  assert.equal(save.mock.callCount(), 1);
  assert.equal(upsert.mock.callCount(), 1);
});
