import mongoose from "mongoose";



// ok we will use this for ai personalization 
const healthConditionSchema = new mongoose.Schema(
  {
    category: {
      type: String,
      enum: ["disability", "injury", "illness", "other"],
      required: true,
    },

    name: {
      type: String,
      required: true,
      trim: true,
      maxlength: 150,
    },

    affectedBodyParts: {
      type: [String],
      default: [],
    },

    status: {
      type: String,
      enum: ["active", "recovering", "resolved", "unknown"],
      default: "unknown",
    },

    startedAt: {
      type: Date,
    },

    trainingRestrictions: {
      type: [String],
      default: [],
    },

    notes: {
      type: String,
      trim: true,
      maxlength: 500,
    },
  },
  {
    timestamps: true,
  }
);

const healthProfileSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      unique: true,
      immutable: true,
    },

    disclosureStatus: {
      type: String,
      enum: ["not_answered", "none_reported", "reported", "prefer_not_to_say"],
      default: "not_answered",
    },

    conditions: {
      type: [healthConditionSchema],
      default: [],
    },

    foodAllergies: {
      type: [String],
      default: [],
    },

    trainingRestrictions: {
      type: [String],
      default: [],
    },

    consentAt: Date,
    trainingShareWith: { type: mongoose.Schema.Types.ObjectId, ref: "Trainer" },

    lastReviewedAt: {
      type: Date,
    },
  },
  {
    timestamps: true,
  }
);

export const HealthProfile = mongoose.model(
  "HealthProfile",
  healthProfileSchema
);