import { Subscription } from "../../models/subscription.models.js";
import { Ptbill } from "../../models/ptbill.models.js";
import { Branch } from "../../models/branch.models.js";
import { DigitalSubscription } from "../../models/digitalSubscription.models.js";
import { ApiError } from "../../utils/ApiError.js";
import { dashboardType, isCurrentPlan } from "./mobilePolicy.js";

const DIGITAL_TYPES = {
  ONLINE_PT: "online_pt",
  HOME_WORKOUT: "home_workout",
  DIGITAL_FITNESS: "digital_fitness",
};

export function paidDigitalWindow(start, end = start) {
  return {
    status: { $in: ["active", "upcoming"] },
    paymentStatus: "paid",
    startDate: { $lte: start },
    endDate: { $gte: end },
  };
}

export async function getEntitlements(user, now = new Date()) {
  const [gymBills, ptBills, digitalBills, branch] = await Promise.all([
    Subscription.find({ user: user._id })
      .select(
        "branch subscription._id subscription.plan subscription.status subscription.startDate subscription.endDate subscription.paymentStatus subscription.branch"
      )
      .lean(),

    Ptbill.find({ user: user._id })
      .select(
        "branch subscription._id subscription.plan subscription.status subscription.startDate subscription.endDate subscription.paymentStatus subscription.trainer subscription.branch"
      )
      .lean(),

    DigitalSubscription.find({
      user: user._id,
      ...paidDigitalWindow(now),
    })
      .select("plan category duration status startDate endDate paymentStatus")
      .lean(),

    user.branch
      ? Branch.findById(user.branch).select("name code address isActive").lean()
      : null,
  ]);

  const activeBranch = branch?.isActive ? branch : null;

  const calculateDaysLeft = (endDate) =>
    Math.max(0, Math.ceil((new Date(endDate) - now) / 86400000));

  // Physical gym and personal training subscriptions
  const collect = (bills, type, paid) =>
    bills.flatMap((bill) =>
      (bill.subscription || [])
        .filter((plan) => isCurrentPlan(plan, now, paid))
        .map((plan) => {
          const assigned = plan.branch || bill.branch || user.branch || null;

          return {
            id: String(plan._id),
            type,
            plan: plan.plan,
            status: "active",
            startDate: plan.startDate,
            endDate: plan.endDate,
            branchId: assigned ? String(assigned) : null,
            trainerId: plan.trainer ? String(plan.trainer) : undefined,

            branchAccess: Boolean(
              activeBranch &&
              assigned &&
              String(activeBranch._id) === String(assigned)
            ),

            daysLeft: calculateDaysLeft(plan.endDate),
          };
        })
    );

  const gym = collect(gymBills, "gym_membership", true);
  const pt = collect(ptBills, "physical_pt", false);

  // Digital subscriptions
  const digital = digitalBills
    .filter(
      (plan) => DIGITAL_TYPES[plan.category] && isCurrentPlan(plan, now, true)
    )
    .map((plan) => ({
      id: String(plan._id),
      planId: String(plan.plan),
      type: DIGITAL_TYPES[plan.category],
      plan: plan.duration,
      status: "active",
      startDate: plan.startDate,
      endDate: plan.endDate,
      branchId: null,
      branchAccess: false,
      daysLeft: calculateDaysLeft(plan.endDate),
    }));

  // Combine all active memberships
  const activeSubscriptions = [...gym, ...pt, ...digital];

  const hasDigital = (type) =>
    digital.some((subscription) => subscription.type === type);

  const entitlements = {
    gymMembership: gym.length > 0,
    physicalPT: pt.length > 0,

    gymAccess: gym.some((plan) => plan.branchAccess),
    attendance: gym.some((plan) => plan.branchAccess),
    physicalPTAccess: pt.some((plan) => plan.branchAccess),

    onlinePT: hasDigital("online_pt"),
    homeWorkout: hasDigital("home_workout"),
    aiCoach: hasDigital("digital_fitness"),
    digitalFitness: hasDigital("digital_fitness"),

    basicNutrition: true,
    progressTracking: true,
  };

  return {
    dashboardType: dashboardType(entitlements),

    isGuest: activeSubscriptions.length === 0,

    activeSubscriptions,
    entitlements,

    branch: activeBranch
      ? {
          id: String(activeBranch._id),
          name: activeBranch.name,
          code: activeBranch.code,
          address: activeBranch.address,
        }
      : null,

    // Only physical memberships require branch assignment.
    branchAssignmentRequired: [...gym, ...pt].some(
      (plan) => !plan.branchAccess
    ),
  };
}

export async function assertEntitlement(user, feature) {
  const result = await getEntitlements(user);

  if (result.entitlements[feature] !== true) {
    throw new ApiError(
      403,
      "This feature is not available on your current plan"
    );
  }

  return result;
}