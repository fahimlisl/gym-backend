import { asyncHandler } from "../utils/AsyncHandler.js";
import { ApiError } from "../utils/ApiError.js";

import makeWASocket, {
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestWaWebVersion,
} from "@whiskeysockets/baileys";

import path from "path";
import pino from "pino";
import fs from "fs-extra";

import { User } from "../models/user.models.js";

let sock = null;
let currentQr = null;
let isConnected = false;
let isConnecting = false;
let reconnectTimer = null;
let reconnectAttempts = 0;

const authDir = path.resolve("auth_info_baileys");

// Normalize Indian phone numbers
const normalizePhone = (phone) => {
  let digits = String(phone ?? "")
    .trim()
    .replace(/[\s()+-]/g, "");

  if (/^[6-9]\d{9}$/.test(digits)) {
    digits = "91" + digits;
  }

  if (!/^91[6-9]\d{9}$/.test(digits)) {
    throw new ApiError(400, "Invalid phone number");
  }

  return digits;
};

// Schedule reconnection with exponential backoff
const scheduleReconnect = () => {
  if (reconnectTimer) return;

  const delay = Math.min(2000 * Math.pow(2, reconnectAttempts), 30000);

  reconnectAttempts++;

  console.log(`WhatsApp reconnecting in ${delay / 1000}s`);

  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectToWhatsApp();
  }, delay);
};

// Connect to WhatsApp
async function connectToWhatsApp() {
  if (isConnecting || isConnected || sock) return;

  isConnecting = true;

  try {
    const { state, saveCreds } = await useMultiFileAuthState(authDir);

    const { version, isLatest } = await fetchLatestWaWebVersion();

    console.log("WhatsApp Web version:", version);
    console.log("Latest version:", isLatest);

    const socket = makeWASocket({
      version,
      auth: state,
      syncFullHistory: false,
      shouldSyncHistoryMessage: () => false,
      markOnlineOnConnect: false,
      logger: pino({ level: "error" }),
    });

    sock = socket;

    socket.ev.on("creds.update", async () => {
      if (sock !== socket) return;

      try {
        await saveCreds();
      } catch {
        console.error("Failed to save WhatsApp credentials");
      }
    });

    socket.ev.on(
      "connection.update",
      async ({ connection, lastDisconnect, qr }) => {
        // Ignore events from an old socket
        if (sock !== socket) return;

        if (qr) {
          currentQr = qr;
          isConnected = false;
        }

        if (connection === "open") {
          currentQr = null;
          isConnected = true;
          reconnectAttempts = 0;

          if (reconnectTimer) {
            clearTimeout(reconnectTimer);
            reconnectTimer = null;
          }

          console.log("WhatsApp connected successfully");
        }

        if (connection === "close") {
          isConnected = false;
          currentQr = null;
          sock = null;

          const statusCode = lastDisconnect?.error?.output?.statusCode;
          console.error("WhatsApp disconnected:", {
            statusCode,
            message: lastDisconnect?.error?.message,
          });

          if (statusCode === DisconnectReason.loggedOut) {
            console.log("WhatsApp session logged out");

            try {
              await fs.remove(authDir);
              console.log("WhatsApp authentication cleared");
            } catch {
              console.error("Failed to clear WhatsApp authentication");
              return;
            }
          }

          scheduleReconnect();
        }
      }
    );
  } catch {
    sock = null;
    isConnected = false;

    console.error("WhatsApp connection failed");

    scheduleReconnect();
  } finally {
    isConnecting = false;
  }
}

// Initialize WhatsApp connection
connectToWhatsApp();

// Reusable WhatsApp message service
export const sendWhatsAppMessage = async (phone, message) => {
  const digits = normalizePhone(phone);

  if (!isConnected || !sock?.user) {
    throw new ApiError(503, "WhatsApp is not connected");
  }

  const socket = sock;
  const jid = `${digits}@s.whatsapp.net`;

  let stage = "number_lookup";

  try {
    console.log("[WhatsApp] Checking recipient...");

    const [result] = (await socket.onWhatsApp(jid)) ?? [];

    if (!result?.exists) {
      throw new ApiError(400, "Number not on WhatsApp");
    }

    stage = "send_message";

    console.log("[WhatsApp] Recipient verified");

    if (!isConnected || sock !== socket) {
      throw new ApiError(503, "Connection interrupted");
    }

await socket.sendMessage(jid, {
  text: message,
});

    console.log("[WhatsApp] Message submitted");

    return true;
  } catch (error) {
console.error("[WhatsApp] Delivery failed:", {
  stage,
  message: error.message,
  statusCode: error.output?.statusCode || error.status,
  payloadMessage: error.output?.payload?.message,
  stack: error.stack,
});
    if (error instanceof ApiError) {
      throw error;
    }

    throw new ApiError(503, "WhatsApp delivery failed");
  }
};

// Existing admin message controller
const sendWpMessage = asyncHandler(async (req, res) => {
  const { phone, message, userId } = req.body ?? {};

  if (!phone || typeof message !== "string" || !message.trim()) {
    return res.status(400).json({
      success: false,
      error: "Phone and message are required",
    });
  }

  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);

  // Preserve existing daily reminder restriction
  if (userId) {
    const user = await User.findById(userId).select("reminderSentAt");

    if (user?.reminderSentAt && new Date(user.reminderSentAt) >= todayStart) {
      return res.status(429).json({
        success: false,
        error:
          "A WhatsApp message has already been sent to this user today. Try again tomorrow.",
      });
    }
  }

  try {
    await sendWhatsAppMessage(phone, message);
  } catch (error) {
    return res.status(error.status || 500).json({
      success: false,
      error:
        error instanceof ApiError
          ? error.message
          : "Unable to send WhatsApp message",
    });
  }

  if (userId) {
    await User.findByIdAndUpdate(userId, {
      reminderSentAt: new Date(),
    });
  }

  return res.status(200).json({
    success: true,
  });
});

// WhatsApp connection status
export const getWhatsAppStatus = () => ({
  connected: Boolean(isConnected && sock?.user),
  qr: currentQr,
});

export { sendWpMessage };