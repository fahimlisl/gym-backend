import { asyncHandler } from "../../../utils/AsyncHandler.js";
import { ApiError } from "../../../utils/ApiError.js";
import { MobileSession } from "../../../models/mobile/member/mobileSession.models.js";
import { verifyMobileAccessToken,getMobileUser } from "../../../service/mobile/mobileSession.service.js";

export const verifyMobileJWT = asyncHandler(async (req, res, next) => {
  const match = /^Bearer ([^\s]+)$/i.exec(req.get("Authorization") || "");
  if (!match) throw new ApiError(401, "Mobile access token required");
  const claims = verifyMobileAccessToken(match[1]);
  const [session, user] = await Promise.all([
    MobileSession.findOne({ _id: claims.sub, sessionId: claims.sid, revokedAt: null, expiresAt: { $gt: new Date() } }).select("sessionId expiresAt").lean(),
    getMobileUser(claims.sub),
  ]);
  if (!session) throw new ApiError(401, "Session replaced or expired. Sign in again");
  req.mobileSession = session;
  req.mobileUser = user;
  return next();
});

