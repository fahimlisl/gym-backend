import { Subscription } from "../../models/subscription.models.js";
import { Ptbill } from "../../models/ptbill.models.js";
import { Branch } from "../../models/branch.models.js";
import { ApiError } from "../../utils/ApiError.js";
import { dashboardType, isCurrentPlan } from "./mobilePolicy.js";

export async function getEntitlements(user, now = new Date()) {
  const [gymBills, ptBills, branch] = await Promise.all([
    Subscription.find({ user: user._id }).select("branch subscription._id subscription.plan subscription.status subscription.startDate subscription.endDate subscription.paymentStatus subscription.branch").lean(),
    Ptbill.find({ user: user._id }).select("branch subscription._id subscription.plan subscription.status subscription.startDate subscription.endDate subscription.paymentStatus subscription.trainer subscription.branch").lean(),
    user.branch ? Branch.findById(user.branch).select("name code address isActive").lean() : null,
  ]);
  const activeBranch = branch?.isActive ? branch : null;
  const collect = (bills, type, paid) => bills.flatMap(bill => (bill.subscription || [])
    .filter(plan => isCurrentPlan(plan, now, paid))
    .map(plan => {
      const assigned = plan.branch || bill.branch || user.branch || null;
      return {
        id: String(plan._id), type, plan: plan.plan, status: "active",
        startDate: plan.startDate, endDate: plan.endDate,
        branchId: assigned ? String(assigned) : null,
        trainerId: plan.trainer ? String(plan.trainer) : undefined,
        branchAccess: Boolean(activeBranch && assigned && String(activeBranch._id) === String(assigned)),
        daysLeft: Math.max(0, Math.ceil((new Date(plan.endDate) - now) / 86400000)),
      };
    }));
  const gym = collect(gymBills, "gym_membership", true);
  const pt = collect(ptBills, "physical_pt", false);
  const activeSubscriptions = [...gym, ...pt];
  const entitlements = {
    gymMembership: gym.length > 0,
    physicalPT: pt.length > 0,
    gymAccess: gym.some(plan => plan.branchAccess),
    attendance: gym.some(plan => plan.branchAccess),
    physicalPTAccess: pt.some(plan => plan.branchAccess),
    onlinePT: false, homeWorkout: false, aiCoach: false, digitalFitness: false,
    basicNutrition: true, progressTracking: true,
  };
  return {
    dashboardType: dashboardType(entitlements), isGuest: activeSubscriptions.length === 0,
    activeSubscriptions, entitlements,
    branch: activeBranch ? { id: String(activeBranch._id), name: activeBranch.name, code: activeBranch.code, address: activeBranch.address } : null,
    branchAssignmentRequired: activeSubscriptions.some(plan => !plan.branchAccess),
  };
}

// Use on future paid endpoints; never trust a client's cached bootstrap or branch ID.
export async function assertEntitlement(user, feature) {
  const result = await getEntitlements(user);
  if (result.entitlements[feature] !== true) throw new ApiError(403, "This feature is not available on your current plan");
  return result;
}
