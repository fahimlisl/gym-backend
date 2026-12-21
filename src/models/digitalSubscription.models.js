import mongoose, { Schema } from "mongoose";
import { Plan } from "./plans.models.js";
import { validateAllowance } from "../service/onlinePT/policy.js";
import { ApiError } from "../utils/ApiError.js";

const digitalSchema = new Schema(
  {
    user: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },

    plan: {
      type: Schema.Types.ObjectId,
      ref: "Plan",
      required: true,
    },

    category: {
      type: String,
      enum: ["ONLINE_PT", "HOME_WORKOUT", "DIGITAL_FITNESS"],
      required: true,
    },

    sessionAllowance: {
      type: Number,
      min: 1,
      immutable: true,
      validate: Number.isSafeInteger,
      required: function () {
        return this.isNew && this.category === "ONLINE_PT";
      },
    },

    sessionAllowanceOverride: { type: Number, min: 0, validate: Number.isSafeInteger },
    sessionAllowanceRevision: { type: Number, default: 0, min: 0, validate: Number.isSafeInteger },

    duration: {
      type: String,
      enum: ["monthly", "quarterly", "half-yearly", "yearly"],
      required: true,
    },

    startDate: {
      type: Date,
      required: true,
    },

    endDate: {
      type: Date,
      required: true,
    },

    status: {
      type: String,
      enum: ["pending", "active", "expired", "cancelled", "upcoming"],
      default: "pending",
    },

    baseAmount: {
      type: Number,
      required: true,
      min: 0,
    },

    discount: {
      amount: { type: Number, default: 0, min: 0 },
      typeOfDiscount: {
        type: String,
        enum: ["percentage", "flat", "none"],
        default: "none",
      },
      value: { type: Number, default: 0, min: 0 },
      code: { type: String },
    },

    finalAmount: {
      type: Number,
      required: true,
      min: 0,
    },

    paymentStatus: {
      type: String,
      enum: ["paid", "pending", "failed", "refunded"],
      default: "pending",
    },

    paymentMethod: {
      type: String,
      enum: ["cash", "upi", "card", "netbanking", "razorpay"],
      required: true,
    },

    paymentReference: {
      type: String,
    },
  },
  { timestamps: true }
);

digitalSchema.pre("validate", async function () {
  if (!this.isNew || this.category !== "ONLINE_PT") return;
  const plan = await Plan.findOne({ _id: this.plan, category: "ONLINE_PT" })
    .select("sessionAllowance").session(this.$session()).lean();
  if (!plan?.sessionAllowance) throw new ApiError(409, "The Online PT plan needs an allowance before purchase");
  this.sessionAllowance = validateAllowance(plan.sessionAllowance);
  this.sessionAllowanceOverride = undefined;
  this.sessionAllowanceRevision = 0;
});

digitalSchema.index({
  user: 1,
  status: 1,
  endDate: 1,
});

digitalSchema.index({ endDate: 1, user: 1, startDate: 1, status: 1 }, {
  name: "online_pt_paid_directory",
  partialFilterExpression: { category: "ONLINE_PT", paymentStatus: "paid" },
});

export const DigitalSubscription = mongoose.model(
  "DigitalSubscription",
  digitalSchema
);
