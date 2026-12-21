import mongoose from "mongoose";
import crypto from "node:crypto";

import { User } from "../models/user.models.js";
import {Plan} from "../models/plans.models.js"
import { Subscription } from "../models/subscription.models.js";
import { DigitalSubscription } from "../models/digitalSubscription.models.js";
import { Physique } from "../models/physique.models.js";
import { WeightLog } from "../models/weightLog.models.js";
import { HealthProfile } from "../models/healthProfile.models.js";

import { buildBootstrap } from "../service/mobile/bootstrap.service.js";

const DB_NAME = "alpha";

const members = [
  {
    username: "Test Explorer",
    phoneNumber: 1000000001,
    gender: "male",
    category: null,
    weightKg: 70,
    heightCm: 175,
  },
  {
    username: "Test Pro",
    phoneNumber: 1000000002,
    gender: "male",
    category: "SUBSCRIPTION",
    weightKg: 76,
    heightCm: 178,
  },
  {
    username: "Test Online",
    phoneNumber: 1000000003,
    gender: "female",
    category: "ONLINE_PT",
    weightKg: 62,
    heightCm: 165,
  },
  {
    username: "Test Home",
    phoneNumber: 1000000004,
    gender: "male",
    category: "HOME_WORKOUT",
    weightKg: 68,
    heightCm: 172,
  },
  {
    username: "Test Intelligence",
    phoneNumber: 1000000005,
    gender: "female",
    category: "DIGITAL_FITNESS",
    weightKg: 64,
    heightCm: 168,
  },
];

const testPrices = {
  SUBSCRIPTION: 499,
  ONLINE_PT: 2999,
  HOME_WORKOUT: 299,
  DIGITAL_FITNESS: 199,
};

async function getPlan(category) {
  const existing = await Plan.findOne({
    category,
    duration: "monthly",
  });

  if (existing) {
    if (category === "ONLINE_PT" && !existing.sessionAllowance) {
      throw new Error("Configure the staging Online PT plan allowance before seeding new subscriptions");
    }
    return existing;
  }

  return Plan.create({
    category,
    title: `Test ${category} Monthly`,
    duration: "monthly",
    basePrice: testPrices[category],
    finalPrice: testPrices[category],
    bio: "Staging membership plan",
    ...(category === "ONLINE_PT" && { sessionAllowance: 8 }),
    benefits: [],
  });
}

async function seedMember(member, index) {
  const email = `test-member-${index + 1}@alphagym.invalid`;

  let user = await User.findOne({
    phoneNumber: member.phoneNumber,
  });

  if (user && user.email !== email) {
    throw new Error("Phone number belongs to a non-seed account");
  }

  if (!user) {
    user = await User.create({
      username: member.username,
      email,
      phoneNumber: member.phoneNumber,
      password: crypto.randomBytes(32).toString("hex"),
      gender: member.gender,

      avatar: {
        url: "https://example.invalid/avatar.png",
        public_id: "test-avatar",
      },

      serialNumber: 900001 + index,
      isActive: true,
      isArchived: false,
      branch: null,
    });
  }

  // Physique
  await Physique.updateOne(
    { user: user._id },
    {
      $set: {
        dateOfBirth: new Date("2000-05-15"),
        heightCm: member.heightCm,
        goal: "general_fitness",
        activityLevel: "moderately_active",
        fitnessLevel: "beginner",
      },
    },
    { upsert: true, runValidators: true }
  );

  // Weight
  if (!(await WeightLog.exists({ user: user._id }))) {
    await WeightLog.create({
      user: user._id,
      weightKg: member.weightKg,
      recordedAt: new Date(),
    });
  }

  // Health profile
  await HealthProfile.updateOne(
    { user: user._id },
    {
      $set: {
        disclosureStatus: "none_reported",
        conditions: [],
        foodAllergies: [],
        trainingRestrictions: [],
      },
    },
    { upsert: true, runValidators: true }
  );

  // Membership
  if (member.category) {
    const plan = await getPlan(member.category);

    const startDate = new Date();
    const endDate = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

    if (member.category === "SUBSCRIPTION") {
      const subscription = await Subscription.findOneAndUpdate(
        { user: user._id },
        {
          $set: {
            subscription: [
              {
                plan: "monthly",
                baseAmount: plan.basePrice,
                finalAmount: plan.finalPrice,
                startDate,
                endDate,
                status: "active",
                paymentStatus: "paid",
                paymentMethod: "cash",
                ref: `TEST_GYM_${index}`,
              },
            ],
            admissionFee: 0,
            discountTypeOnAdFee: "none",
            finalAdFee: 0,
          },
        },
        {
          upsert: true,
          returnDocument: "after",
          runValidators: true,
        }
      );

      await User.updateOne(
        { _id: user._id },
        { $set: { subscription: subscription._id } }
      );
    } else {
      const key = { user: user._id, paymentReference: `TEST_DIGITAL_${index}` };
      const values = {
        plan: plan._id, category: member.category, duration: "monthly",
        startDate, endDate, status: "active",
        baseAmount: plan.basePrice ?? plan.finalPrice, finalAmount: plan.finalPrice,
        paymentStatus: "paid", paymentMethod: "razorpay",
      };
      const existing = await DigitalSubscription.findOne(key).select("_id").lean();
      if (existing) {
        await DigitalSubscription.updateOne({ _id: existing._id }, { $set: values }, { runValidators: true });
      } else {
        await DigitalSubscription.create({ ...key, ...values });
      }
    }
  }

  const updatedUser = await User.findById(user._id);
  const bootstrap = await buildBootstrap(updatedUser);

  console.log({
    username: member.username,
    phoneNumber: member.phoneNumber,
    userId: String(user._id),
    dashboardType: bootstrap.dashboardType,
    onboardingCompleted: bootstrap.onboardingCompleted,
    activeSubscriptions: bootstrap.activeSubscriptions,
    entitlements: bootstrap.entitlements,
  });
}

async function main() {
  if (!process.env.SEED_MONGO_URI) {
    throw new Error("SEED_MONGO_URI is required");
  }

  await mongoose.connect(process.env.SEED_MONGO_URI, {
    dbName: DB_NAME,
  });

  if (mongoose.connection.name !== DB_NAME) {
    throw new Error("Invalid seed database");
  }

  console.log(`Connected to ${DB_NAME}`);

  for (let i = 0; i < members.length; i++) {
    await seedMember(members[i], i);
  }

  console.log("All five test members seeded successfully.");
}

try {
  await main();
} catch (error) {
  console.error("Seeding failed:", error.message);
  process.exitCode = 1;
} finally {
  await mongoose.disconnect();
}
