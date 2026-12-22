import assert from "node:assert/strict";
import test from "node:test";
import jwt from "jsonwebtoken";
import { Admin } from "../src/models/admin.models.js";
import { OnlinePTAssignment, OnlinePTSession } from "../src/models/onlinePT.models.js";

process.env.MOBILE_ACCESS_TOKEN_SECRET = "isolated-test-mobile-access-token-secret";
process.env.ACCESS_TOKEN_SECRET = "isolated-test-web-access-token-secret";
const { authorize, forward } = await import("../src/service/realtime.js");
const adminId = "683432ade1453437e84f193a";
const member = "683432ade1453437e84f193b";
const trainer = "683432ade1453437e84f193c";

test("web rooms require both the authenticated role and Online PT access", async (context) => {
  const token = jwt.sign({ _id: adminId, role: "admin" }, process.env.ACCESS_TOKEN_SECRET, { expiresIn: 60 });
  const socket = { handshake: { auth: { role: "admin" } }, request: { headers: { cookie: `accessToken=${token}` } } };
  const profile = { _id: adminId, online_pt: { allow: false } };
  context.mock.method(Admin, "findById", () => ({ select: () => ({ lean: async () => profile }) }));
  await assert.rejects(authorize(socket), /FORBIDDEN/);
  profile.online_pt.allow = true;
  assert.equal((await authorize(socket)).id, adminId);
  socket.handshake.auth.role = "trainer";
  await assert.rejects(authorize(socket), /FORBIDDEN/);
});

test("session changes go to the member and authorized panels without private data", async (context) => {
  let assigned = true;
  context.mock.method(OnlinePTAssignment, "exists", async () => assigned);
  const sent = [];
  const io = { to: (rooms) => ({ emit: (event, payload) => sent.push({ rooms, event, payload }) }) };
  const id = "683432ade1453437e84f193d";
  const event = {
    ns: { coll: OnlinePTSession.collection.name }, documentKey: { _id: id },
    fullDocument: { _id: id, trainer, member, remarks: "private" },
    operationType: "update", updateDescription: { updatedFields: { status: "live" } },
  };
  await forward(io, event);
  assert.deepEqual(sent[0], {
    rooms: ["online-pt:admins", `member:${member}`, `trainer:${trainer}`],
    event: "realtime:change", payload: { kind: "session", sessionId: id, memberId: member },
  });
  assigned = false;
  await forward(io, event);
  assert.deepEqual(sent[1].rooms, ["online-pt:admins", `member:${member}`]);
});
