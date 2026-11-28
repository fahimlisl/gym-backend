import { Offer } from "../models/offer.models.js";
import { ApiResponse } from "../utils/ApiResponse.js";
import { asyncHandler } from "../utils/AsyncHandler.js";
import { User } from "../models/user.models.js";
import { Broadcast, BroadcastRecipient } from "../models/broadcast.models.js";
import { sendWhatsAppMessage,getWhatsAppStatus } from "../service/sendWp.js";
import mongoose from "mongoose";
import { ApiError } from "../utils/ApiError.js";

const addOffer = asyncHandler(async (req, res) => {
  const {
    title,
    description,
    discountType,
    discountValue,
    totalSlots,
    maxDiscount,
    minAmount,
    coupon,
    category,
    startDate,
    expiryDate,
    isActive,
    badgeText,
  } = req.body;

  if (!title || !discountType || !discountValue || !totalSlots || !coupon || !category) {
    return res.status(400).json({
      success: false,
      message: "Missing required fields",
    });
  }

  if (startDate && expiryDate && new Date(startDate) > new Date(expiryDate)) {
    return res.status(400).json({
      success: false,
      message: "Start date cannot be after expiry date",
    });
  }

  const offer = await Offer.create({
    title: title.trim(),
    description,
    discountType,
    discountValue,
    totalSlots,
    maxDiscount,
    minAmount,
    coupon,
    category,
    startDate: startDate ? new Date(startDate) : undefined,
    expiryDate: expiryDate ? new Date(expiryDate) : undefined,
    isActive: isActive ?? true,
    badgeText,
  });

  res.status(201).json({
    success: true,
    message: "Offer created successfully",
    offer,
  });
});

const editOffer = asyncHandler(async (req, res) => {
  const { offerId } = req.params;

  const updateData = { ...req.body };

  if (Object.keys(updateData).length === 0) {
    return res.status(400).json({
      success: false,
      message: "No data provided to update",
    });
  }

  if (
    updateData.startDate &&
    updateData.expiryDate &&
    new Date(updateData.startDate) > new Date(updateData.expiryDate)
  ) {
    return res.status(400).json({
      success: false,
      message: "Start date cannot be after expiry date",
    });
  }
  if (updateData.startDate) {
    updateData.startDate = new Date(updateData.startDate);
  }

  if (updateData.expiryDate) {
    updateData.expiryDate = new Date(updateData.expiryDate);
  }

  if (updateData.title) {
    updateData.title = updateData.title.trim();
  }

  const offer = await Offer.findByIdAndUpdate(
    offerId,
    { $set: updateData },
    { new: true, runValidators: true }
  );

  if (!offer) {
    return res.status(404).json({
      success: false,
      message: "Offer not found",
    });
  }

  res.status(200).json({
    success: true,
    message: "Offer updated successfully",
    offer,
  });
});


const deleteOffer = asyncHandler(async (req, res) => {
  const { offerId } = req.params;

  const offer = await Offer.findByIdAndDelete(offerId);

  if (!offer) {
    return res.status(404).json({
      success: false,
      message: "Offer not found",
    });
  }

  res.status(200).json({
    success: true,
    message: "Offer deleted successfully",
  });
});

const toggleOfferActive = asyncHandler(async (req, res) => {
  const { offerId } = req.params;

  const offer = await Offer.findById(offerId);

  if (!offer) {
    return res.status(404).json({
      success: false,
      message: "Offer not found",
    });
  }

  offer.isActive = !offer.isActive;
  await offer.save();

  res.status(200).json({
    success: true,
    message: `Offer ${offer.isActive ? "activated" : "deactivated"} successfully`,
    offer,
  });
});

const fetchOffer = asyncHandler(async(req,res) => {
    const offer = await Offer.find({})
    return res
    .status(200)
    .json(
      new ApiResponse(
        200,
        offer,
        "fetched successfully"
      )
    )
});


// boradcast controller starts here 

const SEND_INTERVAL_MS = 30 * 1000;       // gap between two messages
const WA_WAIT_TIMEOUT_MS = 2 * 60 * 1000; // how long to wait for WhatsApp to reconnect before pausing
const MAX_CONSECUTIVE_FAILURES = 5;       // pause the broadcast if this many sends fail in a row
const MAX_MESSAGE_LENGTH = 4000;

const AUDIENCES = ["ALL", "ACTIVE", "EXPIRED", "ARCHIVED"];
const RECIPIENT_STATUSES = ["pending", "sending", "sent", "failed", "skipped", "cancelled"];
const NOT_ON_WHATSAPP = "Number not on WhatsApp";

const canViewBroadcasts = (admin) => admin?.isSuperAdmin || admin?.offers?.allow;
const canSendBroadcasts = (admin) =>
  admin?.isSuperAdmin || (admin?.offers?.allow && !admin?.offers?.isReadOnly);

const assertCanView = (admin) => {
  if (!canViewBroadcasts(admin)) throw new ApiError(403, "You don't have permission to view broadcasts");
};
const assertCanSend = (admin) => {
  if (!canSendBroadcasts(admin)) throw new ApiError(403, "You don't have permission to send broadcasts");
};
const assertValidId = (id) => {
  if (!mongoose.isValidObjectId(id)) throw new ApiError(400, "Invalid broadcast id");
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const interruptibleSleep = async (ms, id) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (stopRequests.has(id)) return;
    await sleep(Math.min(1000, end - Date.now()));
  }
};

const renderTemplate = (template, rec) =>
  template
    .replace(/\{name\}/gi, rec.name || "Member")
    .replace(/\{phone\}/gi, rec.phone || "");

const latestSubStatus = (user) => {
  const subs = user?.subscription?.subscription;
  if (!Array.isArray(subs) || subs.length === 0) return "none";
  return (
    [...subs].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))[0]?.status ?? "none"
  );
};
const resolveAudience = async (audience) => {
  const filter = audience === "ARCHIVED" ? { isArchived: true } : { isArchived: { $ne: true } };

  let query = User.find(filter).select("username phoneNumber");
  if (audience === "ACTIVE" || audience === "EXPIRED") {
    query = query
      .select("subscription")
      .populate({ path: "subscription", select: "subscription.status subscription.createdAt" });
  }

  const users = await query.lean();

  if (audience === "ACTIVE") return users.filter((u) => latestSubStatus(u) === "active");
  if (audience === "EXPIRED") return users.filter((u) => latestSubStatus(u) === "expired");
  return users;
};

const activeRuns = new Set();
const stopRequests = new Set();  

const waitForWhatsApp = async (timeoutMs, id) => {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (getWhatsAppStatus().connected) return true;
    if (stopRequests.has(id)) return false;
    await sleep(2000);
  }
  return getWhatsAppStatus().connected;
};

const pauseBroadcast = (id, reason) =>
  Broadcast.updateOne(
    { _id: id, status: "sending" },
    { $set: { status: "paused", pauseReason: reason } }
  );

const runBroadcast = async (broadcastId) => {
  const id = String(broadcastId);
  if (activeRuns.has(id)) return; // already running here
  activeRuns.add(id);
  stopRequests.delete(id);

  try {
    const broadcast = await Broadcast.findById(id);
    if (!broadcast || ["completed", "cancelled"].includes(broadcast.status)) return;

    broadcast.status = "sending";
    broadcast.pauseReason = null;
    if (!broadcast.startedAt) broadcast.startedAt = new Date();
    await broadcast.save();

    const interrupted = await BroadcastRecipient.updateMany(
      { broadcast: id, status: "sending" },
      { $set: { status: "failed", error: "Interrupted by a server restart, delivery unknown" } }
    );
    if (interrupted.modifiedCount) {
      await Broadcast.updateOne({ _id: id }, { $inc: { failedCount: interrupted.modifiedCount } });
    }

    let consecutiveFailures = 0;

    while (true) {
      if (stopRequests.has(id)) break;

      const current = await Broadcast.findById(id).select("status message");
      if (!current || current.status !== "sending") break; // cancelled or paused elsewhere

      const rec = await BroadcastRecipient.findOneAndUpdate(
        { broadcast: id, status: "pending" },
        { $set: { status: "sending", lastAttemptAt: new Date() }, $inc: { attempts: 1 } },
        { sort: { _id: 1 }, new: true }
      );

      if (!rec) {
        await Broadcast.updateOne(
          { _id: id, status: "sending" },
          { $set: { status: "completed", completedAt: new Date() } }
        );
        break;
      }

      const connected = await waitForWhatsApp(WA_WAIT_TIMEOUT_MS, id);
      if (!connected) {
        const cancelled = stopRequests.has(id);
        await BroadcastRecipient.updateOne(
          { _id: rec._id },
          { $set: { status: cancelled ? "cancelled" : "pending" }, $inc: { attempts: -1 } }
        );
        if (!cancelled) await pauseBroadcast(id, "WhatsApp is not connected");
        break;
      }

      const text = renderTemplate(current.message, rec);
      let messageWasAttempted = true;

      try {
        await sendWhatsAppMessage(rec.phone, text);
        await BroadcastRecipient.updateOne(
          { _id: rec._id },
          { $set: { status: "sent", sentAt: new Date(), renderedMessage: text, error: null } }
        );
        await Broadcast.updateOne({ _id: id }, { $inc: { sentCount: 1 } });
        consecutiveFailures = 0;
      } catch (err) {
        const errorMessage = err?.message || "Send failed";

        if (errorMessage === NOT_ON_WHATSAPP) {
          messageWasAttempted = false;
          await BroadcastRecipient.updateOne(
            { _id: rec._id },
            { $set: { status: "skipped", error: errorMessage } }
          );
          await Broadcast.updateOne({ _id: id }, { $inc: { skippedCount: 1 } });
        } else {
          consecutiveFailures += 1;
          await BroadcastRecipient.updateOne(
            { _id: rec._id },
            { $set: { status: "failed", error: errorMessage } }
          );
          await Broadcast.updateOne({ _id: id }, { $inc: { failedCount: 1 } });
        }
      }

      if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
        await pauseBroadcast(id, `Paused after ${MAX_CONSECUTIVE_FAILURES} failed sends in a row`);
        break;
      }

      if (messageWasAttempted) {
        const hasMore = await BroadcastRecipient.exists({ broadcast: id, status: "pending" });
        if (hasMore) await interruptibleSleep(SEND_INTERVAL_MS, id);
      }
    }
  } catch (err) {
    console.error(`[broadcast ${id}] worker error:`, err);
    await pauseBroadcast(id, "Unexpected server error").catch(() => {});
  } finally {
    activeRuns.delete(id);
    stopRequests.delete(id);
  }
};

// call once after the DB connects, so a restart doesn't abandon a running broadcast
const resumeInterruptedBroadcasts = async () => {
  const pending = await Broadcast.find({ status: { $in: ["queued", "sending"] } }).select("_id");
  pending.forEach((b) =>
    runBroadcast(b._id).catch((err) => console.error("[broadcast] resume failed:", err))
  );
};

const broadCastOffer = asyncHandler(async (req, res) => {
  assertCanSend(req.user);

  const { message, audience = "ALL" } = req.body;

  if (typeof message !== "string" || !message.trim()) {
    throw new ApiError(400, "Message is required");
  }
  if (message.length > MAX_MESSAGE_LENGTH) {
    throw new ApiError(400, `Message can be at most ${MAX_MESSAGE_LENGTH} characters`);
  }
  if (!AUDIENCES.includes(audience)) {
    throw new ApiError(400, `Audience must be one of ${AUDIENCES.join(", ")}`);
  }
  if (!getWhatsAppStatus().connected) {
    throw new ApiError(503, "WhatsApp is not connected. Scan the QR code first.");
  }

  const unfinished = await Broadcast.exists({ status: { $in: ["queued", "sending", "paused"] } });
  if (unfinished) {
    throw new ApiError(
      409,
      "Another broadcast is still in progress. Wait for it to finish, resume it or cancel it first."
    );
  }

  const members = await resolveAudience(audience);
  if (members.length === 0) throw new ApiError(400, "No members match this audience");

  const broadcast = await Broadcast.create({
    message: message.trim(),
    audience,
    createdBy: req.user._id,
    totalRecipients: members.length,
    intervalSeconds: SEND_INTERVAL_MS / 1000,
  });

  await BroadcastRecipient.insertMany(
    members.map((u) => ({
      broadcast: broadcast._id,
      user: u._id,
      name: u.username || "",
      phone: String(u.phoneNumber),
    }))
  );

  runBroadcast(broadcast._id).catch((err) =>
    console.error(`[broadcast ${broadcast._id}] failed to start:`, err)
  );

  return res
    .status(202)
    .json(new ApiResponse(202, broadcast, `Broadcast started for ${members.length} member(s)`));
});

const getAudiencePreview = asyncHandler(async (req, res) => {
  assertCanView(req.user);

  const audience = String(req.query.audience || "ALL");
  if (!AUDIENCES.includes(audience)) {
    throw new ApiError(400, `Audience must be one of ${AUDIENCES.join(", ")}`);
  }

  const members = await resolveAudience(audience);

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        audience,
        count: members.length,
        intervalSeconds: SEND_INTERVAL_MS / 1000,
        estimatedMinutes: Math.ceil((members.length * SEND_INTERVAL_MS) / 60000),
      },
      "Audience preview"
    )
  );
});

const getBroadcastWhatsAppStatus = asyncHandler(async (req, res) => {
  assertCanView(req.user);
  return res
    .status(200)
    .json(new ApiResponse(200, { connected: !!getWhatsAppStatus().connected }, "WhatsApp status"));
});

const getBroadcastHistory = asyncHandler(async (req, res) => {
  assertCanView(req.user);

  const limit = Math.min(Math.max(Number(req.query.limit) || 20, 1), 50);
  const page = Math.max(Number(req.query.page) || 1, 1);

  const [items, total] = await Promise.all([
    Broadcast.find()
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate("createdBy", "name username")
      .lean(),
    Broadcast.countDocuments(),
  ]);

  return res.status(200).json(
    new ApiResponse(
      200,
      { items, pagination: { page, limit, total, pages: Math.ceil(total / limit) } },
      "Broadcast history"
    )
  );
});

const getBroadcastDetails = asyncHandler(async (req, res) => {
  assertCanView(req.user);

  const { broadcastId } = req.params;
  assertValidId(broadcastId);

  const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
  const page = Math.max(Number(req.query.page) || 1, 1);
  const { status } = req.query;

  const broadcast = await Broadcast.findById(broadcastId).populate("createdBy", "name username").lean();
  if (!broadcast) throw new ApiError(404, "Broadcast not found");

  const filter = { broadcast: broadcastId };
  if (status && RECIPIENT_STATUSES.includes(status)) filter.status = status;

  const [recipients, total] = await Promise.all([
    BroadcastRecipient.find(filter)
      .sort({ _id: 1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .select("-renderedMessage")
      .lean(),
    BroadcastRecipient.countDocuments(filter),
  ]);

  return res.status(200).json(
    new ApiResponse(
      200,
      { broadcast, recipients, pagination: { page, limit, total, pages: Math.ceil(total / limit) } },
      "Broadcast details"
    )
  );
});

const cancelBroadcast = asyncHandler(async (req, res) => {
  assertCanSend(req.user);

  const { broadcastId } = req.params;
  assertValidId(broadcastId);

  const broadcast = await Broadcast.findOneAndUpdate(
    { _id: broadcastId, status: { $in: ["queued", "sending", "paused"] } },
    { $set: { status: "cancelled", cancelledAt: new Date(), cancelledBy: req.user._id } },
    { new: true }
  );
  if (!broadcast) throw new ApiError(400, "Broadcast not found or already finished");

  if (activeRuns.has(String(broadcastId))) stopRequests.add(String(broadcastId));

  await BroadcastRecipient.updateMany(
    { broadcast: broadcastId, status: "pending" },
    { $set: { status: "cancelled" } }
  );

  return res.status(200).json(new ApiResponse(200, broadcast, "Broadcast cancelled"));
});

const resumeBroadcast = asyncHandler(async (req, res) => {
  assertCanSend(req.user);

  const { broadcastId } = req.params;
  assertValidId(broadcastId);

  const broadcast = await Broadcast.findOne({ _id: broadcastId, status: "paused" });
  if (!broadcast) throw new ApiError(400, "Only a paused broadcast can be resumed");

  if (!getWhatsAppStatus().connected) {
    throw new ApiError(503, "WhatsApp is not connected. Scan the QR code first.");
  }

  runBroadcast(broadcast._id).catch((err) =>
    console.error(`[broadcast ${broadcast._id}] failed to resume:`, err)
  );

  return res.status(200).json(new ApiResponse(200, broadcast, "Broadcast resumed"));
});

export {
  addOffer,
  editOffer,
  deleteOffer,
  toggleOfferActive,
  fetchOffer,
  broadCastOffer,
  getAudiencePreview,
  getBroadcastWhatsAppStatus,
  getBroadcastHistory,
  getBroadcastDetails,
  cancelBroadcast,
  resumeBroadcast,
  resumeInterruptedBroadcasts
}