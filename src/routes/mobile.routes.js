import { Router } from "express";
import rateLimit from "express-rate-limit";
import {
  requestOTP,
  loginUser,
  refreshSession,
  logOutUser,
} from "../controllers/mobile/auth.controllers.js";
import {
  register,
  getOnboardingStatus,
  completeOnboarding,
} from "../controllers/mobile/onboarding.controllers.js";
import { getBootstrap } from "../controllers/mobile/bootstrap.controllers.js";
import { verifyMobileJWT } from "../middlewares/mobile/member/mobileAuth.middleware.js";
import { mobileErrorHandler } from "../middlewares/mobile/member/mobileError.middleware.js";
const router = Router();
router.use((req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});
// Redis OTP service already rate-limits issuance and verification across processes.
// Additional local limiter for refresh/registration; use a shared store or gateway in multi-instance production.
const sessionLimiter = rateLimit({
  windowMs: 60_000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    statusCode: 429,
    data: null,
    success: false,
    message: "Too many requests",
    errors: [],
  },
});
router.post("/auth/request-otp", requestOTP);
router.post("/auth/resend-otp", requestOTP);
router.post("/auth/verify-otp", loginUser);
router.post("/auth/refresh", sessionLimiter, refreshSession);
router.post("/auth/logout", verifyMobileJWT, logOutUser);
router.post("/onboarding/register", sessionLimiter, register);
router.get("/onboarding/status", verifyMobileJWT, getOnboardingStatus);
router.post("/onboarding/complete", verifyMobileJWT, completeOnboarding);
router.get("/bootstrap", verifyMobileJWT, getBootstrap);
router.use(mobileErrorHandler);
export default router;
