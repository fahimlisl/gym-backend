import crypto from "node:crypto";
import mongoose from "mongoose";
import jwt from "jsonwebtoken";
import { User } from "../../models/user.models.js";
import { MobileSession } from "../../models/mobile/member/mobileSession.models.js";
import { MobileOnboardingGrant } from "../../models/mobile/member/mobileOnboardingGrant.models.js";
import { ApiError } from "../../utils/ApiError.js";

const secret = process.env.MOBILE_ACCESS_TOKEN_SECRET;
if (!secret || secret.length < 32 || secret === process.env.ACCESS_TOKEN_SECRET || secret === process.env.REFRESH_TOKEN_SECRET) {
  throw new Error("Set a distinct MOBILE_ACCESS_TOKEN_SECRET (at least 32 characters)");
}
const ACCESS_SECONDS = 900;
const DAYS = Number(process.env.MOBILE_REFRESH_TOKEN_EXPIRY_DAYS || 30);
if (!Number.isInteger(DAYS) || DAYS < 1 || DAYS > 90) throw new Error("Invalid mobile refresh expiry");
const GRANT_SECONDS = 20 * 60;
const issuer = "alphagym-mobile";
const audience = "alphagym-app";
const hash = value => crypto.createHash("sha256").update(value).digest("hex");
const random = () => crypto.randomBytes(32).toString("base64url");
const objectId = value => typeof value === "string" && /^[a-f0-9]{24}$/i.test(value);
const tokenParts = value => typeof value === "string" ? value.split(".") : [];
const validSecret = value => typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
const invalidSession = () => new ApiError(401, "Session expired or replaced. Sign in again");
const userProjection =
"_id username email phoneNumber gender avatar branch serialNumber isArchived isActive";
export function deviceMetadata(input = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new ApiError(400, "Invalid device data");
  const result = {};
  for (const [key, max] of [["deviceId", 128], ["deviceName", 100]]) {
    if (input[key] !== undefined) {
      if (typeof input[key] !== "string" || !input[key].trim() || input[key].length > max) throw new ApiError(400, `Invalid ${key}`);
      result[key] = input[key].trim();
    }
  }
  if (input.platform !== undefined) {
    if (!["android", "ios"].includes(input.platform)) throw new ApiError(400, "Invalid platform");
    result.platform = input.platform;
  }
  return result;
}
export async function getMobileUser(id, session = null) {
  const user = await User.findById(id).select(userProjection).session(session).lean();
  if (!user || user.isArchived === true) throw new ApiError(403, "Account unavailable. Contact support");
  // isActive is a legacy gym membership flag, not an account block flag.
  return user;
}
function tokenResponse(userId, sid, refreshToken, expiresAt) {
  return {
    accessToken: jwt.sign({ sid, purpose: "mobile_access" }, secret, {
      algorithm: "HS256", subject: String(userId), issuer, audience, expiresIn: ACCESS_SECONDS,
    }),
    refreshToken, accessTokenExpiresIn: ACCESS_SECONDS, refreshTokenExpiresAt: expiresAt,
  };
}
export function verifyMobileAccessToken(value) {
  try {
    const claims = jwt.verify(value, secret, { algorithms: ["HS256"], issuer, audience });
    if (claims.purpose !== "mobile_access" || !objectId(claims.sub) || typeof claims.sid !== "string") throw new Error("invalid");
    return claims;
  } catch { throw invalidSession(); }
}
export async function createMobileSession(userId, device = {}, transaction = null) {
  const meta = deviceMetadata(device);
  await getMobileUser(userId, transaction);
  const sid = crypto.randomUUID();
  const refreshToken = `${userId}.${random()}`;
  const now = new Date();
  const expiresAt = new Date(+now + DAYS * 86400000);
  const update = {
    $setOnInsert: { user: userId },
    $set: { sessionId: sid, refreshTokenHash: hash(refreshToken), lastUsedAt: now, expiresAt, revokedAt: null, ...meta },
    $unset: Object.fromEntries(["deviceId", "deviceName", "platform"].filter(key => !(key in meta)).map(key => [key, 1])),
  };
  // Atomic replacement: a second login invalidates the prior sid immediately.
  // Retry an initial simultaneous upsert outside a transaction.
  try {
    await MobileSession.updateOne({ _id: userId }, update, {
      upsert: true,
      runValidators: true,
      session: transaction,
    });
  } catch (error) {
    // catch (error) {
    //   if (error.code !== 11000 || transaction) throw error;
    //   const result = await MobileSession.updateOne({ _id: userId }, update, { runValidators: true });
    //   if (!result.matchedCount) throw invalidSession();
    // }
    console.error("[MobileSession error]", {
      code: error.code,
      keyPattern: error.keyPattern,
      name: error.name,
    });

    if (error.code !== 11000 || transaction) {
      throw error;
    }

    const result = await MobileSession.updateOne({ _id: userId }, update, {
      runValidators: true,
    });

    console.log("[Session retry]", {
      matchedCount: result.matchedCount,
      modifiedCount: result.modifiedCount,
    });

    if (!result.matchedCount) throw invalidSession();
  }
  return tokenResponse(userId, sid, refreshToken, expiresAt);
}
export async function refreshMobileSession(oldToken) {
  const [id, nonce, ...extra] = tokenParts(oldToken);
  if (!objectId(id) || !validSecret(nonce) || extra.length) throw invalidSession();
  const now = new Date();
  const filter = { _id: id, refreshTokenHash: hash(oldToken), revokedAt: null, expiresAt: { $gt: now } };
  const old = await MobileSession.findOne(filter).select("sessionId expiresAt").lean();
  if (!old) throw invalidSession();
  await getMobileUser(id);
  const refreshToken = `${id}.${random()}`;
  const updated = await MobileSession.findOneAndUpdate(
    { ...filter, sessionId: old.sessionId },
    { $set: { refreshTokenHash: hash(refreshToken), lastUsedAt: now } },
    { new: true, projection: { sessionId: 1, expiresAt: 1 } },
  ).lean();
  // Compare-and-set: only one refresh can use the old token.
  if (!updated) throw invalidSession();
  return tokenResponse(id, updated.sessionId, refreshToken, updated.expiresAt);
}
export async function revokeMobileSession(userId, sid) {
  // Old phones cannot revoke a newer session.
  await MobileSession.updateOne({ _id: userId, sessionId: sid, revokedAt: null }, {
    $set: { revokedAt: new Date() },
  });
}
export async function createOnboardingToken(phone) {
  const token = `${phone.slice(-10)}.${random()}`;
  await MobileOnboardingGrant.updateOne({ _id: phone }, {
    $set: { tokenHash: hash(token), expiresAt: new Date(Date.now() + GRANT_SECONDS * 1000), consumedAt: null },
  }, { upsert: true });
  return { onboardingToken: token, onboardingTokenExpiresIn: GRANT_SECONDS };
}
export async function consumeOnboardingToken(token, transaction) {
  if (!transaction?.inTransaction()) throw new Error("Registration requires a transaction");
  const [phone, nonce, ...extra] = tokenParts(token);
  if (!/^[6-9]\d{9}$/.test(phone || "") || !validSecret(nonce) || extra.length) throw new ApiError(401, "Invalid onboarding token");
  const grant = await MobileOnboardingGrant.findOneAndUpdate({
    _id: `+91${phone}`, tokenHash: hash(token), expiresAt: { $gt: new Date() }, consumedAt: null,
  }, { $set: { consumedAt: new Date() } }, { new: true, session: transaction }).lean();
  if (!grant) throw new ApiError(401, "Onboarding token expired. Verify OTP again");
  return Number(phone);
}
export const asObjectId = value => new mongoose.Types.ObjectId(value);
