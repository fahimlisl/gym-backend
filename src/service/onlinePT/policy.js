import { ApiError } from "../../utils/ApiError.js";

export const REMINDER_MINUTES = [30, 20, 10, 5];
export const FINAL_STATUSES = ["completed", "missed", "cancelled"];

export function sessionId(value) {
  if (typeof value !== "string" || !/^[a-f\d]{24}$/i.test(value)) {
    throw new ApiError(400, "Invalid identifier");
  }
  return value;
}

export function text(value, max, label) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max) {
    throw new ApiError(400, `Enter a valid ${label}`);
  }
  return value.trim();
}

export function date(value) {
  if (typeof value !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) {
    throw new ApiError(400, "Use an ISO timestamp with a timezone");
  }
  const parsed = new Date(value);
  if (!Number.isFinite(+parsed)) throw new ApiError(400, "Invalid timestamp");
  const calendar = new Date(`${value.slice(0, 10)}T00:00:00.000Z`);
  if (!Number.isFinite(+calendar) || calendar.toISOString().slice(0, 10) !== value.slice(0, 10)) {
    throw new ApiError(400, "Invalid calendar date");
  }
  return parsed;
}

export function windowFrom(body) {
  const startAt = date(body?.startAt);
  const endAt = date(body?.endAt);
  if (endAt <= startAt) throw new ApiError(400, "The end must follow the start");
  return { startAt, endAt };
}

function intervals(visits, role, start, end) {
  const bounds = visits.filter((visit) => visit.role === role && visit.joinedAt).map((visit) => [
    Math.max(+start, +visit.joinedAt), Math.min(+end, visit.leftAt ? +visit.leftAt : +end),
  ]).filter(([from, until]) => from < until).sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const range of bounds) {
    const last = merged.at(-1);
    if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
    else merged.push(range);
  }
  return merged;
}

export function attendanceSummary(visits, start, end) {
  if (!start) return { trainerAttended: false, memberAttended: false, actualDurationSeconds: 0 };
  const members = intervals(visits, "member", start, end);
  const trainers = intervals(visits, "trainer", start, end);
  let seconds = 0;
  let member = 0;
  let trainer = 0;
  while (member < members.length && trainer < trainers.length) {
    const [a, b] = members[member];
    const [c, d] = trainers[trainer];
    seconds += Math.max(0, Math.min(b, d) - Math.max(a, c));
    if (b <= d) member++;
    else trainer++;
  }
  return { trainerAttended: trainers.length > 0, memberAttended: members.length > 0, actualDurationSeconds: Math.floor(seconds / 1000) };
}

const messages = {
  scheduled: ["Session scheduled", "Your trainer scheduled an Online PT session."],
  rescheduled: ["Session updated", "Your trainer updated an Online PT session."],
  cancelled: ["Session cancelled", "Your trainer cancelled an Online PT session."],
  started: ["Your trainer is ready", "Your Online PT session is live."],
  "not-joined": ["Your trainer is waiting", "Join your live Online PT session when you’re ready."],
};

export function notificationFor(job, session, now) {
  if (!session || session.revision !== job.revision) return null;
  const kind = job.kind;
  if (kind.startsWith("reminder-")) {
    if (session.status !== "scheduled" || session.startAt <= now || now - job.dueAt > 2 * 60000) return null;
    return ["Online PT starts soon", `Your session starts in ${Math.ceil((session.startAt - now) / 60000)} minutes.`];
  }
  const eligible = {
    scheduled: session.status === "scheduled",
    rescheduled: session.status === "scheduled",
    cancelled: session.status === "cancelled",
    started: session.status === "live" && session.liveDeadline > now,
    "not-joined": session.status === "live" && session.liveDeadline > now,
  };
  return eligible[kind] ? messages[kind] : null;
}

export function creditOutcome({ status, memberAttended, trainerAttended }) {
  if (status === "completed") return "consumed";
  if (status === "cancelled") return "released";
  if (status === "missed") return trainerAttended && !memberAttended ? "consumed" : "released";
  return null;
}

export function validateAllowance(value) {
  if (!Number.isSafeInteger(value) || value < 1) throw new ApiError(400, "Enter a positive whole number of sessions");
  return value;
}
