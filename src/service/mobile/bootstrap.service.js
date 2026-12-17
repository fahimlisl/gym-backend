import { readOnboarding } from "./onboarding.service.js";
import { getEntitlements } from "./entitlement.service.js";
export async function buildBootstrap(user) {
  const [onboarding, membership] = await Promise.all([readOnboarding(user), getEntitlements(user)]);
  return {
    user: {
      id: String(user._id),
      username: user.username ?? null,
      phoneNumber: String(user.phoneNumber),
      email: user.email || null,
      gender: user.gender ?? null,
      avatar: user.avatar?.url ?? null,
      serialNumber: user.serialNumber ?? null,
    },
    ...onboarding,
    ...membership,
    nextStep: onboarding.onboardingCompleted
      ? "dashboard"
      : "complete_onboarding",
    serverTime: new Date().toISOString(),
  };
}
