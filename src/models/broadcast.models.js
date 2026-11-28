import mongoose, { Schema } from "mongoose";

const broadcastSchema = new Schema(
  {
    message: {
      type: String,
      required: true,
      trim: true,
      maxlength: 4000,
    },

    audience: {
      type: String,
      enum: ["ALL", "ACTIVE", "EXPIRED", "ARCHIVED"],
      required: true,
    },

    status: {
      type: String,
      enum: ["queued", "sending", "paused", "completed", "cancelled"],
      default: "queued",
      index: true,
    },
    pauseReason: { type: String, default: null },

    intervalSeconds: { type: Number, default: 30 },

    totalRecipients: { type: Number, default: 0 },
    sentCount: { type: Number, default: 0 },
    failedCount: { type: Number, default: 0 },
    skippedCount: { type: Number, default: 0 }, // number not on WhatsApp

    createdBy: { type: Schema.Types.ObjectId, ref: "Admin" },
    cancelledBy: { type: Schema.Types.ObjectId, ref: "Admin", default: null },

    startedAt: { type: Date, default: null },
    completedAt: { type: Date, default: null },
    cancelledAt: { type: Date, default: null },
  },
  { timestamps: true }
);

broadcastSchema.index({ createdAt: -1 });

const broadcastRecipientSchema = new Schema(
  {
    broadcast: {
      type: Schema.Types.ObjectId,
      ref: "Broadcast",
      required: true,
    },
    user: { type: Schema.Types.ObjectId, ref: "User", required: true },

    name: { type: String, default: "" },
    phone: { type: String, required: true },

    status: {
      type: String,
      enum: ["pending", "sending", "sent", "failed", "skipped", "cancelled"],
      default: "pending",
    },
    error: { type: String, default: null },
    attempts: { type: Number, default: 0 },
    lastAttemptAt: { type: Date, default: null },
    sentAt: { type: Date, default: null },
    renderedMessage: { type: String, default: null },
  },
  { timestamps: true }
);

// the worker picks the next "pending" row of one broadcast, the detail view filters by status
broadcastRecipientSchema.index({ broadcast: 1, status: 1 });
// "which broadcasts did this member receive?"
broadcastRecipientSchema.index({ user: 1, createdAt: -1 });

export const Broadcast = mongoose.model("Broadcast", broadcastSchema);
export const BroadcastRecipient = mongoose.model(
  "BroadcastRecipient",
  broadcastRecipientSchema
);