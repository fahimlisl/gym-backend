import cron from "node-cron";
import { Subscription } from "../models/subscription.models.js";
import { User } from "../models/user.models.js";
import axios from "axios";
import { sendWhatsAppMessage } from "../service/sendWp.js";

console.log("subscription expiry cron loaded");

const WP_THROTTLE_MS = 30_000;
const delay = (ms) => new Promise((res) => setTimeout(res, ms));

const hasUpcomingSubscription = (subDoc) =>
  Array.isArray(subDoc?.subscription) &&
  subDoc.subscription.some((s) => s.status === "upcoming");

const expireSubscriptions = async () => {
  const now = new Date();

  try {
    const expiredSubs = await Subscription.find({
      subscription: {
        $elemMatch: { endDate: { $lt: now }, status: "active" },
      },
    }).populate("user", "username email phoneNumber");

    if (expiredSubs.length === 0) {
      console.log("[CRON] No subscriptions to expire");
      return {
        success: true,
        expired: 0,
        emailsSent: 0,
        usersDeactivated: 0,
        whatsappSent: 0,
        skippedDueToUpcoming: 0,
      };
    }

    console.log(`[CRON] Found ${expiredSubs.length} subscription(s) with expired entries`);

    const result = await Subscription.updateMany(
      {
        subscription: {
          $elemMatch: { endDate: { $lt: now }, status: "active" },
        },
      },
      { $set: { "subscription.$[elem].status": "expired" } },
      {
        arrayFilters: [{ "elem.endDate": { $lt: now }, "elem.status": "active" }],
      }
    );

    console.log(`[CRON] 💀 Expired ${result.modifiedCount} subscription(s)`);

    const withUpcoming = [];
    const withoutUpcoming = [];
    for (const sub of expiredSubs) {
      if (hasUpcomingSubscription(sub)) withUpcoming.push(sub);
      else withoutUpcoming.push(sub);
    }

    console.log(
      `[CRON] 👥 ${withoutUpcoming.length} need notification, ` +
        `${withUpcoming.length} already have upcoming plan (skipping notification)`
    );

    const userIdsToDeactivate = withoutUpcoming
      .map((s) => s.user?._id)
      .filter(Boolean);

    let usersDeactivated = 0;
    if (userIdsToDeactivate.length > 0) {
      const userUpdateResult = await User.updateMany(
        { _id: { $in: userIdsToDeactivate } },
        { $set: { isActive: false } }
      );
      usersDeactivated = userUpdateResult.modifiedCount;
      console.log(`[CRON] 🔒 Deactivated ${usersDeactivated} user(s)`);
    }

    let emailsSent = 0;
    let emailsFailed = 0;

    for (const sub of withoutUpcoming) {
      const user = sub.user;
      if (!user?.email) continue;

      const expiredEntry = sub.subscription.find(
        (s) => s.endDate < now && s.status === "active"
      );
      if (!expiredEntry) continue;

      try {
        await axios.post(process.env.N8N_WEBHOOK_URL, {
          eventType: "subscription_expired",
          memberName: user.username,
          email: user.email,
          phoneNumber: user.phoneNumber,
          plan: expiredEntry.plan,
          expiredDate: expiredEntry.endDate.toISOString(),
          expiryNoticeDate: new Date().toISOString(),
        });
        emailsSent++;
        console.log(`[CRON] 📧 Expiry email sent to ${user.email}`);
      } catch (error) {
        emailsFailed++;
        console.error(`[CRON] ❌ Failed to send email to ${user.email}:`, error.message);
      }
    }
    let whatsappSent = 0;
    let whatsappFailed = 0;
    let wpAttempted = 0;

    for (const sub of withoutUpcoming) {
      const user = sub.user;
      if (!user?.phoneNumber) continue;

      const expiredEntry = sub.subscription.find(
        (s) => s.endDate < now && s.status === "active"
      );
      if (!expiredEntry) continue;

      if (wpAttempted > 0) await delay(WP_THROTTLE_MS);
      wpAttempted++;

      try {
        const plan = expiredEntry.plan || "membership";
        const expiryDate = new Date(expiredEntry.endDate).toLocaleDateString("en-IN", {
          day: "numeric",
          month: "long",
          year: "numeric",
        });

        const msg =
              `🔔 প্রিয় ${user.username},\n\n` +
              `আপনার জিম মেম্বারশিপ (${plan} প্ল্যান) ${expiryDate} তারিখে শেষ হয়ে গেছে। 💔\n\n` +
              `আমরা আপনাকে আবারও আমাদের সাথে দেখতে চাই! আজই রিনিউ করুন এবং আপনার ফিটনেস যাত্রা চালিয়ে যান।\n\n` +
              `রিনিউ করতে ফ্রন্ট ডেস্কে চলে আসুন অথবা আমাদের কল করুন — আপনার মেম্বারশিপ নবায়ন করে ফিটনেসের লক্ষ্য পূরণের পথে আরও এগিয়ে যান। 💪😊\n\n` +
              `– THE ALPHA (A) FITNESS & EDUCATION 💚`;

        await sendWhatsAppMessage(user.phoneNumber, msg);
        whatsappSent++;
        console.log(`[CRON] 📲 WhatsApp expiry sent to ${user.phoneNumber}`);
      } catch (wpError) {
        whatsappFailed++;
        console.error(
          `[CRON] ❌ Failed to send WhatsApp to ${user.phoneNumber}:`,
          wpError.message
        );
      }
    }

    const summary = {
      success: true,
      expired: result.modifiedCount,
      usersDeactivated,
      skippedDueToUpcoming: withUpcoming.length,
      emailsSent,
      emailsFailed,
      whatsappSent,
      whatsappFailed,
      timestamp: new Date().toISOString(),
    };

    console.log(`[CRON] Summary:`, summary);
    return summary;
  } catch (error) {
    console.error("[CRON] ❌ Subscription expiry failed:", error);
    return {
      success: false,
      error: error.message,
      timestamp: new Date().toISOString(),
    };
  }
};

export const testSubscriptionExpiry = async () => {
  console.log("\n🧪 [TEST] Running manual subscription expiry test...");
  console.log("🕐 Current time:", new Date().toISOString());

  const result = await expireSubscriptions();

  console.log("\n🧪 [TEST] Test completed:", result);
  return result;
};

export const subscriptionExpiryJob = () => {
  cron.schedule(
    "05 0 * * *",
    async () => {
      console.log("\n[CRON] ⏰ Subscription expiry job started at", new Date().toISOString());
      await expireSubscriptions();
      console.log("[CRON] ✅ Subscription expiry job completed\n");
    },
    { scheduled: true, timezone: "Asia/Kolkata" }
  );

  console.log("✅ Subscription expiry cron scheduled (Daily at 12:05 AM IST)");
};

subscriptionExpiryJob();