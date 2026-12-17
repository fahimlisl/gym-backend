import crypto from "node:crypto";
import mongoose from "mongoose";
import { User } from "../../models/user.models.js";
import { Counter } from "../../models/counter.models.js";
import { Physique } from "../../models/physique.models.js";
import { WeightLog } from "../../models/weightLog.models.js";
import { HealthProfile } from "../../models/healthProfile.models.js";
import { MobileSession } from "../../models/mobile/member/mobileSession.models.js";
import { ApiError } from "../../utils/ApiError.js";
import { consumeOnboardingToken, createMobileSession, getMobileUser } from "./mobileSession.service.js";
import { GOALS, GENDERS, ACTIVITY_LEVELS, FITNESS_LEVELS, missingFields, validDob } from "./mobilePolicy.js";

const optionalText = (value, max, field) => {
  if (typeof value !== "string" || !value.trim() || value.length > max) throw new ApiError(400, `Invalid ${field}`);
  return value.trim();
};
const enumValue = (value, allowed, field) => {
  if (!allowed.includes(value)) throw new ApiError(400, `Invalid ${field}`);
  return value;
};
const numberValue = (value, max, field) => {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 1 || value > max) throw new ApiError(400, `Invalid ${field}`);
  return value;
};
const textList = (value, field, maxItems = 20) => {
  if (!Array.isArray(value) || value.length > maxItems) throw new ApiError(400, `Invalid ${field}`);
  return value.map(v => optionalText(v, 150, field));
};
function dateOnly(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || !validDob(value)) throw new ApiError(400, "Invalid dateOfBirth; use YYYY-MM-DD");
  const date = new Date(`${value}T00:00:00.000Z`);
  if (date.toISOString().slice(0, 10) !== value) throw new ApiError(400, "Invalid calendar date");
  return date;
}
function parseHealth(value) {
  if (value === undefined) return null;
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new ApiError(400, "Invalid health disclosure");
  const disclosureStatus = enumValue(value.disclosureStatus, ["none_reported", "reported", "prefer_not_to_say"], "health.disclosureStatus");
  // Sensitive data is optional and gated until privacy controls have been reviewed.
  if (disclosureStatus !== "reported") {
    if (value.conditions?.length || value.foodAllergies?.length || value.trainingRestrictions?.length) throw new ApiError(400, "Health details conflict with disclosure status");
    return { disclosureStatus };
  }
  if (process.env.MOBILE_HEALTH_DETAILS_ENABLED !== "true") throw new ApiError(400, "Detailed health disclosure is not enabled. You may skip this step");
  if (value.consent !== true) throw new ApiError(400, "Consent required to store health details");
  const conditions = value.conditions ?? [];
  if (!Array.isArray(conditions) || conditions.length > 20) throw new ApiError(400, "Invalid health conditions");
  const parsed = conditions.map(c => {
    if (!c || typeof c !== "object" || Array.isArray(c)) throw new ApiError(400, "Invalid health condition");
    return {
      category: enumValue(c.category, ["disability", "injury", "illness", "other"], "category"),
      name: optionalText(c.name, 150, "condition name"),
      affectedBodyParts: textList(c.affectedBodyParts ?? [], "affectedBodyParts"),
      status: enumValue(c.status ?? "unknown", ["active", "recovering", "resolved", "unknown"], "condition status"),
      trainingRestrictions: textList(c.trainingRestrictions ?? [], "trainingRestrictions"),
      ...(c.notes !== undefined ? { notes: optionalText(c.notes, 500, "notes") } : {}),
      ...(c.startedAt !== undefined ? { startedAt: dateOnly(c.startedAt) } : {}),
    };
  });
  const foodAllergies = textList(value.foodAllergies ?? [], "foodAllergies");
  const trainingRestrictions = textList(value.trainingRestrictions ?? [], "trainingRestrictions");
  if (!parsed.length && !foodAllergies.length && !trainingRestrictions.length) throw new ApiError(400, "Provide a health limitation or choose another disclosure option");
  return { disclosureStatus, conditions: parsed, foodAllergies, trainingRestrictions, consentAt: new Date(), lastReviewedAt: new Date() };
}
export function parseOnboarding(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new ApiError(400, "Invalid onboarding body");
  const user = {}, physique = {};
  if (input.username !== undefined) user.username = optionalText(input.username, 100, "username");
  if (input.gender !== undefined) user.gender = enumValue(input.gender, GENDERS, "gender");
  if (input.email !== undefined && input.email !== "") {
    const email = optionalText(input.email, 254, "email").toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new ApiError(400, "Invalid email");
    // Phone OTP does not verify email. Never set the existing website recovery email here.
    user.mobileContactEmail = email;
  }
  if (input.dateOfBirth !== undefined) physique.dateOfBirth = dateOnly(input.dateOfBirth);
  if (input.heightCm !== undefined) physique.heightCm = numberValue(input.heightCm, 300, "heightCm");
  if (input.goal !== undefined) physique.goal = enumValue(input.goal, GOALS, "goal");
  if (input.activityLevel !== undefined) physique.activityLevel = enumValue(input.activityLevel, ACTIVITY_LEVELS, "activityLevel");
  if (input.fitnessLevel !== undefined) physique.fitnessLevel = enumValue(input.fitnessLevel, FITNESS_LEVELS, "fitnessLevel");
  if (input.targetWeightKg !== undefined) physique.targetWeightKg = numberValue(input.targetWeightKg, 700, "targetWeightKg");
  const weightKg = input.weightKg === undefined ? undefined : numberValue(input.weightKg, 700, "weightKg");
  return { user, physique, weightKg, health: parseHealth(input.health) };
}
export async function readOnboarding(user, transaction = null) {
  // MongoDB transactions do not support parallel operations on a single session.
  const getPhysique = () => Physique.findOne({ user: user._id }).select("dateOfBirth heightCm goal activityLevel fitnessLevel targetWeightKg").session(transaction).lean();
  const getWeight = () => WeightLog.findOne({ user: user._id }).sort({ recordedAt: -1, _id: -1 }).select("weightKg recordedAt").session(transaction).lean();
  const getHealth = () => HealthProfile.findOne({ user: user._id }).select("disclosureStatus").session(transaction).lean();
  let physique, weight, health;
  if (transaction) { physique = await getPhysique(); weight = await getWeight(); health = await getHealth(); }
  else [physique, weight, health] = await Promise.all([getPhysique(), getWeight(), getHealth()]);
  const missing = missingFields(user, physique || {}, weight || {});
  return {
    onboardingCompleted: missing.length === 0, missingFields: missing,
    physique: physique ? { dateOfBirth: physique.dateOfBirth, heightCm: physique.heightCm, goal: physique.goal, activityLevel: physique.activityLevel, fitnessLevel: physique.fitnessLevel, targetWeightKg: physique.targetWeightKg } : null,
    latestWeight: weight ? { weightKg: weight.weightKg, recordedAt: weight.recordedAt } : null,
    healthDisclosureStatus: health?.disclosureStatus ?? "not_answered",
  };
}
async function writeHealth(userId, health, transaction) {
  if (!health) return;
  const current = await HealthProfile.findOne({ user: userId }).select("disclosureStatus").session(transaction).lean();
  // Onboarding must not overwrite an existing disclosure or medical record.
  if (current && current.disclosureStatus !== "not_answered") return;
  await HealthProfile.updateOne({ user: userId }, { $set: health, $setOnInsert: { user: userId } }, { upsert: true, runValidators: true, session: transaction });
}
function requireComplete(user, physique, weight) {
  const missing = missingFields(user, physique, weight);
  if (missing.length) throw new ApiError(422, "Required onboarding fields are missing", undefined, missing.map(field => ({ field })));
}
function ensureRegistrationEnabled() {
  if (process.env.MOBILE_REGISTRATION_ENABLED !== "true") throw new ApiError(503, "New mobile registration is temporarily unavailable");
  const avatar = process.env.MOBILE_DEFAULT_AVATAR_URL;
  if (!avatar || !/^https?:\/\//i.test(avatar) || (process.env.NODE_ENV === "production" && !avatar.startsWith("https://"))) throw new ApiError(503, "Mobile registration is not configured");
  return avatar;
}
export async function registerNewUser(token, input, device) {
  const avatar = ensureRegistrationEnabled();
  const parsed = parseOnboarding(input);
  requireComplete(parsed.user, parsed.physique, { weightKg: parsed.weightKg });
  return mongoose.connection.transaction(async transaction => {
    const phoneNumber = await consumeOnboardingToken(token, transaction);
    const existing = await User.exists({ phoneNumber }).session(transaction);
    if (existing) throw new ApiError(409, "Account already exists. Verify OTP again");
    const counter = await Counter.findOneAndUpdate({ name: "user" }, { $inc: { seq: 1 } }, { new: true, upsert: true, session: transaction });
    const userId = new mongoose.Types.ObjectId();
    const [user] = await User.create([{
      _id: userId, ...parsed.user, phoneNumber,
      // Satisfy legacy required fields; never expose this random password.
      password: crypto.randomBytes(48).toString("base64url"),
      avatar: { url: avatar, public_id: `mobile-default:${userId}` },
      serialNumber: counter.seq, isActive: false, isArchived: false, branch: null,
    }], { session: transaction });
    await Physique.create([{ user: user._id, ...parsed.physique }], { session: transaction });
    await WeightLog.create([{ user: user._id, weightKg: parsed.weightKg, recordedAt: new Date() }], { session: transaction });
    await writeHealth(user._id, parsed.health, transaction);
    const tokens = await createMobileSession(user._id, device, transaction);
    return { userId: user._id, ...tokens };
  });
}
export async function completeExistingOnboarding(userId, sid, input) {
  const parsed = parseOnboarding(input);
  await mongoose.connection.transaction(async transaction => {
    // A write to the session participates in the transaction; a concurrent device switch conflicts.
    const check = await MobileSession.updateOne({ _id: userId, sessionId: sid, revokedAt: null, expiresAt: { $gt: new Date() } }, { $set: { lastUsedAt: new Date() } }, { session: transaction });
    if (!check.matchedCount) throw new ApiError(401, "Session replaced or expired");
    const user = await getMobileUser(userId, transaction);
    const state = await readOnboarding(user, transaction);
    const missing = new Set(state.missingFields);
    const userPatch = {};
    for (const field of ["username", "gender"]) if (missing.has(field) && parsed.user[field] !== undefined) userPatch[field] = parsed.user[field];
    // if (!user.email && !user.mobileContactEmail && parsed.user.mobileContactEmail) userPatch.mobileContactEmail = parsed.user.mobileContactEmail;
    const physiquePatch = {};
    for (const [key, value] of Object.entries(parsed.physique)) {
      if (missing.has(key) || state.physique?.[key] == null) physiquePatch[key] = value;
    }
    const currentWeight = state.latestWeight?.weightKg;
    const initialWeight = missing.has("weightKg") ? parsed.weightKg : currentWeight;
    requireComplete({ ...user, ...userPatch }, { ...(state.physique || {}), ...physiquePatch }, { weightKg: initialWeight });
    if (Object.keys(userPatch).length) await User.updateOne({ _id: userId, isArchived: { $ne: true } }, { $set: userPatch }, { runValidators: true, session: transaction });
    if (Object.keys(physiquePatch).length) await Physique.updateOne({ user: userId }, { $set: physiquePatch, $setOnInsert: { user: userId } }, { upsert: true, runValidators: true, session: transaction });
    if (missing.has("weightKg")) await WeightLog.create([{ user: userId, weightKg: initialWeight, recordedAt: new Date() }], { session: transaction });
    await writeHealth(userId, parsed.health, transaction);
  });
}
