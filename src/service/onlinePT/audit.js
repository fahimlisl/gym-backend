import { OnlinePTAudit } from "../../models/onlinePT.models.js";
import { ApiError } from "../../utils/ApiError.js";
import { sessionId, date } from "./policy.js";

export function canManageOnlinePT(admin, write = false) {
  return Boolean(admin?.isSuperAdmin || (admin?.online_pt?.allow && (!write || !admin.online_pt.isReadOnly)));
}

export function requireOnlinePTAdmin(write = false) {
  return (req, _res, next) => {
    if (!canManageOnlinePT(req.user, write)) throw new ApiError(403, "Online PT management permission required");
    next();
  };
}

export function writeAudit(admin, action, target, details, tx) {
  return OnlinePTAudit.create([{ admin, action, target, ...details }], { session: tx });
}

export async function listAudit(query) {
  const filter = {};
  if (query.cursor) {
    if (typeof query.cursor !== "string") throw new ApiError(400, "Invalid cursor");
    const [time, id] = query.cursor.split("_");
    const createdAt = date(time);
    filter.$or = [{ createdAt: { $lt: createdAt } }, { createdAt, _id: { $lt: sessionId(id) } }];
  }
  if (query.target) filter.target = sessionId(query.target);
  const rows = await OnlinePTAudit.find(filter).populate("admin", "username").sort({ createdAt: -1, _id: -1 }).limit(41).lean();
  const events = rows.slice(0, 40);
  const last = events.at(-1);
  return { events, next: rows.length > 40 ? `${last.createdAt.toISOString()}_${last._id}` : null };
}
