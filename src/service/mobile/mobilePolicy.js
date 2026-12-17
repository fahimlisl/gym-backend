// Pure functions: no database or network dependencies.
export const GOALS = ["fat_loss", "muscle_gain", "weight_gain", "weight_maintenance", "strength_gain", "general_fitness", "endurance"];
export const ACTIVITY_LEVELS = ["sedentary", "lightly_active", "moderately_active", "very_active", "extremely_active"];
export const FITNESS_LEVELS = ["beginner", "intermediate", "advanced"];
export const GENDERS = ["male", "female", "prefer not to say"];
export const REQUIRED_FIELDS = ["username", "gender", "dateOfBirth", "heightCm", "weightKg", "goal", "activityLevel"];
export function validDob(value, now = new Date()) {
  if (!value) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date <= now && date >= new Date("1900-01-01T00:00:00Z");
}
export function missingFields(user = {}, physique = {}, weight = {}) {
  const present = {
    username: typeof user.username === "string" && Boolean(user.username.trim()),
    gender: GENDERS.includes(user.gender),
    dateOfBirth: validDob(physique.dateOfBirth),
    heightCm: Number.isFinite(physique.heightCm) && physique.heightCm > 0,
    weightKg: Number.isFinite(weight.weightKg) && weight.weightKg > 0,
    goal: GOALS.includes(physique.goal),
    activityLevel: ACTIVITY_LEVELS.includes(physique.activityLevel),
  };
  return REQUIRED_FIELDS.filter(field => !present[field]);
}
export function isCurrentPlan(plan, now = new Date(), requirePaid = false) {
  // 'upcoming' becomes eligible only once its scheduled start is reached.
  if (!["active", "upcoming"].includes(plan.status)) return false;
  if (requirePaid && plan.paymentStatus !== "paid") return false;
  if (!requirePaid && plan.paymentStatus && plan.paymentStatus !== "paid") return false;
  if (!plan.startDate || !plan.endDate) return false;
  const start = new Date(plan.startDate).getTime();
  const end = new Date(plan.endDate).getTime();
  return Number.isFinite(start) && Number.isFinite(end) && start <= +now && +now <= end;
}
export function dashboardType(entitlements) {
  if (entitlements.gymMembership || entitlements.physicalPT) return "gym_member";
  if (entitlements.onlinePT) return "online_pt";
  if (entitlements.homeWorkout) return "home_workout";
  if (entitlements.aiCoach || entitlements.digitalFitness) return "digital_fitness";
  return "guest";
}
