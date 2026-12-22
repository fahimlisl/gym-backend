import { setTimeout as delay } from "node:timers/promises";
import mongoose from "mongoose";
import jwt from "jsonwebtoken";
import { Server } from "socket.io";
import { Admin } from "../models/admin.models.js";
import { Trainer } from "../models/trainer.models.js";
import { User } from "../models/user.models.js";
import { MobileSession } from "../models/mobile/member/mobileSession.models.js";
import { DigitalSubscription } from "../models/digitalSubscription.models.js";
import { Subscription } from "../models/subscription.models.js";
import { Ptbill } from "../models/ptbill.models.js";
import { OnlinePTAssignment, OnlinePTAudit, OnlinePTNotification, OnlinePTPresence, OnlinePTSession } from "../models/onlinePT.models.js";
import { getMobileUser, verifyMobileAccessToken } from "./mobile/mobileSession.service.js";
import { canManageOnlinePT } from "./onlinePT/audit.js";

const collection = (model) => model.collection.name;
const room = (role, id) => `${role}:${id}`;
const adminRoom = "online-pt:admins";
const memberRoom = (id) => room("member", id);
const trainerRoom = (id) => room("trainer", id);
const watched = [Admin, Trainer, User, MobileSession, DigitalSubscription, Subscription, Ptbill,
  OnlinePTAudit, OnlinePTNotification, OnlinePTPresence, OnlinePTSession].map(collection);

export async function authorize(socket) {
  const { role, token } = socket.handshake.auth;
  if (role === "member") {
    const { sub, sid, exp } = verifyMobileAccessToken(token);
    const [session] = await Promise.all([
      MobileSession.findOne({ _id: sub, sessionId: sid, revokedAt: null, expiresAt: { $gt: new Date() } })
        .select("expiresAt").lean(),
      getMobileUser(sub),
    ]);
    if (!session) throw new Error("UNAUTHORIZED");
    return { role, id: sub, sid, expires: Math.min(exp * 1000, +session.expiresAt) };
  }
  if (role !== "trainer" && role !== "admin") throw new Error("FORBIDDEN");
  const cookie = /(?:^|;\s*)accessToken=([^;]+)/.exec(socket.request.headers.cookie ?? "")?.[1];
  const claims = jwt.verify(cookie, process.env.ACCESS_TOKEN_SECRET);
  if (claims.role !== role || !Number.isFinite(claims.exp)) throw new Error("FORBIDDEN");
  const user = await (role === "admin" ? Admin : Trainer).findById(claims._id)
    .select(role === "admin" ? "isSuperAdmin online_pt" : "_id").lean();
  if (!user || (role === "admin" && !canManageOnlinePT(user))) throw new Error("FORBIDDEN");
  return { role, id: String(user._id), expires: claims.exp * 1000 };
}

const changed = (event, fields) => event.operationType !== "update" ||
  [...Object.keys(event.updateDescription?.updatedFields ?? {}), ...(event.updateDescription?.removedFields ?? [])]
    .some((key) => fields.some((field) => key === field || key.startsWith(field + ".")));

export async function forward(io, event) {
  const name = event.ns.coll;
  const row = event.fullDocument;
  const id = event.documentKey._id;
  const send = (rooms, kind, data = {}) => io.to(rooms).emit("realtime:change", { kind, ...data });
  if (name === collection(MobileSession)) {
    if (!changed(event, ["sessionId", "revokedAt", "expiresAt"])) return;
    for (const socket of await io.in(memberRoom(id)).fetchSockets()) {
      if (!row || row.revokedAt || +row.expiresAt <= Date.now() || row.sessionId !== socket.data.identity.sid) socket.disconnect(true);
    }
  } else if (name === collection(Admin) || name === collection(Trainer)) {
    if (changed(event, ["isSuperAdmin", "online_pt", "refreshToken"]) &&
      (!row || !row.refreshToken || (name === collection(Admin) && !canManageOnlinePT(row)))) {
      io.in(room(name === collection(Admin) ? "admin" : "trainer", id)).disconnectSockets(true);
    }
  } else if (name === collection(User)) {
    if (!row || (changed(event, ["isArchived"]) && row.isArchived)) io.in(memberRoom(id)).disconnectSockets(true);
    else if (changed(event, ["branch", "isArchived"])) send([memberRoom(id)], "membership");
  } else if (name === collection(OnlinePTAudit)) {
    if (row?.action !== "assignment.changed") return;
    const trainers = [row.before?.trainer, row.after?.trainer].filter(Boolean).map(trainerRoom);
    send([adminRoom, memberRoom(row.target), ...trainers], "assignment", { memberId: String(row.target) });
  } else if (name === collection(OnlinePTNotification)) {
    if (row?.member) send([memberRoom(row.member)], "notification");
  } else if (name === collection(OnlinePTSession) || name === collection(OnlinePTPresence)) {
    if (name === collection(OnlinePTSession) && !changed(event, ["revision", "credit", "status", "remarks", "completedAt"])) return;
    const attendance = name === collection(OnlinePTPresence);
    const session = attendance && row ? await OnlinePTSession.findById(row.session).select("member trainer").lean() : row;
    if (session) {
      const assigned = await OnlinePTAssignment.exists({ member: session.member, trainer: session.trainer });
      send([adminRoom, memberRoom(session.member), ...(assigned ? [trainerRoom(session.trainer)] : [])],
        attendance ? "attendance" : "session", { sessionId: String(session._id), memberId: String(session.member) });
    }
  } else if (row?.user) {
    const creditOnly = name === collection(DigitalSubscription) &&
      !changed(event, ["category", "startDate", "endDate", "status", "paymentStatus"]);
    if (creditOnly && !changed(event, ["sessionAllowance", "sessionAllowanceOverride", "sessionAllowanceRevision"])) return;
    const online = name === collection(DigitalSubscription) && row.category === "ONLINE_PT";
    const assignment = online
      ? await OnlinePTAssignment.findOne({ member: row.user }).select("trainer").lean() : null;
    const kind = creditOnly ? "credit" : "membership";
    send([memberRoom(row.user)], kind);
    if (online) send([adminRoom, ...(assignment ? [trainerRoom(assignment.trainer)] : [])], kind,
      { memberId: String(row.user) });
  } else if (event.operationType === "delete") {
    // Deletes have no full document. Recover through authenticated REST without exposing any identifiers.
    io.emit("realtime:resync");
  }
}

export function attachRealtime(server) {
  const origins = new Set((process.env.CORS_ALLOWED_ORIGINS ?? "").split(",").map((value) => value.trim()).filter(Boolean));
  const io = new Server(server, { transports: ["websocket"], serveClient: false, maxHttpBufferSize: 4096,
    allowRequest: (req, done) => {
      const origin = req.headers.origin;
      const sameHost = origin === `https://${req.headers.host}` || origin === `http://${req.headers.host}`;
      done(null, !origin || sameHost || origins.has(origin));
    } });
  let ready = false;
  io.use(async (socket, next) => {
    try {
      socket.data.identity = await authorize(socket);
      next();
    } catch (error) {
      next(new Error(error.message === "FORBIDDEN" ? "FORBIDDEN" : "UNAUTHORIZED"));
    }
  });
  io.on("connection", async (socket) => {
    const { role, id, expires } = socket.data.identity;
    const remaining = expires - Date.now();
    if (remaining <= 0) return socket.disconnect(true);
    await socket.join(room(role, id));
    if (role === "admin") await socket.join(adminRoom);
    const timer = setTimeout(() => socket.disconnect(true), Math.min(remaining, 2 ** 31 - 1));
    timer.unref();
    socket.once("disconnect", () => clearTimeout(timer));
    socket.emit("realtime:ready", ready);
  });
  // Every API instance tails committed changes for its local sockets, including writes by
  // the existing worker. Redis remains the job queue; a second broadcast bus is unnecessary.
  let stopped = false;
  let stream;
  server.once("close", () => { stopped = true; void stream?.close().catch(() => {}); });
  void (async () => {
    while (!stopped) {
      try {
        stream = mongoose.connection.db.watch(
          [{ $match: { "ns.coll": { $in: watched }, operationType: { $in: ["insert", "update", "replace", "delete"] } } }],
          { fullDocument: "updateLookup", maxAwaitTimeMS: 1500 }
        );
        const first = await stream.tryNext();
        ready = true;
        io.emit("realtime:ready", true);
        if (first) await forward(io, first);
        for await (const event of stream) await forward(io, event);
      } catch {
        if (!stopped) console.warn("[realtime] Database stream unavailable, clients will use REST");
      } finally {
        ready = false;
        io.emit("realtime:ready", false);
        await stream?.close().catch(() => {});
      }
      if (!stopped) {
        await delay(5000, undefined, { ref: false });
        // Fresh authentication is required before delivery resumes after a source gap.
        io.disconnectSockets(true);
      }
    }
  })();
  return io;
}
