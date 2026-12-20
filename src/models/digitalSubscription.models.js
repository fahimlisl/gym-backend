import mongoose, { Schema } from "mongoose";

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

digitalSchema.index({
  user: 1,
  status: 1,
  endDate: 1,
});

export const DigitalSubscription = mongoose.model(
  "DigitalSubscription",
  digitalSchema
);
