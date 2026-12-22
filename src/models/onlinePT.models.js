import mongoose, { Schema } from "mongoose";

const ref = (name) => ({ type: Schema.Types.ObjectId, ref: name, required: true });
const assignment = new Schema({
  member: { ...ref("User"), unique: true },
  trainer: { ...ref("Trainer"), index: true },
  assignedBy: ref("Admin"),
}, { timestamps: true });

const credit = new Schema({
  subscription: ref("DigitalSubscription"),
  state: { type: String, enum: ["reserved", "consumed", "released"], required: true },
  settledAt: Date,
}, { _id: false });

const session = new Schema({
  member: ref("User"),
  trainer: ref("Trainer"),
  title: { type: String, required: true },
  startAt: { type: Date, required: true },
  endAt: { type: Date, required: true },
  status: {
    type: String, enum: ["scheduled", "live", "verifying", "completed", "cancelled", "missed"],
    default: "scheduled", required: true,
  },
  revision: { type: Number, default: 1 },
  callId: { type: String, unique: true, required: true },
  callType: String,
  requestKey: { type: String, required: true },
  requestFingerprint: { type: String, required: true },
  startedAt: Date,
  endedAt: Date,
  attendanceVerifiedAt: Date,
  liveDeadline: Date,
  cancelledAt: Date,
  cancellationReason: String,
  completedAt: Date,
  remarks: String,
  credit,
  trainerAttended: Boolean,
  memberAttended: { type: Boolean, default: false },
  actualDurationSeconds: { type: Number, default: 0 },
}, { timestamps: true });
session.index({ trainer: 1, requestKey: 1 }, { unique: true });
for (const actor of ["trainer", "member"]) {
  session.index({ [actor]: 1, startAt: 1, _id: 1 });
  session.index({ [actor]: 1, status: 1, startAt: 1, endAt: 1 });
}
session.index({ "credit.subscription": 1, "credit.state": 1 });
session.index({ startAt: -1, _id: -1 });
session.index({ status: 1, startAt: -1, _id: -1 });
session.index({ status: 1, endAt: 1 });
session.index({ status: 1, liveDeadline: 1 });

const presence = new Schema({
  session: ref("OnlinePTSession"),
  role: { type: String, enum: ["member", "trainer"], required: true },
  visitKey: { type: String, required: true },
  providerSessionId: String,
  joinedAt: Date,
  leftAt: Date,
  verifiedByReport: Boolean,
}, { timestamps: true });
presence.index({ session: 1, visitKey: 1 }, { unique: true });

const outbox = new Schema({
  _id: String,
  session: ref("OnlinePTSession"),
  kind: { type: String, required: true },
  revision: { type: Number, required: true },
  dueAt: { type: Date, required: true },
  queuedAt: Date,
  doneAt: Date,
}, { timestamps: true });
outbox.index({ doneAt: 1, queuedAt: 1, dueAt: 1 });
outbox.index({ doneAt: 1 }, { expireAfterSeconds: 30 * 86400 });

const notification = new Schema({
  _id: String,
  member: ref("User"),
  session: ref("OnlinePTSession"),
  title: { type: String, required: true },
  body: { type: String, required: true },
  kind: { type: String, required: true },
  readAt: Date,
}, { timestamps: true });
notification.index({ member: 1, createdAt: -1, _id: -1 });
notification.index({ member: 1, readAt: 1 });

const device = new Schema({
  _id: String,
  member: ref("User"),
  platform: { type: String, enum: ["ios", "android"], required: true },
  mobileSessionId: { type: String, required: true },
}, { timestamps: true });
device.index({ member: 1, mobileSessionId: 1 });

const lock = new Schema({ _id: String, revision: Number });
const receipt = new Schema({
  _id: String, endedAt: Date,
  receivedAt: { type: Date, default: Date.now, expires: 30 * 86400 },
});

export const OnlinePTAssignment = mongoose.model("OnlinePTAssignment", assignment);
export const OnlinePTSession = mongoose.model("OnlinePTSession", session);
export const OnlinePTPresence = mongoose.model("OnlinePTPresence", presence);
export const OnlinePTOutbox = mongoose.model("OnlinePTOutbox", outbox);
export const OnlinePTNotification = mongoose.model("OnlinePTNotification", notification);
export const OnlinePTPushDevice = mongoose.model("OnlinePTPushDevice", device);
export const OnlinePTLock = mongoose.model("OnlinePTLock", lock);
export const OnlinePTWebhookReceipt = mongoose.model("OnlinePTWebhookReceipt", receipt);

const audit = new Schema({
  admin: ref("Admin"),
  action: { type: String, required: true },
  target: { type: Schema.Types.ObjectId, required: true },
  reason: String,
  before: Schema.Types.Mixed,
  after: Schema.Types.Mixed,
}, { timestamps: { createdAt: true, updatedAt: false } });
audit.index({ createdAt: -1, _id: -1 });
export const OnlinePTAudit = mongoose.model("OnlinePTAudit", audit);
