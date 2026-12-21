import express, { Router } from "express";
import rateLimit from "express-rate-limit";
import { verifyJWT } from "../middlewares/auth.middlewares.js";
import { isTrainer } from "../middlewares/isTrainer.middlewares.js";
import { isAdmin } from "../middlewares/isAdmin.middlewares.js";
import { verifyMobileJWT } from "../middlewares/mobile/member/mobileAuth.middleware.js";
import { mobileErrorHandler } from "../middlewares/mobile/member/mobileError.middleware.js";
import { ApiError } from "../utils/ApiError.js";
import { ApiResponse } from "../utils/ApiResponse.js";
import { asyncHandler } from "../utils/AsyncHandler.js";
import { listAudit, requireOnlinePTAdmin, canManageOnlinePT } from "../service/onlinePT/audit.js";
import { allowanceSummaries } from "../service/onlinePT/credits.js";
import { adjustAllowance, adminMemberProfile, initializeAllowance, memberProfile, performanceReport, shareRestrictions, sharingPreference } from "../service/onlinePT/management.js";
import { sessionId } from "../service/onlinePT/policy.js";
import {
  assignedMembers, assignmentDirectory, changeSession, listSessions, saveAssignment,
  scheduleSession, sessionDetail, trainerProfile,
} from "../service/onlinePT/sessions.js";
import {
  listNotifications, readAllNotifications, readNotification, removePushDevice, savePushDevice,
} from "../service/onlinePT/notifications.js";
import { receiveVideoEvent, startVideoSession, videoCredentials } from "../service/onlinePT/video.js";

const endpoint = (fn, status = 200) => asyncHandler(async (req, res) => {
  const data = await fn(req);
  res.status(status).json(new ApiResponse(status, data ?? null));
});

function protectedRouter(...auth) {
  const router = Router();
  router.use((req, res, next) => {
    res.set("Cache-Control", "no-store");
    if (["POST", "PUT", "PATCH", "DELETE"].includes(req.method) && !req.is("application/json")) {
      throw new ApiError(415, "Send a JSON request");
    }
    next();
  });
  router.use(...auth);
  return router;
}

const credentialLimiter = rateLimit({
  windowMs: 60_000, limit: 30, standardHeaders: true, legacyHeaders: false,
  keyGenerator: (req) => req.mobileUser ? `member-${req.mobileUser._id}` : `trainer-${req.user._id}`,
  handler: (_req, res) => res.status(429).json({ success: false, message: "Too many video requests. Try again shortly." }),
});

export const onlinePTTrainer = protectedRouter(verifyJWT, isTrainer);
onlinePTTrainer.get("/members", endpoint(req => assignedMembers(req.user._id, req.query)));
onlinePTTrainer.get("/members/:id", endpoint(req => memberProfile(req.user._id, req.params.id)));
onlinePTTrainer.get("/reports", endpoint(req => performanceReport(req.user._id, req.query)));
onlinePTTrainer.get("/sessions", endpoint(req => listSessions("trainer", req.user._id, req.query)));
onlinePTTrainer.post("/sessions", endpoint(req =>
  scheduleSession(req.user._id, req.body, req.get("Idempotency-Key")), 201));
onlinePTTrainer.get("/sessions/:id", endpoint(req => sessionDetail("trainer", req.user._id, req.params.id)));
onlinePTTrainer.patch("/sessions/:id", endpoint(req => changeSession(req.user._id, req.params.id, "edit", req.body)));
onlinePTTrainer.post("/sessions/:id/start", endpoint(req =>
  startVideoSession(req.user._id, req.params.id, req.body)));
for (const action of ["end", "cancel", "complete"]) {
  onlinePTTrainer.post(`/sessions/:id/${action}`, endpoint(req =>
    changeSession(req.user._id, req.params.id, action, req.body)));
}
onlinePTTrainer.post("/sessions/:id/video", credentialLimiter, endpoint(req =>
  videoCredentials("trainer", req.user._id, req.params.id)));
onlinePTTrainer.use(mobileErrorHandler);

export const onlinePTAdmin = protectedRouter(verifyJWT, isAdmin, requireOnlinePTAdmin());
const write = requireOnlinePTAdmin(true);
onlinePTAdmin.get("/access", endpoint(req => ({ canWrite: canManageOnlinePT(req.user, true) })));
onlinePTAdmin.get("/assignments", endpoint(req => assignmentDirectory(req.query)));
onlinePTAdmin.put("/assignments/:memberId", write, endpoint(req =>
  saveAssignment(req.user._id, req.params.memberId, req.body?.trainerId, req.body?.reason)));
onlinePTAdmin.get("/members/:id", endpoint(req => adminMemberProfile(req.params.id)));
onlinePTAdmin.get("/reports", endpoint(req => performanceReport(null, req.query)));
onlinePTAdmin.get("/audit", endpoint(req => listAudit(req.query)));
onlinePTAdmin.get("/sessions", endpoint(req => listSessions("admin", req.user._id, req.query)));
onlinePTAdmin.post("/sessions", write, endpoint(req =>
  scheduleSession(sessionId(req.body?.trainerId), req.body, req.get("Idempotency-Key"), req.user._id), 201));
onlinePTAdmin.get("/sessions/:id", endpoint(req => sessionDetail("admin", req.user._id, req.params.id)));
onlinePTAdmin.patch("/sessions/:id", write, endpoint(req =>
  changeSession(req.user._id, req.params.id, "edit", req.body, "admin")));
for (const action of ["cancel", "reconcile-credit"]) {
  onlinePTAdmin.post(`/sessions/:id/${action}`, write, endpoint(req =>
    changeSession(req.user._id, req.params.id, action, req.body, "admin")));
}
onlinePTAdmin.post("/allowances/:id/initialize", write, endpoint(req => initializeAllowance(req.user._id, req.params.id, req.body)));
onlinePTAdmin.patch("/allowances/:id", write, endpoint(req => adjustAllowance(req.user._id, req.params.id, req.body)));
onlinePTAdmin.use(mobileErrorHandler);

export const onlinePTMember = protectedRouter(verifyMobileJWT);
onlinePTMember.get("/allowances", endpoint(async req =>
  (await allowanceSummaries([req.mobileUser._id])).get(String(req.mobileUser._id)) ?? []));
onlinePTMember.get("/sharing", endpoint(req => sharingPreference(req.mobileUser._id)));
onlinePTMember.post("/sharing", endpoint(req => shareRestrictions(req.mobileUser._id, req.body)));
onlinePTMember.get("/trainer", endpoint(req => trainerProfile(req.mobileUser._id)));
onlinePTMember.get("/sessions", endpoint(req => listSessions("member", req.mobileUser._id, req.query)));
onlinePTMember.get("/sessions/:id", endpoint(req => sessionDetail("member", req.mobileUser._id, req.params.id)));
onlinePTMember.post("/sessions/:id/video", credentialLimiter, endpoint(req =>
  videoCredentials("member", req.mobileUser._id, req.params.id)));
onlinePTMember.get("/notifications", endpoint(req => listNotifications(req.mobileUser._id, req.query.cursor)));
onlinePTMember.post("/notifications/read-all", endpoint(req => readAllNotifications(req.mobileUser._id)));
onlinePTMember.post("/notifications/:id/read", endpoint(req => readNotification(req.mobileUser._id, req.params.id)));
onlinePTMember.post("/push-devices", endpoint(req => savePushDevice(req.mobileUser._id, req.mobileSession.sessionId, req.body)));
onlinePTMember.post("/push-devices/remove", endpoint(req => removePushDevice(req.mobileUser._id, req.body)));
onlinePTMember.use(mobileErrorHandler);

export const onlinePTWebhook = Router();
onlinePTWebhook.post("/",
  express.raw({ type: "application/json", limit: "256kb" }),
  endpoint(req => receiveVideoEvent(req.body, req.headers)),
);
onlinePTWebhook.use(mobileErrorHandler);
