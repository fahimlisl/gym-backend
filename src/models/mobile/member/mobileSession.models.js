import mongoose from "mongoose";

// One document per user: _id is the User._id, not the login session ID.
const mobileSessionSchema = new mongoose.Schema({
  _id: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, immutable: true },
  sessionId: { type: String, required: true },
  refreshTokenHash: { type: String, required: true, select: false },
  deviceId: { type: String, maxlength: 128 },
  deviceName: { type: String, maxlength: 100 },
  platform: { type: String, enum: ["android", "ios"] },
  lastUsedAt: { type: Date, required: true },
  expiresAt: { type: Date, required: true },
  revokedAt: { type: Date, default: null },
}, { timestamps: true });
mobileSessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
export const MobileSession = mongoose.model("MobileSession", mobileSessionSchema);
