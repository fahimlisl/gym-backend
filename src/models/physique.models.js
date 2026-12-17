import mongoose from "mongoose";

const physiqueSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      unique: true,
      immutable: true,
    },

    dateOfBirth: {
      type: Date,
      validate: {
        validator: (value) => value <= new Date(),
        message: "Date of birth cannot be in the future",
      },
    },

    // Always stored in centimetres
    heightCm: {
      type: Number,
      min: 1,
      validate: Number.isFinite,
    },

    goal: {
      type: String,
      enum: [
        "fat_loss",
        "muscle_gain",
        "weight_gain",
        "weight_maintenance",
        "strength_gain",
        "general_fitness",
        "endurance",
      ],
    },

    targetWeightKg: {
      type: Number,
      min: 1,
      validate: Number.isFinite,
    },

    fitnessLevel: {
      type: String,
      enum: ["beginner", "intermediate", "advanced"],
    },

    activityLevel: {
      type: String,
      enum: [
        "sedentary",
        "lightly_active",
        "moderately_active",
        "very_active",
        "extremely_active",
      ],
    },
  },
  {
    timestamps: true,
  }
);

export const Physique = mongoose.model("Physique", physiqueSchema);
