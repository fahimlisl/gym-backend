import { ApiError } from "../utils/ApiError.js";
import { asyncHandler } from "../utils/AsyncHandler.js";
import { ApiResponse } from "../utils/ApiResponse.js";
import generateAccessAndRefreshToken from "../utils/generateANR.js";
import { User } from "../models/user.models.js";
import {
  deleteFromCloudinary,
  uploadOnCloudinary,
} from "../utils/cloudinary.js";
import { Subscription } from "../models/subscription.models.js";
import { Transaction } from "../models/transaction.models.js";
import { Ptbill } from "../models/ptbill.models.js";
import { Trainer } from "../models/trainer.models.js";
import axios from "axios"
import { Coupon } from "../models/coupon.models.js";
import { Plan } from "../models/plans.models.js";
import getNextSequence from "../utils/getNextSequence.js"
import { TrainerCoupon } from "../models/trainercoupon.models.js"
import { TempPtBill } from "../models/ptbill.temp.models.js";
import { sendWhatsAppMessage } from "../service/sendWp.js";
import { accessCookieOptions, refreshCookieOptions } from "../utils/authCookies.js";
import mongoose from "mongoose";

const registerUser = asyncHandler(async (req, res) => {
  const {
    username,
    email,
    phoneNumber,
    planId,
    paymentStatus,
    admissionFee,
    paymentMethod,
    discountTypeOnAdFee,
    discountOnAdFee,
    paymentId,
    orderId,
    coupon, 
    ReferralCode,
    gender
  } = req.body;

  if (!planId) {
    throw new ApiError(400, "planId is required");
  }

  if ([username, phoneNumber,gender].some((v) => !v && v !== 0)) {
    throw new ApiError(400, "username, phoneNumber are required");
  }

  const exists = await User.findOne({
    $or: [{ email: email || null }, { phoneNumber }],
  });

  if (exists) {
    throw new ApiError(400, "user already exists");
  }

  const plan = await Plan.findById(planId);
  if (!plan) throw new ApiError(404, "Plan not found");

  let c = null;
  let subscriptionDiscountAmount = 0;

  if (coupon) {
    c = await Coupon.findOne({ code: coupon });

    if (!c) throw new ApiError(400, "Coupon not found");
    if (!c.isActive) throw new ApiError(400, "Coupon inactive");
    if (c.category !== "SUBSCRIPTION") {
      throw new ApiError(400, "Invalid coupon category");
    }
    if (c.usageLimit && c.usedCount >= c.usageLimit) {
      throw new ApiError(400, "Coupon's usage limit has been completely consumed! Wait for further offers.");
    }
    if (c.minCartAmount > plan.finalPrice) {
      throw new ApiError(400, "Minimum cart not met");
    }

    if (c.typeOfCoupon === "flat") {
      subscriptionDiscountAmount = c.value;
    } else if (c.typeOfCoupon === "percentage") {
      const percentage = (plan.finalPrice * c.value) / 100;
      subscriptionDiscountAmount = Math.min(
        percentage,
        c.maxDiscount || percentage
      );
    }
  }

  let finalSubscriptionAmount =
    plan.finalPrice - subscriptionDiscountAmount;

  if (finalSubscriptionAmount < 0) finalSubscriptionAmount = 0;

  let admissionDiscountAmount = 0;

  if (discountTypeOnAdFee === "percentage") {
    admissionDiscountAmount =
      (Number(admissionFee || 0) * Number(discountOnAdFee || 0)) / 100;
  } else if (discountTypeOnAdFee === "flat") {
    admissionDiscountAmount = Number(discountOnAdFee || 0);
  }

  const finalAdFee =
    Number(admissionFee || 0) - admissionDiscountAmount;

  const defaultPassword = username.slice(0, 3).toLowerCase() +
    Math.floor(100 + Math.random() * 900);

  let avatarOnCloud = null;
  if (req.file?.buffer) {
    avatarOnCloud = await uploadOnCloudinary(req.file.buffer);
    if (!avatarOnCloud) {
      throw new ApiError(400, "failed to upload avatar");
    }
  }
  else {
    try {
      const initials = username
        .split(" ")
        .map((n) => n[0])
        .join("")
        .toUpperCase()
        .slice(0, 2);

      const avatarUrl = `https://ui-avatars.com/api/?name=${encodeURIComponent(
        username
      )}&background=ef4444&color=fff&bold=true`;

      avatarOnCloud = {
        url: avatarUrl,
        public_id: `avatar_${phoneNumber}_${Date.now()}`,
      };
    } catch (error) {
      console.error("Failed to generate default avatar:", error);
      avatarOnCloud = {
        url: "https://ui-avatars.com/api/?name=User&background=ef4444&color=fff",
        public_id: `avatar_default_${Date.now()}`,
      };
    }
  }

  const serialNumber = await getNextSequence("user");

  const user = await User.create({
    username,
    email: email || "",
    phoneNumber,
    password: defaultPassword,
    isActive: true,
    serialNumber,
    avatar:{
      url:avatarOnCloud.url,
      public_id:avatarOnCloud.public_id
    },
    gender,
    isArchived:false
  });

  const startDate = new Date();
  let monthsToAdd = 0;

  if (plan.duration === "monthly") monthsToAdd = 1;
  else if (plan.duration === "quarterly") monthsToAdd = 3;
  else if (plan.duration === "half-yearly") monthsToAdd = 6;
  else if (plan.duration === "yearly") monthsToAdd = 12;

  const endDate = new Date(startDate);
  endDate.setMonth(endDate.getMonth() + monthsToAdd);

  const subPayload = {
    plan: plan.duration,
    baseAmount: plan.finalPrice,
    startDate,
    endDate,
    status: "active",
    paymentStatus: paymentStatus || "paid",

    discount: {
      amount: subscriptionDiscountAmount,
      typeOfDiscount: c?.typeOfCoupon || "",
      value: c?.value || 0,
      code: c?.code || "",
    },

    finalAmount: finalSubscriptionAmount,
    paymentMethod: paymentMethod || "razorpay",
  };

  const subscription = await Subscription.create({
    user: user._id,
    admissionFee: Number(admissionFee || 0),
    discountTypeOnAdFee,
    discountOnAdFee: Number(discountOnAdFee || 0),
    finalAdFee,
    subscription: [subPayload],
  });

  await User.findByIdAndUpdate(user._id, {
    $set: { subscription: subscription._id },
  });

  const totalAmount =
    finalSubscriptionAmount + finalAdFee;

  const transaction = await Transaction.create({
    user: user._id,
    source: "subscription",
    referenceId: subscription._id,
    subReferenceId: subscription.subscription[0]._id,
    amount: totalAmount,
    paymentMethod: paymentMethod || "razorpay",
    referenceModel: "Subscription",
    paymentId,
    orderId,
    status: "success",
  });

  // check if request is from register route
  if (req.originalUrl.includes("/user/register") && coupon && c) {
    await Coupon.findByIdAndUpdate(c._id, {
      $inc: { usedCount: 1 },
    });
    console.log(`Coupon usage incremented from register route`);
  }
  // currently truning it off ! 
  else if(coupon && c) {
    await Coupon.findByIdAndUpdate(c._id, {
      $inc: { usedCount: 1 },
    });
    console.log(`Coupon usage incremented from normal admin route`);
  }

  // starting form here for trianer coupon or can say referral code
  let referralPayload = {
    amount: 0,
    code: undefined
  }

  if (ReferralCode) {
    const coupon = await TrainerCoupon.findOne({
      code: ReferralCode.toUpperCase(),
      isActive: true,
    });
    if (!coupon) {
      return res.status(400).json({ success: false, message: "Invalid coupon" });
    }
    if (coupon.expiryDate && new Date() > new Date(coupon.expiryDate)) {
      return res.status(400).json({ success: false, message: "Coupon expired" });
    }
    if (coupon.minCartAmount && subtotal < coupon.minCartAmount) {
      return res.status(400).json({
        success: false,
        message: `Minimum cart amount of ₹${coupon.minCartAmount} required`,
      });
    }  
    let amountForTrainer;
    if (coupon.typeOfCoupon === "percentage") {
      amountForTrainer = (totalAmount * coupon.value) / 100;
      console.log("the log of amoutnFor Trianer is : ",amountForTrainer)
      if (coupon.maxDiscount) amountForTrainer = Math.min(amountForTrainer, coupon.maxDiscount);
    } else {
      amountForTrainer = coupon.value;
    }
    amountForTrainer = Math.min(amountForTrainer, totalAmount);
    
    referralPayload = {
      amount: amountForTrainer,
      code: coupon.code,
    };
    await Trainer.findByIdAndUpdate(coupon.trainerId,
      {
        $inc: { "bonus.totalBonus": amountForTrainer, "bonus.monthBonus": amountForTrainer }
      },
      {
        new:true
      }
    )
    await TrainerCoupon.findByIdAndUpdate(coupon._id, { $inc: { usedCount: 1 } });
  }

  try {
  await axios.post(process.env.N8N_WEBHOOK_URL, {
    eventType: "new_member",
    memberName: username,
    email: email || "",
    phoneNumber: phoneNumber,
    plan: plan.duration,
    startDate: startDate.toISOString(),
    endDate: endDate.toISOString(),
    price: plan.finalPrice,
    discountApplied: subscriptionDiscountAmount,
    finalAmount: totalAmount,
    couponUsed: coupon || null,
    registrationDate: new Date().toISOString(),
    password: defaultPassword,
    gender: gender
  });
} catch (error) {
  console.error("Failed to trigger n8n webhook:", error);
  // Don't throw - webhook failure shouldn't break registration
}


  try {

    const planName = plan.duration; 
    const start = startDate.toLocaleDateString("en-IN", {
      day: "numeric",
      month: "long",
      year: "numeric",
    });
    const end = endDate.toLocaleDateString("en-IN", {
      day: "numeric",
      month: "long",
      year: "numeric",
    });

    // const welcomeMsg =
    //   `🎉 Welcome to the Alpha Gym Family, ${username}!\n\n` +
    //   `Your gym membership has been activated successfully. Here are your details:\n\n` +
    //   `📋 Plan : ${planName.toUpperCase()}\n` +
    //   `📅 Start : ${start}\n` +
    //   `📅 Valid Till : ${end}\n` +
    //   `💰 Total Paid : ₹${totalAmount}\n` +
    //   `Your Login credentials are Phone Number : ${phoneNumber} or Email : ${email} and Password : *${defaultPassword}* `+
    //   `We recommend you changing your password after first login`+
    //   (coupon ? `🏷️ Coupon Used : ${coupon} (₹${subscriptionDiscountAmount} off)\n` : "") +
    //   `\nGet ready to crush your fitness goals! 💪😊\n` +
    //   `If you have any questions, feel free to reach out.\n\n` +
    //   `– THE ALPHA (A) FITNESS & EDUCATION 💚`;

    const welcomeMsg = 
        `🎉 আলফা জিম পরিবারে স্বাগতম, ${username}!\n\n` +
        `আপনার জিম সদস্যপদ সফলভাবে সক্রিয় করা হয়েছে। এখানে আপনার বিবরণ রয়েছে:\n\n` +
        `📋 প্ল্যান : ${planName.toUpperCase()}\n` +
        `📅 শুরু : ${start}\n` +
        `📅 মেয়াদ শেষ : ${end}\n` +
        `💰 মোট প্রদত্ত : ₹${totalAmount}\n` +
        `আপনার লগইন তথ্য — ফোন নম্বর : ${phoneNumber} অথবা ইমেইল : ${email} এবং পাসওয়ার্ড : *${defaultPassword}* `+
        `আমরা প্রথম লগইনের পরে আপনার পাসওয়ার্ড পরিবর্তন করার পরামর্শ দিচ্ছি`+
        (coupon ? `🏷️ ব্যবহৃত কুপন : ${coupon} (₹${subscriptionDiscountAmount} ছাড়)\n` : "") +
        `\nআপনার ফিটনেস লক্ষ্য অর্জনের জন্য প্রস্তুত হন! 💪😊\n` +
        `যদি আপনার কোনো প্রশ্ন থাকে, নির্দ্বিধায় আমাদের সাথে যোগাযোগ করুন।\n\n` +
        `– দ্য আলফা (A) ফিটনেস অ্যান্ড এডুকেশন 💚`;

    await sendWhatsAppMessage(phoneNumber, welcomeMsg);
    console.log(`Welcome WhatsApp sent to ${phoneNumber}`);
  } catch (wpError) {
    console.error("Failed to send welcome WhatsApp:", wpError);
  }



  return res.status(200).json(
    new ApiResponse(
      200,
      {
        user,
        subscription,
        transaction,
        finalAmount: totalAmount,
      },
      "User registered successfully with coupon support"
    )
  );
});


const checkUser = asyncHandler(async(req,res) => {
  const {phoneNumber,email} = req.body;
  const user = await User.findOne({
    $or:[
      {email},{phoneNumber}
    ]
  })
  if(!user){ // !user === !null -> true
    return res
    .status(200)
    .json(
      new ApiResponse(
        200,
        false, // use doens't exist can procede to next steps 
        "user doesn't exist"
      )
    )
  }
  else{
    return res
    .status(200)
    .json(
      new ApiResponse(
        200,
        true, // use already exists cannot procede to next steps 
        "user already exist"
      )
    )
  }
});


const loginUser = asyncHandler(async (req, res) => {
  const { email, phoneNumber, password } = req.body;

  if (!(email || phoneNumber)) {
    throw new ApiError(400, "Email or phone number required");
  }

  if (!password) {
    throw new ApiError(400, "Password required");
  }

  const user = await User.findOne({
    $or: [{ email }, { phoneNumber }],
  });

  if (!user) {
    throw new ApiError(401, "User not found");
  }

  const isMatch = await user.isPasswordCorrect(password);

  if (!isMatch) {
    throw new ApiError(401, "Invalid credentials");
  }

  const { accessToken, refreshToken } =
    await generateAccessAndRefreshToken(user._id, User);

  const safeUser = await User.findById(user._id).select(
    "-password -refreshToken"
  );
  res.cookie("accessToken", accessToken, accessCookieOptions);
  res.cookie("refreshToken", refreshToken, refreshCookieOptions);

  return res.status(200).json({
    success: true,
    message: "User logged in successfully",
    user: safeUser,
    accessToken,
    refreshToken,
  });
});

const logOutUser = asyncHandler(async (req, res) => {
  await User.findByIdAndUpdate(req.user._id, {
    $unset: { refreshToken: 1 },
  });

  res.clearCookie("accessToken", accessCookieOptions);

  res.clearCookie("refreshToken", refreshCookieOptions);

  return res.status(200).json({
    success: true,
    message: "User logged out successfully",
  });
});


const destroyUser = asyncHandler(async (req, res) => {
  const userId = req.params.id;
  const user = await User.findByIdAndDelete(userId);
  if (!user) {
    throw new ApiError(400, "wasn't able to destroy member");
  }
  const delAvatar = await deleteFromCloudinary(user.avatar.public_id);
  if (!delAvatar) {
    throw new ApiError(400, "wasn't able to delete avatar form cloud");
  }

  return res
    .status(200)
    .json(
      new ApiResponse(200, {}, "member and avatar been deleted successsfully")
    );
});

// const parseDDMMYYYY = (value) => {
//   if (!value) return new Date();

//   if (value instanceof Date) return value;

//   const [day, month, year] = value.split("/").map(Number);
//   return new Date(year, month - 1, day);
// };

const parseDDMMYYYY = (value) => {
  if (!value) return null;

  // Already a Date
  if (value instanceof Date && !isNaN(value.getTime())) {
    return value;
  }

  // ISO format: YYYY-MM-DD
  // if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
  //   const d = new Date(value);
  //   return isNaN(d.getTime()) ? null : d;
  // }
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const [year, month, day] = value.split("-").map(Number);

    const d = new Date(year, month - 1, day);

    return isNaN(d.getTime()) ? null : d;
}

  // DD/MM/YYYY
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(value)) {
    const [day, month, year] = value.split("/").map(Number);
    const d = new Date(year, month - 1, day);
    return isNaN(d.getTime()) ? null : d;
  }

  return null;
};


const addMonthsSafe = (date, months) => {
  const d = new Date(date);
  const day = d.getDate();

  d.setMonth(d.getMonth() + months);

  // handle month overflow (31st → Feb etc.)
  if (d.getDate() !== day) {
    d.setDate(0);
  }

  return d;
};

const renewalSubscription = asyncHandler(async (req, res) => {
  let userId;
  if(!(await User.findById(req.user._id))){
    userId = req.params.id
  }else{
    userId = req.user._id
  }
  const planId = req.params.planId;

  const user = await User.findById(userId);
  if (!user) throw new ApiError(404, "Member not found");

  const plan = await Plan.findById(planId);
  if (!plan) throw new ApiError(404, "Plan not found");

  const { paymentStatus, startDate, paymentMethod } = req.body;
  const { coupon } = req.body;

  let c = null;
  if (coupon) {
    c = await Coupon.findOne({ code: coupon });
    if (!c) {
      throw new ApiError(400, "Coupon not found, contact administration!");
    }
    if (c.usageLimit && c.usedCount >= c.usageLimit) {
      throw new ApiError(400, "Coupon's usage limit has been completely consumed! Wait for further offers.");
    }
    if (!c.isActive) {
      throw new ApiError(400, "Coupon is not active! Contact administrator");
    }
    if (c.category !== "SUBSCRIPTION") {
      throw new ApiError(400, "Coupon is not applicable on this category");
    }
    if (c.minCartAmount > plan.finalPrice) {
      throw new ApiError(400, "Coupon is not applicable, minimum cart amount not met!");
    }
  }

  let start;
  if (!startDate) {
    start = new Date();
  } else {
    start = parseDDMMYYYY(startDate);
    if (!start || isNaN(start.getTime())) {
      throw new ApiError(400, "Invalid start date format");
    }
  }
  let monthsToAdd = 0;
  if (plan.duration === "monthly") monthsToAdd = 1;
  else if (plan.duration === "quarterly") monthsToAdd = 3;
  else if (plan.duration === "half-yearly") monthsToAdd = 6;
  else if (plan.duration === "yearly") monthsToAdd = 12;
  else throw new ApiError(400, "Invalid plan duration");

  const endDate = addMonthsSafe(start, monthsToAdd);
  if (!endDate || isNaN(endDate.getTime())) {
    throw new ApiError(400, "Failed to calculate end date");
  }

  let final;
  let subscriptionDiscountAmount = 0;

  if (coupon && c) {
    if (c.typeOfCoupon === "flat") {
      subscriptionDiscountAmount = c.value;
      final = plan.finalPrice - subscriptionDiscountAmount;
    } else if (c.typeOfCoupon === "percentage") {
      const percentageDiscount = (plan.finalPrice * c.value) / 100;
      subscriptionDiscountAmount = Math.min(percentageDiscount, c.maxDiscount || percentageDiscount);
      final = plan.finalPrice - subscriptionDiscountAmount;
    }
  } else {
    final = plan.finalPrice;
  }

  if (final < 0) final = 0;

  let subscription = await Subscription.findOne({ user: userId });
  
  if (!subscription) {
    subscription = await Subscription.create({
      user: userId,
      subscription: [],
      admissionFee: 0,
      discountTypeOnAdFee: "none",
      discountOnAdFee: 0,
      finalAdFee: 0,
    });
  }

  const renewal = await Subscription.findByIdAndUpdate(
    subscription._id,
    {
      $push: {
        subscription: {
          plan: plan.duration,
          baseAmount: plan.finalPrice,
          startDate: start,
          endDate: endDate,
          status: subscription?.subscription[subscription?.subscription.length - 1]?.status !== "expired" ? "upcoming" : "active",
          discount: {
            amount: subscriptionDiscountAmount || 0,
            typeOfDiscount: c?.typeOfCoupon || "",
            value: c?.value || 0,
            code: c?.code || "",
          },
          finalAmount: final,
          paymentStatus: paymentStatus || "paid",
          paymentMethod: paymentMethod || "razorpay",
        },
      },
    },
    { new: true }
  );

  if (!renewal) {
    throw new ApiError(400, "Failed to renew subscription");
  }

  await User.findByIdAndUpdate(
    userId,
    { $set: { isActive: true,reminderSentAt:null, isArchived:false } },
    { new: true }
  );

  const latestSub = renewal.subscription[renewal.subscription.length - 1];

  const transaction = await Transaction.create({
    user: user._id,
    source: "subscription",
    referenceId: renewal._id,
    subReferenceId: latestSub._id,
    amount: final,
    paymentMethod: paymentMethod || "razorpay",
    referenceModel: "Subscription",
  });

  if (!transaction) {
    await Subscription.findByIdAndUpdate(renewal._id, {
      $pop: { subscription: 1 },
    });
    throw new ApiError(400, "Failed to generate transaction");
  }

  if(coupon && c) {
    await Coupon.findByIdAndUpdate(c._id, {
      $inc: { usedCount: 1 },
    });
    console.log(`Coupon usage incremented from normal route`);
  }

  try {
    await axios.post(process.env.N8N_WEBHOOK_URL, {
      eventType: "subscription_renewal",
      memberName: user.username,
      email: user.email,
      phoneNumber: user.phoneNumber,
      plan: plan.duration,
      planTitle: plan.title,
      startDate: start.toISOString(),
      endDate: endDate.toISOString(),
      finalAmount: final,
      renewalDate: new Date().toISOString(),
      renewalNumber: renewal.subscription.length,
    });
  } catch (error) {
    console.error("Failed to trigger renewal email:", error.message);
  }

  // after the n8n webhook call (around line ~130 in your renewalSubscription)
  try {
    const start = startDate || new Date();
    const startStr = new Date(start).toLocaleDateString("en-IN", {
      day: "numeric", month: "long", year: "numeric",
    });
    const endStr = endDate.toLocaleDateString("en-IN", {
      day: "numeric", month: "long", year: "numeric",
    });

    // const msg =
    //   `🎉 Membership Renewed, ${user.username}!\n\n` +
    //   `Your gym membership has been successfully renewed.\n\n` +
    //   `📋 Plan : ${plan.duration.toUpperCase()}\n` +
    //   `📅 Start : ${startStr}\n` +
    //   `📅 Valid Till : ${endStr}\n` +
    //   `💰 Amount Paid : ₹${final}\n` +
    //   (coupon ? `🏷️ Coupon Used : ${coupon} (₹${subscriptionDiscountAmount} off)\n` : "") +
    //   `\nThank you for continuing your fitness journey with us! 💪😊\n\n` +
    //   `– THE ALPHA (A) FITNESS & EDUCATION 💚`;

    const msg =
        `🎉 সদস্যপদ নবায়ন হয়েছে, ${user.username}!\n\n` +
        `আপনার জিম সদস্যপদ সফলভাবে নবায়ন করা হয়েছে।\n\n` +
        `📋 প্ল্যান : ${plan.duration.toUpperCase()}\n` +
        `📅 শুরু : ${startStr}\n` +
        `📅 মেয়াদ শেষ : ${endStr}\n` +
        `💰 প্রদত্ত পরিমাণ : ₹${final}\n` +
        (coupon ? `🏷️ ব্যবহৃত কুপন : ${coupon} (₹${subscriptionDiscountAmount} ছাড়)\n` : "") +
        `\nআমাদের সাথে আপনার ফিটনেস যাত্রা চালিয়ে যাওয়ার জন্য ধন্যবাদ! 💪😊\n\n` +
        `– দ্য আলফা (A) ফিটনেস অ্যান্ড এডুকেশন 💚`;

    await sendWhatsAppMessage(user.phoneNumber, msg);
    console.log(`Renewal WhatsApp sent to ${user.phoneNumber}`);
  } catch (wpErr) {
    console.error("Failed to send renewal WhatsApp:", wpErr);
  }


  return res
    .status(200)
    .json(
      new ApiResponse(
        200,
        { renewal, transaction, finalAmount: final },
        "Renewal completed successfully"
      )
    );
});


const editUser = asyncHandler(async (req, res) => {
    const { username, email, phoneNumber } = req.body;
    const userId = req.params.id;

    const user = await User.findById(userId);

    if (!user) {
        throw new ApiError(404, "User not found");
    }

    const updateData = {
        username: username ?? user.username,
        phoneNumber: phoneNumber ?? user.phoneNumber,
        email: email ?? user.email ?? "",
    };

    if (req.file?.buffer) {

        const oldAvatar = user.avatar;
        const avatarf = await uploadOnCloudinary(req.file.buffer);

        if (!avatarf) {
            throw new ApiError(400, "Failed to upload avatar");
        }
        updateData.avatar = {
            url: avatarf.url,
            public_id: avatarf.public_id,
        };

        if (
            oldAvatar?.public_id &&
            oldAvatar.public_id.startsWith("gym/")
        ) {
            try {
                await deleteFromCloudinary(oldAvatar.public_id);
            } catch (error) {
                console.error(
                    "Failed to delete old Cloudinary avatar:",
                    error.message
                );
            }
        }
    }

    const updatedUser = await User.findByIdAndUpdate(
        userId,
        { $set: updateData },
        { new: true }
    );

    return res
        .status(200)
        .json(
            new ApiResponse(
                200,
                updatedUser,
                "User updated successfully"
            )
        );
});

// will add a lil changes for fetching when users count is 0
const fetchAllUser = asyncHandler(async (req, res) => {
  const users = await User.find({}).populate("subscription").populate("personalTraning").populate("workout");
  if (!users) {
    return res
      .status(200)
      .json(new ApiResponse(200, {}, "currently no members are admitted yet"));
  } else {
    return res
      .status(200)
      .json(new ApiResponse(200, users, "successfully fetched all members"));
  }
});

const fetchParticularUser = asyncHandler(async (req, res) => {
  const user = await User.findById(req.params.id)
    .populate({
      path: "subscription",
    })
    .populate({
      path: "personalTraning",
      populate: {
        path: "subscription.trainer",
        model: "Trainer",
        select: "fullName phoneNumber avatar experience",
      },
    });
  if (!user) throw new ApiError(400, "user wasn't able to found");

  return res
    .status(200)
    .json(
      new ApiResponse(
        200,
        user,
        "member of the particular id been successflly fetched"
      )
    );
});

const checkIfTempBillExist = asyncHandler(async(req,res) => {
  const userId = req.params.userId;
  const bill = await TempPtBill.findOne({user:userId});
  if(!bill){
    return res
    .status(200)
    .json(
      new ApiResponse(
        200,
        false,
        "user hasn't taken pt themselves"
      )
    )
  }
  return res
  .status(200)
  .json(
    new ApiResponse(
      200,
      true,
      "user has taken pt themseleves , they need to choose trainer first"
    )
  )
})

const assignPT = asyncHandler(async (req, res) => {
  const userId = req.params.member_id;
  const trainerId = req.params.trainer_id;
  const planId = req.params.plan_id;
  const {paymentMethod,ref,startDate} = req.body;
  const plan = await Plan.findById(planId)

  const { coupon } = req.body;
  const c = coupon ? await Coupon.findOne({ code: coupon }) : null;
    if (coupon) {
      if (!c) {
        throw new ApiError(
          400,
          "coupon isn't able to find, contact administration!"
        );
      }
      if (!c.isActive)
        throw new ApiError(400, "coupon is not active! contact administrator");
      if (c.category !== "PERSONAL TRAINING")
        throw new ApiError(400, "coupon is not applicable on this category");
      if (c.usageLimit && c.usedCount >= c.usageLimit) {
        throw new ApiError(400, "Coupon's usage limit has been completely consumed! Wait for further offers.");
      }
      if (c.minCartAmount > plan?.finalPrice)
        throw new ApiError(
          400,
          "coupon is not applicable, minimum Cart amount must exceed!"
        );
    }

  if (!(plan)){
    throw new ApiError(400, "plan Type must required");
  }
  const d = startDate || new Date()
  const start = parseDDMMYYYY(d);
  if (!start) {
  throw new ApiError(
    400,
    "Invalid startDate. Use DD/MM/YYYY or YYYY-MM-DD"
  );
  }

  let monthsToAdd = 0;
  if (plan.duration === "monthly") monthsToAdd = 1;
  else if (plan.duration === "quarterly") monthsToAdd = 3;
  else if (plan.duration === "half-yearly") monthsToAdd = 6;
  else if (plan.duration === "yearly") monthsToAdd = 12;
  else throw new ApiError(400, "Invalid plan");

  const endDate = addMonthsSafe(start, monthsToAdd);

  let final;
  let discount;
  if (coupon) {
    if (c.typeOfCoupon === "flat") {
      discount = c.value;
      final = plan.finalPrice - discount;
    } else if (c.typeOfCoupon === "percentage") {
      if (c.maxDiscount < (plan.finalPrice * c.value) / 100) {
        discount = c.maxDiscount;
        final = plan.finalPrice - discount;
      } else {
        discount = (plan.finalPrice * c.value) / 100;
        final = plan.finalPrice - discount;
      }
    }
  } else {
    final = plan.finalPrice;
  }
  let pt;

  const doesPtExistsWithUser = await Ptbill.findOne({user:userId})
  if(doesPtExistsWithUser){
    pt = await Ptbill.findByIdAndUpdate(
    doesPtExistsWithUser._id,
    {
      $push: {
        subscription: [
          {
            plan:plan.duration,
            basePrice:plan.finalPrice,
            finalPrice:final,
            status: "active",
            startDate: start,
            endDate: endDate,
            trainer: trainerId,
            discount: {
              amount: discount || 0,
              code: c?.code || "",
              typeOfDiscount: c?.typeOfCoupon || "none",
              value: c?.value || 0,
            },
            paymentMethod: paymentMethod || "cash",
            ref: ref || ""
        },
      ],
      },
    },
    {
      new: true,
    }
  );

  if (!pt) {
    throw new ApiError(
      500,
      "internal server error, wasn't able to push latest pt details in pre exisiting document"
    );
  }
  }else{
    pt = await Ptbill.create({
      user: userId,
      subscription: [
        {
          plan:plan.duration,
          basePrice:plan.finalPrice,
          finalPrice:final,
          status: "active",
          startDate: start,
          endDate: endDate,
          trainer: trainerId,
          discount: {
        amount: discount || 0,
        code: c?.code || "",
        typeOfDiscount: c?.typeOfCoupon || "none",
        value: c?.value || 0,
      },
          paymentMethod: paymentMethod || "cash",
          ref: ref || ""
        },
      ],
    });
    if (!pt) {
      throw new ApiError(
        500,
        "internal server error, wasn't able to careate pt docuemtn"
      );
    }
  }

  const addM = await Trainer.findByIdAndUpdate(
    trainerId,
    {
      $addToSet: {
        students: { student: userId },
      },
    },
    {
      new: true,
    }
  );
  if (!addM) {
    // add some deletion if faield
    throw new ApiError(400, "wasn't able to update trainer document");
  }

  await Transaction.create({
    user: userId,
    source: "personal-training",
    referenceId:pt._id,
    subReferenceId: pt.subscription[pt.subscription.length - 1]._id,
    amount: final,
    paymentMethod: paymentMethod || "cash",
    status: "success",
    referenceModel:"Ptbill"
  });

  const user = await User.findByIdAndUpdate(
    userId,
    {
      $set: {
        personalTraning: pt._id,
      },
    },
    {
      new: true,
    }
  );

  if (req.originalUrl.includes("/user/pt/request") && coupon && c) {
    await Coupon.findByIdAndUpdate(c._id, {
      $inc: { usedCount: 1 },
    });
    console.log(`Coupon usage incremented from pt request route`);
  }
  else if(coupon && c) {
    await Coupon.findByIdAndUpdate(c._id, {
      $inc: { usedCount: 1 },
    });
    console.log(`Coupon usage incremented from normal admin route`);
  }

  try {
    const trainer = await Trainer.findById(trainerId);
    
    await axios.post(process.env.N8N_WEBHOOK_URL, {
      eventType: "pt_assigned",
      memberName: user.username,
      email: user.email,
      phoneNumber: user.phoneNumber,
      plan: plan.duration,
      startDate: start.toISOString(),
      endDate: endDate.toISOString(),
      price: final,
      trainerName: trainer?.fullName || "Your Personal Trainer",
      assignmentDate: new Date().toISOString(),
      trainerEmail:trainer.email,
      trainerPhoneNumber:trainer.phoneNumber
    });
  } catch (error) {
    console.error('Failed to trigger PT assignment email:', error.message);
  }

  try {
    const trainer = await Trainer.findById(trainerId);
    const startStr = start.toLocaleDateString("en-IN", {
      day: "numeric", month: "long", year: "numeric",
    });
    const endStr = endDate.toLocaleDateString("en-IN", {
      day: "numeric", month: "long", year: "numeric",
    });

    // const msg =
    //   `🏋️ Personal Training Activated, ${user.username}!\n\n` +
    //   `Your personal training subscription has been activated.\n\n` +
    //   `📋 Plan : ${plan.duration.toUpperCase()}\n` +
    //   `👤 Trainer : ${trainer?.fullName || "Your Trainer"}\n` +
    //   `📅 Start : ${startStr}\n` +
    //   `📅 Valid Till : ${endStr}\n` +
    //   `💰 Amount Paid : ₹${final}\n` +
    //   (coupon ? `🏷️ Coupon Used : ${coupon} (₹${discount} off)\n` : "") +
    //   `\nGet ready for personalised workouts and faster results! 🔥\n\n` +
    //   `– THE ALPHA (A) FITNESS & EDUCATION 💚`;

    const msg = 
        `🏋️ পার্সোনাল ট্রেনিং সক্রিয় হয়েছে, ${user.username}!\n\n` +
        `আপনার পার্সোনাল ট্রেনিং সাবস্ক্রিপশন সক্রিয় করা হয়েছে।\n\n` +
        `📋 প্ল্যান : ${plan.duration.toUpperCase()}\n` +
        `👤 ট্রেনার : ${trainer?.fullName || "আপনার ট্রেনার"}\n` +
        `📅 শুরু : ${startStr}\n` +
        `📅 মেয়াদ শেষ : ${endStr}\n` +
        `💰 প্রদত্ত পরিমাণ : ₹${final}\n` +
        (coupon ? `🏷️ ব্যবহৃত কুপন : ${coupon} (₹${discount} ছাড়)\n` : "") +
        `\nব্যক্তিগতকৃত ওয়ার্কআউট এবং দ্রুত ফলাফলের জন্য প্রস্তুত হন! 🔥\n\n` +
        `– দ্য আলফা (A) ফিটনেস অ্যান্ড এডুকেশন 💚`;

    await sendWhatsAppMessage(user.phoneNumber, msg);
    console.log(`PT assignment WhatsApp sent to ${user.phoneNumber}`);
  } catch (wpErr) {
    console.error("Failed to send PT assignment WhatsApp:", wpErr);
  }

  return res
    .status(200)
    .json(new ApiResponse(200, pt, "successfully added personal traning"));
});

// thinking to add one more validation , like if the status is active , furuther subscription will not be allowed
// further renewal will only be allowed if and only if the previous subscription is expired
// these all will be asked and then implemented after only conformation
const renewalPtSub = asyncHandler(async (req, res) => {
  const userId = req.params.member_id;
  const user = await User.findById(userId);
  if (!user) throw new ApiError(400, "user wasn't able to found out!");

  const trainerId = req.params.trainer_id;
   const planId = req.params.plan_id;
  const {paymentMethod,ref,startDate,coupon} = req.body;
  const plan = await Plan.findById(planId)

  const c = await Coupon.findOne({code:coupon});
    if (coupon) {
      if (!c) {
        throw new ApiError(
          400,
          "coupon isn't able to find, contact administration!"
        );
      }
      if (c.usageLimit && c.usedCount >= c.usageLimit) {
        throw new ApiError(400, "Coupon's usage limit has been completely consumed! Wait for further offers.");
      }
      if (!c.isActive)
        throw new ApiError(400, "coupon is not active! contact administrator");
      if (c.category !== "PERSONAL TRAINING")
        throw new ApiError(400, "coupon is not applicable on this category");
      if (c.minCartAmount > plan.finalPrice)
        throw new ApiError(
          400,
          "coupon is not applicable, minimum Cart amount must exceed!"
        );
    }

  if (!(plan)){
    throw new ApiError(400, "plan Type must required");
  }
  const d = startDate || new Date()
  const start = parseDDMMYYYY(d);
  // stauts will be evaluated via backend
  if (!(plan))
    throw new ApiError(400, "plan Type must required");


  let monthsToAdd = 0;
  if (plan.duration === "monthly") monthsToAdd = 1;
  else if (plan.duration === "quarterly") monthsToAdd = 3;
  else if (plan.duration === "half-yearly") monthsToAdd = 6;
  else if (plan.duration === "yearly") monthsToAdd = 12;
  else throw new ApiError(400, "Invalid plan");

  const endDate = addMonthsSafe(start, monthsToAdd);

    let final;
  let discount;
  if (coupon) {
    if (c.typeOfCoupon === "flat") {
      discount = c.value;
      final = plan.finalPrice - discount;
    } else if (c.typeOfCoupon === "percentage") {
      if (c.maxDiscount < (plan.finalPrice * c.value) / 100) {
        discount = c.maxDiscount;
        final = plan.finalPrice - discount;
      } else {
        discount = (plan.finalPrice * c.value) / 100;
        final = plan.finalPrice - discount;
      }
    }
  } else {
    final = plan.finalPrice;
  }

  const ptcheck = await Ptbill.findById(user.personalTraning)

  const pt = await Ptbill.findByIdAndUpdate(
    user.personalTraning,
    {
      $push: {
        subscription: [
               {
        plan:plan.duration,
        basePrice:plan.finalPrice,
        finalPrice:final,
        status: ptcheck?.subscription[ptcheck?.subscription.length - 1].status !== "expired" ? "upcoming" : "active",
        startDate: start,
        endDate: endDate,
        trainer: trainerId,
        discount: {
      amount: discount || 0,
      code: c?.code || "",
      typeOfDiscount: c?.typeOfCoupon || "none",
      value: c?.value || 0,
    },
        paymentMethod: paymentMethod || "cash",
        ref: ref || ""
      },
        ],
      },
    },
    {
      new: true,
    }
  );
  if (!pt) {
    throw new ApiError(
      500,
      "internal server error, wasn't able to careate pt docuemtn"
    );
  }

  // this will be a little critical
  if (trainerId !== pt.subscription[pt.subscription.length - 1].trainer) {
    const addM = await Trainer.findByIdAndUpdate(
      trainerId,
      {
        $addToSet: {
          students: { student: userId },
        },
      },
      {
        new: true,
      }
    );
    if (!addM) {
      // add some deletion if faield
      throw new ApiError(400, "wasn't able to update trainer document");
    }
  }

  const newTransaction = await Transaction.create({
    user: userId,
    source: "personal-training",
    referenceId:pt._id,
    subReferenceId: pt.subscription[pt.subscription.length - 1]._id,
    amount: final,
    paymentMethod: paymentMethod || "cash",
    status: "success",
    referenceModel:"Ptbill"
  });

    if(coupon && c) {
    await Coupon.findByIdAndUpdate(c._id, {
      $inc: { usedCount: 1 },
    });
    console.log(`Coupon usage incremented from normal admin route`);
  }
  await User.findByIdAndUpdate(userId, { reminderSentAt: null });
  
  try {
    const trainer = await Trainer.findById(trainerId);
    
    await axios.post(process.env.N8N_WEBHOOK_URL, {
      eventType: "pt_renewal",
      memberName: user.username,
      email: user.email,
      phoneNumber: user.phoneNumber,
      plan: plan.duration,
      startDate: start.toISOString(),
      endDate: endDate.toISOString(),
      price: final,
      trainerName: trainer?.name || "Your Personal Trainer",
      renewalDate: new Date().toISOString(),
      renewalNumber: pt.subscription.length
    });
  } catch (error) {
    console.error('Failed to trigger PT renewal email:', error.message);
  }


  try {
  const trainer = await Trainer.findById(trainerId);
  const startStr = start.toLocaleDateString("en-IN", {
    day: "numeric", month: "long", year: "numeric",
  });
  const endStr = endDate.toLocaleDateString("en-IN", {
    day: "numeric", month: "long", year: "numeric",
  });

  // const msg =
  //   `🔄 PT Renewal Confirmed, ${user.username}!\n\n` +
  //   `Your personal training subscription has been renewed.\n\n` +
  //   `📋 Plan : ${plan.duration.toUpperCase()}\n` +
  //   `👤 Trainer : ${trainer?.fullName || "Your Trainer"}\n` +
  //   `📅 Start : ${startStr}\n` +
  //   `📅 Valid Till : ${endStr}\n` +
  //   `💰 Amount Paid : ₹${final}\n` +
  //   (coupon ? `🏷️ Coupon Used : ${coupon} (₹${discount} off)\n` : "") +
  //   `\nKeep pushing your limits! 💪🏆\n\n` +
  //   `– THE ALPHA (A) FITNESS & EDUCATION 💚`;

  const msg = 
      `🔄 পিটি নবায়ন নিশ্চিত হয়েছে, ${user.username}!\n\n` +
      `আপনার পার্সোনাল ট্রেনিং সাবস্ক্রিপশন নবায়ন করা হয়েছে।\n\n` +
      `📋 প্ল্যান : ${plan.duration.toUpperCase()}\n` +
      `👤 ট্রেনার : ${trainer?.fullName || "আপনার ট্রেনার"}\n` +
      `📅 শুরু : ${startStr}\n` +
      `📅 মেয়াদ শেষ : ${endStr}\n` +
      `💰 প্রদত্ত পরিমাণ : ₹${final}\n` +
      (coupon ? `🏷️ ব্যবহৃত কুপন : ${coupon} (₹${discount} ছাড়)\n` : "") +
      `\nআপনার সীমা ছাড়িয়ে এগিয়ে যান! 💪🏆\n\n` +
      `– দ্য আলফা (A) ফিটনেস অ্যান্ড এডুকেশন 💚`;

  await sendWhatsAppMessage(user.phoneNumber, msg);
  console.log(`PT renewal WhatsApp sent to ${user.phoneNumber}`);
  } catch (wpErr) {
    console.error("Failed to send PT renewal WhatsApp:", wpErr);
  }


  return res
    .status(200)
    .json(new ApiResponse(200, pt, "renewall has been done successfully"));
});

const fetchProfile = asyncHandler(async (req, res) => {
  const user = await User.findById(req.user._id)
    .populate("subscription")
    .populate({
      path: "personalTraning",
      populate: {
        path: "subscription.trainer",
        model: "Trainer",
        select: "fullName phoneNumber avatar experience",
      },
    });

  if (!user) throw new ApiError(404, "User not found");

  return res
    .status(200)
    .json(new ApiResponse(200, user, "User profile fetched"));
});

const changePFP = asyncHandler(async(req,res) => {
  const user = await User.findById(req.user._id);
  if(!user) throw new ApiError(400,"wasn't able to found user! unauthorized");
  const avatar = req.file.buffer;
  if(!avatar) throw new ApiError(400,"wasn't able to found avatar, via req.file.buffer!");
  let avatarOnCloud = await uploadOnCloudinary(req.file.buffer);
  if (!avatarOnCloud) {
    throw new ApiError(400, "failed to upload avatar");
  }

  if(user.avatar.url.startsWith("https://res.cloudinary.com")){
    const d = await deleteFromCloudinary(user.avatar.public_id)
    if(!d){
      throw new ApiError(400,"wasn't able to delte asset from cloudinary")
    }
  }

  const update = await User.findByIdAndUpdate(user._id,
    {
      $set:{
        avatar:{
          url:avatarOnCloud.url,
          public_id:avatarOnCloud.public_id
        }
      }
    },
    {
      new:true
    }
  )
  .populate("subscription")     
  .populate("personalTraning")  
  .select("-password -refreshToken");

  if(!update) {
    throw new ApiError(500,"wasn't able to update avatar!");
  }

  return res
  .status(200)
  .json(
    new ApiResponse(
      200,
      update,
      "profile photo has been successfully changed"
    )
  )
})

// lets do a little modification in here 
const fetchAllPTPlansForAParticularUser = asyncHandler(async (req, res) => {
  const userId = req.params.member_id;

  if (!userId || !mongoose.Types.ObjectId.isValid(userId)) {
    throw new ApiError(400, "Invalid member ID.");
  }

  const ptbill = await Ptbill.findOne({ user: userId })
    .select("user subscription createdAt updatedAt")
    .populate({
      path: "subscription.trainer",
      select: "fullName avatar experience",
    });

  if (!ptbill) {
    throw new ApiError(404, "No personal training plans found for this member.");
  }

  return res.status(200).json(
    new ApiResponse(
      200,
      ptbill,
      "Successfully fetched all personal training plans."
    )
  );
});

// helper for syncing pt plans and trainer 
const ACTIVE_PT_STATUSES = ["active", "paused", "upcoming"];
const syncTrainerStudent = async (userId, trainerId) => {
  if (!trainerId) return;

  const hasAssignedPlan = await Ptbill.exists({
    user: userId,
    subscription: {
      $elemMatch: {
        trainer: trainerId,
        status: { $in: ACTIVE_PT_STATUSES },
      },
    },
  });

  if (hasAssignedPlan) {
    await Trainer.updateOne(
      {
        _id: trainerId,
        "students.student": { $ne: userId },
      },
      {
        $push: {
          students: { student: userId },
        },
      }
    );
  } else {
    await Trainer.updateOne(
      { _id: trainerId },
      {
        $pull: {
          students: { student: userId },
        },
      }
    );
  }
};

const changeTrainer = asyncHandler(async (req, res) => {
  const userId = req.params.member_id;
  const subscriptionId = req.params.subscription_id;
  const trainerId = req.params.trainer_id;

  const adminId = req.user?._id;
  console.log(req.user)

  // if (!adminId) {
  //   throw new ApiError(401, "Unauthorized access.");
  // }

  if (
    !mongoose.Types.ObjectId.isValid(userId) ||
    !mongoose.Types.ObjectId.isValid(subscriptionId) ||
    !mongoose.Types.ObjectId.isValid(trainerId)
  ) {
    throw new ApiError(400, "Invalid member, subscription or trainer ID.");
  }

  const ptbill = await Ptbill.findOne({ user: userId });

  if (!ptbill) {
    throw new ApiError(404, "PT plan has not been purchased yet.");
  }

  // Find the exact subscription selected by the admin.
  const selectedSubscription = ptbill.subscription.id(subscriptionId);

  if (!selectedSubscription) {
    throw new ApiError(404, "Selected PT subscription was not found.");
  }

  if (selectedSubscription.status?.toLowerCase() === "expired") {
    throw new ApiError(
      400,
      "This PT plan has expired. Trainer cannot be changed."
    );
  }

  // Validate the new trainer.
  const newTrainer = await Trainer.findById(trainerId).select("_id");

  if (!newTrainer) {
    throw new ApiError(404, "Selected trainer was not found.");
  }

  const oldTrainerId = selectedSubscription.trainer?.toString() || null;
  const previousUpdatedBy = selectedSubscription.updatedBy || null;

  if (oldTrainerId === trainerId) {
    throw new ApiError(400, "This trainer is already assigned to this plan.");
  }

  // Update ONLY the selected subscription.
  const updatedBill = await Ptbill.findOneAndUpdate(
    {
      _id: ptbill._id,
      "subscription._id": subscriptionId,
    },
    {
      $set: {
        "subscription.$.trainer": trainerId,
        "subscription.$.updatedBy": adminId,
      },
    },
    {
      new: true,
      runValidators: true,
    }
  );

  if (!updatedBill) {
    throw new ApiError(500, "Failed to update the selected PT subscription.");
  }

  try {
    // Synchronize the old trainer's student list.
    if (oldTrainerId) {
      await syncTrainerStudent(userId, oldTrainerId);
    }

    // Synchronize the new trainer's student list.
    await syncTrainerStudent(userId, trainerId);

  } catch (error) {
    console.error("Trainer student synchronization error:", error);

    // Roll back the subscription's trainer assignment.
    await Ptbill.updateOne(
      {
        _id: ptbill._id,
        "subscription._id": subscriptionId,
      },
      {
        $set: {
          "subscription.$.trainer": oldTrainerId,
          "subscription.$.updatedBy": previousUpdatedBy,
        },
      }
    );

    // Try to restore both trainer student lists.
    await Promise.allSettled([
      ...(oldTrainerId
        ? [syncTrainerStudent(userId, oldTrainerId)]
        : []),
      syncTrainerStudent(userId, trainerId),
    ]);

    throw new ApiError(
      500,
      "Trainer assignment could not be completed. Please try again."
    );
  }

  return res.status(200).json(
    new ApiResponse(
      200,
      {},
      "Trainer changed successfully for the selected PT plan."
    )
  );
});



// old one delete after complete checkup
// const changeTrainer = asyncHandler(async(req,res) => {
//   const userId = req.params.member_id;
//   const trainerId = req.params.trainer_id;
//   const adminId = req.user._id;
//   // later can be required for superadmin access checking
//   if(!adminId) throw new ApiError(401,"unauthorized access.");
//   if(!userId) throw new ApiError(400,"user id must required in order to change trainer!");
//   const ptbill = await Ptbill.findOne({user:userId});
//   if(!ptbill) throw new ApiError(400,"pt plan has not been purchased yet");
//   if(ptbill?.subscription[ptbill?.subscription?.length - 1]?.status === "expired") throw new ApiError(400,"pt plan has been expired , kindly renew before proceeding.");
//   if(!ptbill?.subscription[ptbill?.subscription?.length - 1]?.trainer) throw new ApiError(400,"no trainer been assigend yet");
//   if(!trainerId) throw new ApiError(400,"kindly consider choosing a trianer!");

//   const existingTrainer = await Trainer.findById(ptbill?.subscription[ptbill?.subscription?.length - 1]?.trainer);
//   // we are not checkint this thing , cuz in senario if a trianer is deleted , then this could help us , not getting error as well as at the same time we can change the trianer safely
//   // if(!existingTrainer) throw new ApiError(400,"trianer not found for current personal trainer.");
//   try {
//     if(existingTrainer){
//       await Trainer.findByIdAndUpdate(ptbill?.subscription[ptbill?.subscription?.length - 1]?.trainer,
//         {
//           $pull:{
//             students:{
//               student: userId
//             }
//           }
//         }
//       )
//     }
//   } catch (error) {
//     console.log("error in change trainer controller : ",error);
//   }
//   const lastIndex = ptbill.subscription.length - 1;
//   const final = await Ptbill.findByIdAndUpdate(ptbill._id,
//     {
//       $set:{
//         [`subscription.${lastIndex}.trainer`]:trainerId,
//         [`subscription.${lastIndex}.updatedBy`]:adminId
//       }
//     },
//     {
//       new:true
//     }
//   )
//   if(!final) throw new ApiError(500,"internal server error, contact administrator.");

//   const trainerStudentAdd = await Trainer.findByIdAndUpdate(trainerId,
//     {
//       $addToSet: {
//         students: { student: userId },
//       },
//     },
//     {
//       new: true,
//     }
//   )

//   if(!trainerStudentAdd) throw new ApiError(500,"internal server error , trainer has been changed, failed to add studnet to trianer.")

//   return res
//   .status(200)
//   .json(new ApiResponse(
//     200,
//     {},
//     "trainer have been changed successfully."
//   ))
// });

// we don't need to change the createdAt date for susbcription main model for the first time user
// because we are only evaluating the vlalues using our transacsction cretedAt date
// need to change --- the start and end date of latest susbcription and createdAt date of transaction regarding that
const chagneDate = asyncHandler(async(req,res) => {
  const userId = req.params.userId;
  const subscription = await Subscription.findOne({user:userId});

  const parseDate = (str) => {
    const [day, month, year] = str.split("-");
    return new Date(Number(year), Number(month) - 1, Number(day));
  };
  const latest = subscription?.subscription[subscription?.subscription?.length - 1];
  if(!subscription) throw new ApiError(401,"no subscription found regarding this particular user");
  const { startDate , endDate } = req.body;
  console.log(startDate,endDate);
  if(!startDate && !endDate) throw new ApiError(400,"startdate and end date must required");
  // date calculation logic and parsing logic should be proper , will be fiding out what to do
  latest.startDate = parseDate(startDate);
  latest.endDate = parseDate(endDate);
  subscription.markModified('subscription');
  await subscription.save({validateBeforeSave:false});


  return res
  .status(200)
  .json(
    new ApiResponse(
      200,
      {},
      "date have been updated successfully"
    )
  )
})

const changePtBillDate = asyncHandler(async (req, res) => {
  const userId = req.params.userId;
  const ptBill = await Ptbill.findOne({ user: userId });

  const parseDate = (str) => {
    const [day, month, year] = str.split("-");
    return new Date(Number(year), Number(month) - 1, Number(day));
  };

  if (!ptBill) throw new ApiError(401, "no PT bill found regarding this particular user");

  const latest = ptBill.subscription[ptBill.subscription.length - 1];
  const { startDate, endDate } = req.body;

  if (!startDate && !endDate) throw new ApiError(400, "startdate and end date must required");

  latest.startDate = parseDate(startDate);
  latest.endDate = parseDate(endDate);
  ptBill.markModified('subscription');
  await ptBill.save({ validateBeforeSave: false });

  return res
    .status(200)
    .json(
      new ApiResponse(
        200,
        {},
        "PT bill date have been updated successfully"
      )
    );
});

const removePt = asyncHandler(async(req,res) => {
  const userId = req.params.userId;
  const ptbill = await Ptbill.findOne({user:userId});
  if(!ptbill) throw new ApiError(400,"pt plan has not been purchased yet");
  const lastIndex = ptbill.subscription.length - 1;
  const latestStatus = ptbill?.subscription[lastIndex]?.status;
  const trainerId = ptbill?.subscription[lastIndex]?.trainer;
  if(latestStatus !== "expired" ){
    throw new ApiError(400,"pt plan is not expired yet , kindly wait for the plan to be expired before removing it.");
  }

  if(trainerId){
    const trainer = await Trainer.findById(trainerId);
    if(trainer) {
      const trainerUpdate = await Trainer.findByIdAndUpdate(trainerId,
        {
          $pull:{
            students:{
              student: userId
            }
          }
        },
        {new:true}
      )
      if(!trainerUpdate) throw new ApiError(500,"internal server error while updating trainer studnet list, contact administrator.");
    }
  }


    const updateUser = await User.findByIdAndUpdate(userId,
      {
        $unset:{
          personalTraning:""
        }
      },
      { new: true }
    )

    if(!updateUser) throw new ApiError(500,"internal server error while updating user document, contact administrator.");

    // not deleting the ptbill document because we need the record for future reference and also for generating the reports, we can only update the status to removed or something like that, will be doing that in future if needed
    return res
    .status(200)
    .json(
      new ApiResponse(
        200,
        {},
        "personal training has been removed successfully."
      )
    )
})

const archiveMember = asyncHandler(async (req, res) => {
  const { userId } = req.params;
  const admin = req.user;

  const canEdit =
    admin?.isSuperAdmin || (admin?.members?.allow && !admin?.members?.isReadOnly);
  if (!canEdit) {
    throw new ApiError(403, "You don't have permission to archive members");
  }

  if (!mongoose.isValidObjectId(userId)) {
    throw new ApiError(400, "Invalid user id");
  }

  let user = await User.findOneAndUpdate(
    { _id: userId, isArchived: true },
    { $set: { isArchived: false } },
    { new: true }
  ).select("_id username isArchived");
  if (!user) {
    user = await User.findOneAndUpdate(
      { _id: userId, isArchived: { $ne: true } },
      { $set: { isArchived: true } },
      { new: true }
    ).select("_id username isArchived");
  }

  if (!user) throw new ApiError(404, "User not found");

  return res.status(200).json(
    new ApiResponse(
      200,
      { _id: user._id, isArchived: user.isArchived },
      user.isArchived ? "Member archived" : "Member restored"
    )
  );
});


// need to review the pacakge id thing 
const addMemberToAdviceFit = asyncHandler(async (req, res) => {
  const { userId } = req.params;
  const user = await User.findById(userId).populate("subscription");
  if (!user) throw new ApiError(404, "User not found");

  // filter user latest active subscription
  const latestActive = user.subscription?.subscription?.find((sub) => sub.status === "active")

  const packageIds = await axios.get(`${process.env.ADVICEFIT_API_URL}/api/v1/packages`, 
    {
      headers: {
        Authorization: `Bearer ${process.env.ADVICEFIT_API_KEY}`,
        "Content-Type": "application/json",
      },
    }
  );

  const findPackage = packageIds.data?.data?.find((pkg) => pkg.id === (user.subscription?.packageId));

  const formatDate = (date) =>
    new Date(date).toLocaleDateString("en-CA", {
      timeZone: "Asia/Kolkata",
    });

  try {
    const response = await axios.post(
      `${process.env.ADVICEFIT_API_URL}/api/v1/members`,
      {
        name: user.username,
        email: user.email,
        phone: user.phoneNumber,
        externalId: user._id.toString(),
        package: {
          packageId: findPackage?.id || "default-package-id",
          startDate: formatDate(latestActive.startDate) || new Date(),
          endDate: formatDate(latestActive.endDate) || new Date(),
          originalPrice: latestActive?.baseAmount || 0,
          negotiatedPrice: latestActive?.finalAmount || 0,
        },
        payment: {
          amount: latestActive?.finalAmount || 0,
          method: latestActive?.paymentMethod || "cash",
        },
      },
      {
        timeout: 10000,
        headers: {
          Authorization: `Bearer ${process.env.ADVICEFIT_API_KEY}`,
          "Content-Type": "application/json",
        },
      }
    );
    if (!response.data?.success) {
      throw new ApiError(502, "AdviceFit member creation failed");
    }

    await User.findByIdAndUpdate(userId, 
      {
      $set: {
        isCreatedForAdvicefit: true
      },
    });
  } catch (error) {
    console.error("Error adding member to AdviceFit:", error.response?.data || error.message);
    throw new ApiError(500, "Failed to add member to AdviceFit");
  }

  return res.status(200).json(
    new ApiResponse(
      200,
      {},
      "Member successfully added to AdviceFit"
    )
  );
});


const syncMemberWithAdviceFit = asyncHandler(async (req, res) => {
  const { userId } = req.params;
  const user = await User.findById(userId).populate("subscription");
  if (!user) throw new ApiError(404, "User not found");

  try {
      const response = await axios.post(
        `${process.env.ADVICEFIT_API_URL}/api/v1/members/${user._id}/sync`,
        {
          force: false,
        },
        {
          timeout: 10000,
          headers: {
            Authorization: `Bearer ${process.env.ADVICEFIT_API_KEY}`,
            "Content-Type": "application/json",
          },
        }
      );

      if (!response.data?.success) {
        throw new ApiError(502, "AdviceFit member sync failed");
      }

      await User.findByIdAndUpdate(userId,
        {
          $set: {
            isSynced: true
          },
        },
        {
          new: true
        }
      )
    } catch (error) {
      console.error("Error syncing member with AdviceFit:", error.response?.data || error.message);
      throw new ApiError(500, "Failed to sync member with AdviceFit");
    }
  return res.status(200).json(
    new ApiResponse(
      200,
      {},
      "Member successfully synced with AdviceFit"
    )
  );  
});


const blockMemberAdviceFit = asyncHandler(async (req, res) => {
  const { userId } = req.params;
  const user = await User.findById(userId);
  if (!user) throw new ApiError(404, "User not found");
  if (!user.isCreatedForAdvicefit) {
    throw new ApiError(400, "Member is not registered with AdviceFit");
  }

  let response;

  try {
    response = await axios.post(
      `${process.env.ADVICEFIT_API_URL}/api/v1/members/${user._id}/block`,
      {
        force: false,
      },
      {
        timeout: 10000,
        headers: {
          Authorization: `Bearer ${process.env.ADVICEFIT_API_KEY}`,
          "Content-Type": "application/json",
        },
      }
    );
  } catch (error) {
    console.error(
      "AdviceFit block error:",
      error.response?.status || error.code
    );
    throw new ApiError(502, "Failed to block member");
  }
  if (!response.data?.success) {
    throw new ApiError(502, "AdviceFit block request failed");
  }
  return res
    .status(200)
    .json(
      new ApiResponse(
        200,
        response.data.data,
        "Member block request submitted successfully"
      )
    );
});


const unblockMemberAdviceFit = asyncHandler(async (req, res) => {
  const { userId } = req.params;
  const user = await User.findById(userId);
  if (!user) throw new ApiError(404, "User not found");
  if (!user.isCreatedForAdvicefit) {
    throw new ApiError(400, "Member is not registered with AdviceFit");
  }

  let response;
  try {
    response = await axios.post(
      `${process.env.ADVICEFIT_API_URL}/api/v1/members/${user._id}/unblock`,
      {},
      {
        timeout: 10000,
        headers: {
          Authorization: `Bearer ${process.env.ADVICEFIT_API_KEY}`,
          "Content-Type": "application/json",
        },
      }
    );
  } catch (error) {
    console.error(
      "AdviceFit unblock error:",
      error.response?.status || error.code
    );
    throw new ApiError(502, "Failed to unblock member");
  }

  if (!response.data?.success) {
    throw new ApiError(502, "AdviceFit unblock request failed");
  }

  return res
    .status(200)
    .json(
      new ApiResponse(
        200,
        response.data.data,
        "Member unblock request submitted successfully"
      )
    );
});

export {
  registerUser,
  logOutUser,
  loginUser,
  destroyUser,
  renewalSubscription,
  editUser,
  fetchAllUser,
  fetchParticularUser,
  assignPT,
  renewalPtSub,
  fetchProfile,
  checkUser,
  changePFP,
  changeTrainer,
  checkIfTempBillExist,
  chagneDate,
  removePt,
  changePtBillDate,
  fetchAllPTPlansForAParticularUser,
  archiveMember,
  addMemberToAdviceFit,
  syncMemberWithAdviceFit,
  blockMemberAdviceFit,
  unblockMemberAdviceFit
};
