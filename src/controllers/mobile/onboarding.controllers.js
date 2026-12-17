import { asyncHandler } from "../../utils/AsyncHandler.js";
import { ApiResponse } from "../../utils/ApiResponse.js";
import { ApiError } from "../../utils/ApiError.js";
import { registerNewUser, completeExistingOnboarding, readOnboarding } from "../../service/mobile/onboarding.service.js";
import { getMobileUser } from "../../service/mobile/mobileSession.service.js";
import { buildBootstrap } from "../../service/mobile/bootstrap.service.js";

const register = asyncHandler(async (req, res) => {
  const match = /^Bearer ([^\s]+)$/i.exec(req.get("Authorization") || "");
  if (!match) throw new ApiError(401, "Onboarding token required");
  const { userId, ...tokens } = await registerNewUser(match[1], req.body, req.body?.device ?? {});
  // Registration is already committed. Return credentials even if the optional bootstrap read fails.
  // Client retries GET /bootstrap, never retries creating the user with a consumed grant.
  let bootstrap = null;
  try { bootstrap = await buildBootstrap(await getMobileUser(userId)); }
  catch { console.error("[mobile] Registration committed; bootstrap read failed"); }
  return res.status(201).json(new ApiResponse(201, { ...tokens, isNewUser: true, bootstrap, nextStep: bootstrap?.nextStep ?? "bootstrap" }, "Registration completed"));
});
const getOnboardingStatus = asyncHandler(async (req, res) => {
  return res.status(200).json(new ApiResponse(200, await readOnboarding(req.mobileUser), "Onboarding status"));
});
const completeOnboarding = asyncHandler(async (req, res) => {
  await completeExistingOnboarding(req.mobileUser._id, req.mobileSession.sessionId, req.body);
  const bootstrap = await buildBootstrap(await getMobileUser(req.mobileUser._id));
  return res.status(200).json(new ApiResponse(200, bootstrap, "Onboarding completed"));
});
export { register, getOnboardingStatus, completeOnboarding };
