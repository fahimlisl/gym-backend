import crypto from "node:crypto";
import redis from "../../utils/redis.js";
import { ApiError } from "../../utils/ApiError.js";
import { sendWhatsAppMessage } from "../../service/sendWp.js";

const OTP_EXPIRY = 300;
const OTP_COOLDOWN = 60;
const MAX_ATTEMPTS = 5;
const SECRET = process.env.MOBILE_OTP_SECRET;

if (!SECRET || SECRET.length < 32) {
  throw new Error("Invalid MOBILE_OTP_SECRET");
}

// Normalize Indian phone numbers
export const normalizePhone = (phone) => {
  const value = String(phone ?? "").trim();

  // if (!/^(?:\+91|91)?[6-9]\d{9}$/.test(value)) {
  //   throw new ApiError(400, "Invalid phone number");
  // }

  return `+91${value.slice(-10)}`;
};

// Secure OTP generation
const generateOTP = () => {
  return crypto.randomInt(100000, 1000000).toString();
};

// Hash OTP before storing
const hashOTP = (phone, otp) => {
  return crypto
    .createHmac("sha256", SECRET)
    .update(`${phone}:${otp}`)
    .digest("hex");
};

const hashIP = (ip) => {
  return crypto
    .createHmac("sha256", SECRET)
    .update(`ip:${ip || "unknown"}`)
    .digest("hex");
};

// Handle Redis failures safely
const runRedis = async (script, keyCount, ...args) => {
  try {
    return await redis.eval(script, keyCount, ...args);
  } catch {
    throw new ApiError(503, "Authentication service temporarily unavailable");
  }
};

// Generate, store and send OTP
export const sendOTP = async (phoneNumber, ip) => {
  const phone = normalizePhone(phoneNumber);
  const otp = generateOTP();
  const requestId = crypto.randomUUID();

  const otpKey = `mobile:otp:${phone}`;
  const cooldownKey = `mobile:otp:cooldown:${phone}`;
  const phoneLimitKey = `mobile:otp:limit:${phone}`;
  const ipLimitKey = `mobile:otp:ip:${hashIP(ip)}`;

  // Atomically enforce limits and store OTP
  const result = await runRedis(
    `
    if redis.call("EXISTS", KEYS[2]) == 1 then
      return 1
    end

    if tonumber(redis.call("GET", KEYS[3]) or "0") >= 5 then
      return 2
    end

    if tonumber(redis.call("GET", KEYS[4]) or "0") >= 30 then
      return 2
    end

    for i = 3, 4 do
      local count = redis.call("INCR", KEYS[i])
      if count == 1 then
        redis.call("EXPIRE", KEYS[i], 3600)
      end
    end

    redis.call("SET", KEYS[2], "1", "EX", ARGV[4])

    redis.call("HSET", KEYS[1],
      "hash", ARGV[1],
      "requestId", ARGV[2],
      "attempts", 0
    )

    redis.call("EXPIRE", KEYS[1], ARGV[3])

    return 0
    `,
    4,
    otpKey,
    cooldownKey,
    phoneLimitKey,
    ipLimitKey,
    hashOTP(phone, otp),
    requestId,
    OTP_EXPIRY,
    OTP_COOLDOWN
  );

  if (result === 1) {
    throw new ApiError(
      429,
      "Please wait 60 seconds before requesting another OTP"
    );
  }

  if (result === 2) {
    throw new ApiError(429, "Too many OTP requests. Please try again later");
  }

  const message = `*ALPHAGYM — Login Verification*

Your verification code is: *${otp}*

This code is valid for 5 minutes.
Do not share this code with anyone.

Team ALPHAGYM`;

  try {
    console.log("message is : line 132: ",message)
    // await sendWhatsAppMessage(phone, message);
  } catch {
    // Delete only the OTP belonging to this request
    try {
      await runRedis(
        `
        if redis.call("HGET", KEYS[1], "requestId") == ARGV[1] then
          redis.call("DEL", KEYS[1])
        end
        return 1
        `,
        1,
        otpKey,
        requestId
      );
    } catch {
      // Redis expiry will remove the OTP
    }

    throw new ApiError(
      503,
      "Unable to send WhatsApp OTP. Please try again later"
    );
  }

  return {
    expiresIn: OTP_EXPIRY,
    resendAfter: OTP_COOLDOWN,
  };
};

// Verify and consume OTP
export const verifyOTP = async (phoneNumber, otp, ip) => {
  const phone = normalizePhone(phoneNumber);

  if (!/^\d{6}$/.test(String(otp ?? ""))) {
    throw new ApiError(400, "Invalid OTP format");
  }

  const otpKey = `mobile:otp:${phone}`;
  const ipKey = `mobile:otp:verify:ip:${hashIP(ip)}`;

  const result = await runRedis(
    `
    local count = redis.call("INCR", KEYS[2])

    if count == 1 then
      redis.call("EXPIRE", KEYS[2], 3600)
    end

    if count > 100 then
      return 3
    end

    local storedHash = redis.call("HGET", KEYS[1], "hash")

    if not storedHash then
      return 0
    end

    if storedHash == ARGV[1] then
      redis.call("DEL", KEYS[1])
      return 1
    end

    local attempts = redis.call(
      "HINCRBY", KEYS[1], "attempts", 1
    )

    if attempts >= tonumber(ARGV[2]) then
      redis.call("DEL", KEYS[1])
      return 2
    end

    return 0
    `,
    2,
    otpKey,
    ipKey,
    hashOTP(phone, String(otp)),
    MAX_ATTEMPTS
  );

  if (result === 3) {
    throw new ApiError(429, "Too many verification requests");
  }

  if (result === 2) {
    throw new ApiError(429, "Maximum attempts reached. Request a new OTP");
  }

  if (result !== 1) {
    throw new ApiError(401, "Invalid or expired OTP");
  }

  return true;
};
