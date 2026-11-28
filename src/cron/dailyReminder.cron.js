import cron from "node-cron";
import { User } from "../models/user.models.js";
import { Subscription } from "../models/subscription.models.js";
import { Ptbill } from "../models/ptbill.models.js";
import { sendWhatsAppMessage } from "../service/sendWp.js";

const delay = (ms) => new Promise((res) => setTimeout(res, ms));

let isRunning = false;

const buildMessage = (user, membershipPlan, ptPlan, membershipExpiryDate, ptExpiryDate) => {
  const name = user.username || "সদস্য";
  const lines = [];

  lines.push(`🔔 শুভ সকাল, ${name}!`);

  if (membershipPlan && ptPlan) {
    lines.push(`আপনার জিম মেম্বারশিপ (${membershipPlan}) এবং পার্সোনাল ট্রেনিং (${ptPlan}) — দুটোই শেষ হয়ে গেছে।`);
    if (membershipExpiryDate) lines.push(`📅 মেম্বারশিপের শেষ তারিখ: ${membershipExpiryDate}`);
    if (ptExpiryDate) lines.push(`📅 PT-এর শেষ তারিখ: ${ptExpiryDate}`);
  } else if (membershipPlan) {
    lines.push(`আপনার জিম মেম্বারশিপ (${membershipPlan}) শেষ হয়ে গেছে।`);
    if (membershipExpiryDate) lines.push(`📅 শেষ হয়েছে: ${membershipExpiryDate}`);
  } else if (ptPlan) {
    lines.push(`আপনার পার্সোনাল ট্রেনিং সাবস্ক্রিপশন (${ptPlan}) শেষ হয়ে গেছে।`);
    if (ptExpiryDate) lines.push(`📅 শেষ হয়েছে: ${ptExpiryDate}`);
  }

  lines.push(`\nপিছিয়ে পড়বেন না — আজই রিনিউ করুন এবং আবার ট্র্যাকে ফিরে আসুন! 💪`);
  lines.push(`আমাদের সাথে যোগাযোগ করুন অথবা ফ্রন্ট ডেস্কে চলে আসুন।`);
  lines.push(`\n– THE ALPHA (A) FITNESS & EDUCATION 💚`);

  return lines.join("\n");
};

const latestExpired = (arr) =>
  [...(arr || [])]
    .filter((s) => s.status === "expired")
    .sort((a, b) => new Date(b.endDate) - new Date(a.endDate))[0] || null;

const hasFuturePlan = (arr) =>
  (arr || []).some((s) => s.status === "active" || s.status === "upcoming");

const sendDailyReminders = async () => {
  if (isRunning) {
    console.log("[REMINDER] Previous run still in progress – skipping this cycle.");
    return;
  }
  isRunning = true;

  console.log("[REMINDER] Starting daily expired‑member reminders...");

  const results = { total: 0, sent: 0, skipped: 0, failed: 0 };

  try {
    const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);

    const expiredUsers = await User.find({ isActive: false, isArchived: { $ne: true } })
      .select("_id username phoneNumber reminderSentAt isArchived")
      .lean();

    results.total = expiredUsers.length;

    for (const user of expiredUsers) {
      if (!user.phoneNumber) {
        console.log(`[REMINDER] Skipping ${user.username || user._id}: no phoneNumber`);
        results.skipped++;
        continue;
      }
      if (user.reminderSentAt && new Date(user.reminderSentAt) >= oneDayAgo) {
        console.log(`[REMINDER] Already reminded ${user.username} within 24h – skipping.`);
        results.skipped++;
        continue;
      }

      const sub = await Subscription.findOne({ user: user._id }).lean();
      const pt  = await Ptbill.findOne({ user: user._id }).lean();

      const membershipExpiredEntry = latestExpired(sub?.subscription);
      const ptExpiredEntry         = latestExpired(pt?.subscription);

      const hasMembershipExpired = !!membershipExpiredEntry && !hasFuturePlan(sub?.subscription);
      const hasPTExpired         = !!ptExpiredEntry         && !hasFuturePlan(pt?.subscription);

      if (!hasMembershipExpired && !hasPTExpired) {
        results.skipped++;
        continue;
      }

      const membershipPlan = membershipExpiredEntry?.plan || null;
      const ptPlan         = ptExpiredEntry?.plan || null;
      const fmt = (d) =>
        d ? new Date(d).toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric" }) : null;
      const membershipExpiryDate = fmt(membershipExpiredEntry?.endDate);
      const ptExpiryDate         = fmt(ptExpiredEntry?.endDate);

      const msg = buildMessage(user, membershipPlan, ptPlan, membershipExpiryDate, ptExpiryDate);

      try {
        await sendWhatsAppMessage(user.phoneNumber, msg);
        await User.findByIdAndUpdate(user._id, { reminderSentAt: new Date() });
        results.sent++;
        console.log(`[REMINDER] Sent to ${user.username} (${user.phoneNumber})`);
      } catch (err) {
        results.failed++;
        console.error(`[REMINDER] Failed for ${user.username}:`, err.message);
      }

      await delay(15_000);
    }

    console.log(`[REMINDER] Done. Total: ${results.total}, Sent: ${results.sent}, Skipped: ${results.skipped}, Failed: ${results.failed}`);
    return results;
  } catch (error) {
    console.error("[REMINDER] Cron error:", error);
  } finally {
    isRunning = false;
  }
};

export const testDailyReminders = async () => {
  console.log("\n🧪 [TEST-REMINDER] Running manual daily reminder test...");
  const result = await sendDailyReminders();
  console.log("\n🧪 [TEST-REMINDER] Completed:", result);
  return result;
};

let cronJob = null;

export const dailyReminderJob = () => {
  if (cronJob) {
    console.log("[REMINDER] Cron already scheduled – skipping duplicate registration.");
    return;
  }

  cronJob = cron.schedule("30 4 * * *", async () => {
    console.log(`\n[REMINDER] ⏰ Daily reminder job started at ${new Date().toISOString()}`);
    await sendDailyReminders();
    console.log("[REMINDER] ✅ Daily reminder job completed\n");
  }, {
    scheduled: true,
    timezone: "Asia/Kolkata",
  });

  console.log("✅ Daily reminder cron scheduled (Daily at 4:30 AM IST)");
};

dailyReminderJob();