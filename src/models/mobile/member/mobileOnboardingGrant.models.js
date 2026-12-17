import mongoose from "mongoose";

// Only issued after WhatsApp OTP verification. No raw token or health data.
const schema = new mongoose.Schema({
  _id: { type: String, required: true }, // normalized phone, one grant per number
  tokenHash: { type: String, required: true, select: false },
  expiresAt: { type: Date, required: true },
  consumedAt: { type: Date, default: null },
}, { timestamps: true });
schema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
export const MobileOnboardingGrant = mongoose.model("MobileOnboardingGrant", schema);
