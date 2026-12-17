import mongoose from "mongoose";

const weightLogSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      immutable: true,
    },

    // Always stored in kilograms
    weightKg: {
      type: Number,
      required: true,
      min: 1,
      validate: Number.isFinite,
    },

    recordedAt: {
      type: Date,
      default: Date.now,
      required: true,
    },
  },
  {
    timestamps: true,
  }
);

weightLogSchema.index({
  user: 1,
  recordedAt: -1,
  _id: -1,
});

export const WeightLog = mongoose.model("WeightLog", weightLogSchema);
