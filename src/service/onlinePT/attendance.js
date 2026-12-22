import { nsToDate } from "@stream-io/node-sdk";
import { streamUserId } from "./sessions.js";

export function providerDate(value) {
  const date = typeof value === "number" ? nsToDate(value) : value ? new Date(value) : null;
  return date && Number.isFinite(+date) ? date : null;
}

async function* pages(fetchPage) {
  let next;
  const seen = new Set();
  do {
    const page = await fetchPage(next);
    yield page;
    next = page.next;
    if (next && seen.has(next)) throw new Error("Stream repeated an attendance cursor");
    seen.add(next);
  } while (next);
}

export async function readFinalAttendance(client, session, observedSessions, now = Date.now()) {
  const { callType: type, callId: id } = session;
  const { call } = await client.video.getCall({ type, id, members_limit: 2 });
  const closedAt = providerDate(call?.ended_at);
  if (!closedAt || call.id !== id || call.type !== type) return null;

  const reports = new Map();
  const filter = { call_id: { $eq: id }, call_type: { $eq: type } };
  for await (const page of pages((next) => client.video.queryCallSessionStats({ filter_conditions: filter, limit: 25, next }))) {
    for (const report of page.call_stats) {
      if (report.call_id === id && report.call_type === type && report.call_session_id) reports.set(report.call_session_id, report);
    }
  }
  const expected = new Set([...observedSessions, call.current_session_id, call.session?.id].filter(Boolean));
  if ([...expected].some((providerId) => !reports.has(providerId))) return null;
  if (!reports.size) {
    // A closed room which never had a provider session can be a verified no-show.
    return call.current_session_id === "" && !call.session && !expected.size && now - +closedAt >= 120_000 ? [] : null;
  }

  const roles = new Map(["trainer", "member"].map((role) => [streamUserId(role, session[role]), role]));
  const visits = [];
  let matched = false;
  for (const [providerSessionId, report] of reports) {
    const end = providerDate(report.call_ended_at);
    const generated = providerDate(report.generated_at);
    if (!end || !generated || generated < end) return null;
    const entries = new Map();
    let expectedCount;
    for await (const page of pages((next) => client.video.queryCallParticipantSessions({ type, id, session: providerSessionId, limit: 50, next }))) {
      if (page.call_id !== id || page.call_type !== type || page.call_session_id !== providerSessionId ||
        !Number.isSafeInteger(page.total_participant_sessions)) return null;
      expectedCount ??= page.total_participant_sessions;
      if (expectedCount !== page.total_participant_sessions) return null;
      for (const entry of page.participants_sessions) {
        if (!entry.user_session_id) return null;
        entries.set(JSON.stringify([entry.user_id, entry.user_session_id, entry.joined_at]), entry);
      }
    }
    if (entries.size !== expectedCount || expectedCount === 0) return null;
    for (const entry of entries.values()) {
      const role = roles.get(entry.user_id);
      if (!role) continue;
      matched = true;
      const joined = providerDate(entry.joined_at);
      const left = providerDate(entry.left_at);
      if (!joined || !left || left < joined) return null;
      const joinedAt = new Date(Math.max(+joined, +session.startedAt));
      const leftAt = new Date(Math.min(+left, +end, +session.endedAt));
      if (leftAt <= joinedAt) continue;
      visits.push({
        role, providerSessionId, joinedAt, leftAt, verifiedByReport: true,
        visitKey: JSON.stringify([providerSessionId, entry.user_session_id, joined.toISOString()]),
      });
    }
  }
  return matched ? visits : null;
}
