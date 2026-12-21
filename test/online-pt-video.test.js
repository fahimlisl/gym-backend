import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { openVideoRoom, receiveVideoEvent, videoCredentials } from "../src/service/onlinePT/video.js";
import { OnlinePTAssignment, OnlinePTSession } from "../src/models/onlinePT.models.js";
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
