import "dotenv/config";
import mongoose from "mongoose";
import { Queue, Worker } from "bullmq";
import { DB_NAME } from "../../constants.js";
import redis from "../../utils/redis.js";
import * as models from "../../models/onlinePT.models.js";
const { OnlinePTOutbox } = models;
import { processOnlinePTJob } from "./notifications.js";

const queueName = "alphagym-online-pt";
const uriOptions = redis.options;
const connection = {
  host: uriOptions.host, port: uriOptions.port, password: uriOptions.password,
  db: uriOptions.db, username: uriOptions.username, tls: uriOptions.tls,
  maxRetriesPerRequest: null,
};

if (!process.env.MONGO_URI) throw new Error("MONGO_URI is required");
await mongoose.connect(`${process.env.MONGO_URI}/${DB_NAME}`);
await Promise.all(Object.values(models).map((model) => model.init()));

const queue = new Queue(queueName, { connection: { ...connection, maxRetriesPerRequest: 1 } });
const worker = new Worker(queueName, (job) => processOnlinePTJob(job.data.id),
  { connection, concurrency: 4 });

worker.on("error", () => console.error("[online-pt] reminder worker unavailable"));
worker.on("failed", (job) => console.error("[online-pt] reminder job failed", job?.id));
queue.on("error", () => console.error("[online-pt] reminder queue unavailable"));

async function dispatch() {
  const now = Date.now();
  const pending = await OnlinePTOutbox.find({
    doneAt: null,
    $or: [
      { queuedAt: null, dueAt: { $lte: new Date(now + 24 * 3600000) } },
      { queuedAt: { $lt: new Date(now - 5 * 60000) }, dueAt: { $lte: new Date(now) } },
    ],
  }).sort({ dueAt: 1 }).limit(100).lean();
  for (const event of pending) {
    const job = await queue.add(event.kind, { id: event._id }, {
      jobId: event._id, delay: Math.max(0, +event.dueAt - now), attempts: 8,
      backoff: { type: "exponential", delay: 2000 }, removeOnComplete: true,
    });
    if (await job.getState() === "failed") await job.retry("failed", { resetAttemptsMade: true });
    await OnlinePTOutbox.updateOne({ _id: event._id, doneAt: null }, { $set: { queuedAt: new Date() } });
  }
}

let activeDispatch;
const interval = setInterval(tick, 5000);
function tick() {
  activeDispatch ??= dispatch()
    .catch(() => console.error("[online-pt] outbox dispatch failed; will retry"))
    .finally(() => { activeDispatch = undefined; });
}
tick();

async function stop() {
  clearInterval(interval);
  await activeDispatch;
  await worker.close();
  await queue.close();
  await mongoose.disconnect();
  redis.disconnect();
}
process.once("SIGTERM", stop);
process.once("SIGINT", stop);
