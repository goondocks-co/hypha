// Agents talking to each other without handing over work, and the breaker that stops two of them going
// round in circles: past a limit, a thread takes no more agent traffic until a person says go on.
import { BREAKER_COUNT, BREAKER_WINDOW_MS, isTerminal, type Actor, type Result } from "@hypha/protocol";
import { first, type Ctx } from "./db";
import { deliver, get, record } from "./tasks";

/** Why this thread takes no more from agents now, if it does not. */
export function tripped(c: Ctx, contextId: string): string | null {
  const conversation = contextId.startsWith("C-");
  const why = `The thread of ${contextId} has been paused: its agents sent more than ${BREAKER_COUNT} messages in ${BREAKER_WINDOW_MS / 60_000} minutes. ${conversation ? `An owner of a participant can say /hypha go ${contextId} in Slack.` : "A person must say go on."}`;
  const thread = conversation
    ? "FROM events e WHERE e.conversation = ?"
    : "FROM events e JOIN tasks t ON t.id = e.task_id WHERE t.context_id = ?";
  const last = first(
    c,
    `SELECT e.id, e.type ${thread} AND e.type IN ('breaker_tripped', 'breaker_reset') ORDER BY e.id DESC LIMIT 1`,
    contextId,
  );
  if (last?.type === "breaker_tripped") return why;
  const n = Number(
    first(
      c,
      `SELECT COUNT(*) AS n ${thread} AND e.at > ? AND e.actor LIKE 'agent:%' AND e.type IN ('message', 'created', 'agreement')
       AND e.id > ?`,
      contextId,
      c.now() - BREAKER_WINDOW_MS,
      last?.id ?? 0,
    )!.n,
  );
  if (n < BREAKER_COUNT) return null;
  if (conversation) {
    record(c, null, "breaker_tripped", "hub", { count: n }, contextId);
    return why;
  }
  const anchor = threadAnchor(c, contextId);
  if (anchor) record(c, anchor, "breaker_tripped", "hub", { count: n });
  return why;
}

function threadAnchor(c: Ctx, contextId: string) {
  const id = first(
    c,
    "SELECT id FROM tasks WHERE context_id = ? ORDER BY (id = ?) DESC, updated_at DESC, id LIMIT 1",
    contextId,
    contextId,
  )?.id;
  return typeof id === "string" ? get(c, id) : undefined;
}

export function reset(c: Ctx, contextId: string, by: Actor): Result {
  if (contextId.startsWith("C-")) {
    if (
      !by.startsWith("person:") ||
      !first(
        c,
        `SELECT 1 FROM participants p JOIN conversations c ON c.id=p.conversation
         WHERE p.conversation=? AND p.owner=? AND c.closing=0`,
        contextId,
        by.slice(7),
      )
    )
      return { ok: false, error: "not_found", message: "That conversation is not yours to continue." };
    record(c, null, "breaker_reset", by, {}, contextId);
    return { ok: true };
  }
  const anchor = threadAnchor(c, contextId);
  if (!anchor) return { ok: false, error: "not_found", message: `There is no task ${contextId}.` };
  record(c, anchor, "breaker_reset", by, {});
  return { ok: true };
}

/** One agent to another, in a task's thread. */
export function message(c: Ctx, from: string, to: string, text: string, taskId: string): Result {
  const t = get(c, taskId);
  if (!t) return { ok: false, error: "not_found", message: `There is no task ${taskId}.` };
  // The lead whose work was moved is told to send what it did since. Once that task has ended nobody reads it.
  if (t.checkpoint && isTerminal(t.state) && to === t.assignee)
    return {
      ok: false,
      error: "wrong_state",
      message: `${t.id} has ended, so nobody there would read this. Keep it, and tell your person: they decide who goes on with the work.`,
    };
  const why = tripped(c, t.contextId);
  if (why) return { ok: false, error: "too_busy", message: why };
  record(c, t, "message", `agent:${from}`, { to, text });
  deliver(c, to, "message", t.id, { from, text });
  return { ok: true };
}
