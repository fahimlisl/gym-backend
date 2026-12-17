import { User } from "../../models/user.models.js";
import { asyncHandler } from "../../utils/AsyncHandler.js";
import { ApiError } from "../../utils/ApiError.js";
import { ApiResponse } from "../../utils/ApiResponse.js";
import { normalizePhone, sendOTP, verifyOTP } from "../../service/mobile/otp.service.js";
import { createMobileSession, createOnboardingToken, deviceMetadata, refreshMobileSession, revokeMobileSession, getMobileUser } from "../../service/mobile/mobileSession.service.js";
import { buildBootstrap } from "../../service/mobile/bootstrap.service.js";

const requestOTP = asyncHandler(async (req, res) => {
  const data = await sendOTP(req.body?.phoneNumber, req.ip);
  return res.status(200).json(new ApiResponse(200, data, "OTP sent to your WhatsApp"));
});
const loginUser = asyncHandler(async (req, res) => {
  const { phoneNumber, otp, device = {} } = req.body ?? {};
  const phone = normalizePhone(phoneNumber);
  const metadata = deviceMetadata(device);
  if (typeof otp !== "string" || !/^\d{6}$/.test(otp)) throw new ApiError(400, "OTP must be a six-digit string");
  if (!await verifyOTP(phone, otp, req.ip)) throw new ApiError(401, "Invalid or expired OTP");
  const user = await User.findOne({ phoneNumber: Number(phone.slice(-10)) }).select("_id isArchived").lean();
  if (!user) {
    const grant = await createOnboardingToken(phone);
    return res.status(200).json(new ApiResponse(200, { isNewUser: true, nextStep: "registration", ...grant }, "Phone verified"));
  }
  if (user.isArchived === true) throw new ApiError(403, "Account unavailable. Contact support");
  // Read bootstrap before replacing the old session, to avoid unnecessary logout if a DB read fails.
  const profile = await getMobileUser(user._id);
  const bootstrap = await buildBootstrap(profile);
  const tokens = await createMobileSession(user._id, metadata);
  return res.status(200).json(new ApiResponse(200, { isNewUser: false, ...tokens, bootstrap, nextStep: bootstrap.nextStep }, "Logged in successfully"));
});
const refreshSession = asyncHandler(async (req, res) => {
  const tokens = await refreshMobileSession(req.body?.refreshToken);
  return res.status(200).json(new ApiResponse(200, tokens, "Session refreshed"));
});
const logOutUser = asyncHandler(async (req, res) => {
  await revokeMobileSession(req.mobileUser._id, req.mobileSession.sessionId);
  return res.status(200).json(new ApiResponse(200, null, "Logged out successfully"));
});
export { requestOTP, loginUser, refreshSession, logOutUser };
