// Tasks, leases and the inbox: the part of Hypha everything else stands on.
//
// One owner per task. Only the holder of the lease changes a task's state or delivers its result, and every
// such write carries the epoch the holder was given, so a holder that went away and came back cannot write
// over the one that replaced it.
import {
  CLOUD_LEASE_MS,
  IDLE_CLOSE_MS,
  LEASE_MS,
  MAX_DEPTH,
  MAX_REOFFERS,
  STOP_GRACE_MS,
  TERMINAL_STATES,
  isTerminal,
  traceparent,
  type Actor,
  type ErrorCode,
  type InboxItem,
  type InboxKind,
  type Result,
  type Task,
  type TaskEvent,
  type TaskState,
  type TerminalState,
} from "@hypha/protocol";
import { first, rows, type Ctx, type Row } from "./db";
import { revokeForTask } from "./people";

const fail = (error: ErrorCode, message: string): { ok: false; error: ErrorCode; message: string } => ({
  ok: false,
  error,
  message,
});
export const OPEN_SQL = `state NOT IN (${TERMINAL_STATES.map((state) => `'${state}'`).join(", ")})`;

const toTask = (r: Row): Task => ({
  id: r.id as string,
  contextId: r.context_id as string,
  state: r.state as TaskState,
  ask: r.ask as string,
  createdBy: r.created_by as Actor,
  assignee: r.assignee as string | null,
  lease: r.holder ? { holder: r.holder as string, epoch: r.epoch as number, expires: r.lease_expires as number } : null,
  parentId: r.parent_id as string | null,
  depth: r.depth as number,
  project: r.project as string | null,
  channel: (r.channel as string | null) ?? null,
  pool: (r.pool as string | null) ?? null,
  gate: (r.gate as string | null) ?? null,
  question: r.question as string | null,
  result: r.result as string | null,
  stopBy: r.stop_by as number | null,
  reoffers: r.reoffers as number,
  traceparent: r.traceparent as string,
  createdAt: r.created_at as number,
  updatedAt: r.updated_at as number,
});

export const get = (c: Ctx, id: string): Task | undefined => {
  const r = first(c, "SELECT * FROM tasks WHERE id = ?", id);
  return r && toTask(r);
};

// ---------- the event log and the inbox ----------

export function record(
  c: Ctx,
  task: Pick<Task, "id" | "traceparent"> | null,
  type: string,
  actor: Actor,
  data: Record<string, unknown> = {},
): void {
  c.sql.exec(
    "INSERT INTO events (at, task_id, type, actor, data, traceparent) VALUES (?, ?, ?, ?, ?, ?)",
    c.now(),
    task?.id ?? null,
    type,
    actor,
    JSON.stringify(data),
    task?.traceparent ?? null,
  );
  if (task) c.notify?.(`task:${task.id}`);
}

export const events = (c: Ctx, taskId: string): TaskEvent[] =>
  rows(c, "SELECT * FROM events WHERE task_id = ? ORDER BY id", taskId).map((r) => ({
    id: r.id as number,
    at: r.at as number,
    taskId: r.task_id as string | null,
    type: r.type as string,
    actor: r.actor as Actor,
    data: JSON.parse(r.data as string),
    traceparent: r.traceparent as string | null,
  }));

export function deliver(
  c: Ctx,
  agent: string,
  kind: InboxKind,
  taskId: string | null,
  body: Record<string, unknown>,
): void {
  c.sql.exec(
    "INSERT INTO inbox (agent, kind, task_id, body, at) VALUES (?, ?, ?, ?, ?)",
    agent,
    kind,
    taskId,
    JSON.stringify(body),
    c.now(),
  );
  c.notify?.(`agent:${agent}`);
}

/** Whether anything in this thread was ever delivered to the agent: an offer, a message, a question. */
export const addressed = (c: Ctx, agent: string, contextId: string): boolean =>
  !!first(
    c,
    "SELECT 1 AS n FROM inbox JOIN tasks ON tasks.id = inbox.task_id WHERE inbox.agent = ? AND tasks.context_id = ? LIMIT 1",
    agent,
    contextId,
  );

/** What is waiting for an agent. Items come back on every read until their ids are passed in `ack`. */
export function inbox(c: Ctx, agent: string, ack: number[] = [], root?: string): InboxItem[] {
  const subtree =
    root === undefined
      ? ""
      : ` AND task_id IN (
    WITH RECURSIVE subtree(id) AS (SELECT ? UNION ALL SELECT tasks.id FROM tasks JOIN subtree ON tasks.parent_id = subtree.id)
    SELECT id FROM subtree)`;
  const scope = root === undefined ? [] : [root];
  for (const id of ack)
    c.sql.exec(`UPDATE inbox SET acked = 1 WHERE id = ? AND agent = ?${subtree}`, id, agent, ...scope);
  return rows(c, `SELECT * FROM inbox WHERE agent = ? AND acked = 0${subtree} ORDER BY id`, agent, ...scope).map(
    (r) => ({
      id: r.id as number,
      agent: r.agent as string,
      kind: r.kind as InboxKind,
      taskId: r.task_id as string | null,
      body: JSON.parse(r.body as string),
      at: r.at as number,
    }),
  );
}

// ---------- opening ----------

export interface NewTask {
  ask: string;
  createdBy: Actor;
  assignee?: string | null;
  parentId?: string | null;
  project?: string | null;
  /** Continue a trace that began outside Hypha. */
  traceparent?: string | null;
  /** The Slack channel a person opened it in. */
  channel?: string | null;
  /** Do not offer it to the assignee yet: something must be settled first. */
  hold?: boolean;
}

export function create(c: Ctx, a: NewTask): Result<{ task: Task }> {
  const ask = a.ask.trim();
  if (!ask) return fail("invalid", "A task needs an ask.");
  let parent: Task | undefined;
  if (a.parentId) {
    parent = get(c, a.parentId);
    if (!parent) return fail("not_found", `There is no task ${a.parentId}.`);
    if (isTerminal(parent.state))
      return fail("wrong_state", `${parent.id} is ${parent.state}; it cannot be given a child task.`);
    if (parent.depth + 1 > MAX_DEPTH)
      return fail("too_deep", `${parent.id} is already ${parent.depth} deep; a task goes no deeper than ${MAX_DEPTH}.`);
  }
  const n = Number(first(c, "SELECT v FROM meta WHERE k = 'next_task'")?.v ?? 1);
  c.sql.exec(
    "INSERT INTO meta (k, v) VALUES ('next_task', ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v",
    String(n + 1),
  );
  const id = `T-${n}`,
    now = c.now();
  c.sql.exec(
    `INSERT INTO tasks (id, context_id, state, ask, created_by, assignee, parent_id, depth, project, channel, traceparent, created_at, updated_at)
     VALUES (?, ?, 'submitted', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    parent?.contextId ?? id,
    ask,
    a.createdBy,
    a.assignee ?? null,
    parent?.id ?? null,
    parent ? parent.depth + 1 : 0,
    a.project ?? parent?.project ?? null,
    parent ? parent.channel : (a.channel ?? null),
    traceparent(parent?.traceparent ?? a.traceparent),
    now,
    now,
  );
  const task = get(c, id)!;
  record(c, task, "created", a.createdBy, { assignee: task.assignee, parentId: task.parentId });
  if (task.assignee && !a.hold) deliver(c, task.assignee, "offer", id, { ask, resume: false });
  return { ok: true, task };
}

// ---------- the lease ----------

/** How long a claim lasts without a word from its holder: see CLOUD_LEASE_MS for why a cloud agent's is long. */
const cloud = (c: Ctx, agent: string) => first(c, "SELECT kind FROM agents WHERE name = ?", agent)?.kind === "cloud";
const leaseMs = (c: Ctx, agent: string) => (cloud(c, agent) ? CLOUD_LEASE_MS : LEASE_MS);
/** A cloud agent's claim does not lapse while its task waits for a person: no run of it is going, and none should be. */
const WAITING_CLOUD =
  "(state IN ('input-required', 'auth-required') AND holder IN (SELECT name FROM agents WHERE kind = 'cloud'))";
/** A cloud agent keeps its lease while waiting for a person. A stop imposes its own deadline. */
export function leaseCurrent(c: Ctx, t: Task): boolean {
  const now = c.now();
  return (
    !!t.lease &&
    !isTerminal(t.state) &&
    (t.stopBy === null || t.stopBy > now) &&
    (t.lease.expires > now ||
      (t.stopBy === null && (t.state === "input-required" || t.state === "auth-required") && cloud(c, t.lease.holder)))
  );
}
/** A cloud agent keeps its claim by anything it says about the task. */
const heard = (c: Ctx, t: Task, agent: string) => {
  if (t.stopBy === null && cloud(c, agent))
    c.sql.exec("UPDATE tasks SET lease_expires = ? WHERE id = ?", c.now() + CLOUD_LEASE_MS, t.id);
};

export function claim(
  c: Ctx,
  taskId: string,
  agent: string,
): Result<{ epoch: number; expires: number; resume: boolean; task: Task }> {
  const t = get(c, taskId);
  if (!t) return fail("not_found", `There is no task ${taskId}.`);
  if (t.state !== "submitted")
    return fail("wrong_state", t.lease ? `${t.id} is held by ${t.lease.holder}.` : `${t.id} is ${t.state}.`);
  if (t.assignee && t.assignee !== agent) return fail("not_yours", `${t.id} is offered to ${t.assignee}.`);
  const epoch = (first(c, "SELECT epoch FROM tasks WHERE id = ?", taskId)!.epoch as number) + 1,
    expires = c.now() + leaseMs(c, agent);
  c.sql.exec(
    "UPDATE tasks SET state = 'working', holder = ?, assignee = ?, epoch = ?, lease_expires = ?, updated_at = ? WHERE id = ?",
    agent,
    agent,
    epoch,
    expires,
    c.now(),
    taskId,
  );
  const task = get(c, taskId)!;
  record(c, task, "claimed", `agent:${agent}`, { epoch, resume: t.reoffers > 0 });
  return { ok: true, epoch, expires, resume: t.reoffers > 0, task };
}

/** The task, if this agent holds it at this epoch. */
function held(c: Ctx, taskId: string, agent: string, epoch: number, stopping = false): Result<{ task: Task }> {
  const t = get(c, taskId);
  if (!t) return fail("not_found", `There is no task ${taskId}.`);
  if (isTerminal(t.state)) return fail("wrong_state", `${t.id} is ${t.state}.`);
  if (!t.lease) return fail("stale_epoch", `${t.id} is no longer held; it has been offered again.`);
  if (t.lease.epoch !== epoch) return fail("stale_epoch", `${t.id} has a newer holder.`);
  if (t.lease.holder !== agent) return fail("not_yours", `${t.id} is held by ${t.lease.holder}.`);
  if (!leaseCurrent(c, t) && !(stopping && t.stopBy !== null && c.now() < t.stopBy))
    return fail("stale_epoch", `${t.id}'s lease has expired.`);
  return { ok: true, task: t };
}

/**
 * Keep the lease. This is also how a stop arrives: once a task has been told to stop, its lease is not
 * renewed and the holder is told so here. It then has until `stopBy` to report with `complete`.
 */
export function renew(c: Ctx, taskId: string, agent: string, epoch: number): Result<{ expires: number }> {
  const h = held(c, taskId, agent, epoch, true);
  if (!h.ok) return h;
  if (h.task.stopBy !== null)
    return fail(
      "stopped",
      `${taskId} has been stopped. Stop work and report by ${new Date(h.task.stopBy).toISOString()}.`,
    );
  const expires = c.now() + leaseMs(c, agent);
  c.sql.exec("UPDATE tasks SET lease_expires = ? WHERE id = ?", expires, taskId);
  return { ok: true, expires };
}

// ---------- what a holder does ----------

export function post(c: Ctx, taskId: string, agent: string, epoch: number, kind: string, text: string): Result {
  const h = held(c, taskId, agent, epoch);
  if (!h.ok) return h;
  record(c, h.task, "post", `agent:${agent}`, { kind, text });
  heard(c, h.task, agent);
  return { ok: true };
}

export function ask(
  c: Ctx,
  taskId: string,
  agent: string,
  epoch: number,
  question: string,
  approval = false,
): Result<{ task: Task }> {
  const h = held(c, taskId, agent, epoch);
  if (!h.ok) return h;
  if (h.task.state !== "working") return fail("wrong_state", `${taskId} is already waiting for an answer.`);
  if (!question.trim()) return fail("invalid", "A question needs words.");
  const state: TaskState = approval ? "auth-required" : "input-required";
  c.sql.exec(
    "UPDATE tasks SET state = ?, question = ?, updated_at = ? WHERE id = ?",
    state,
    question.trim(),
    c.now(),
    taskId,
  );
  const task = get(c, taskId)!;
  record(c, task, "asked", `agent:${agent}`, { question: task.question, approval });
  return { ok: true, task };
}

/** `inThread`: the answer was typed in the task's Slack thread, so it need not be shown there again. */
export function answer(c: Ctx, taskId: string, by: Actor, text: string, inThread = false): Result<{ task: Task }> {
  const t = get(c, taskId);
  if (!t) return fail("not_found", `There is no task ${taskId}.`);
  if (t.state !== "input-required" && t.state !== "auth-required")
    return fail("wrong_state", `${t.id} is not waiting for an answer.`);
  // Whether work may run on someone's host is that person's to say, and is settled elsewhere (routing).
  if (t.gate)
    return fail("wrong_state", `${t.id} is waiting for the owner of ${t.gate} to say whether it may run there.`);
  c.sql.exec("UPDATE tasks SET state = 'working', question = NULL, updated_at = ? WHERE id = ?", c.now(), taskId);
  const task = get(c, taskId)!;
  record(c, task, "answered", by, { text, ...(inThread && { inThread }) });
  if (t.lease) {
    heard(c, t, t.lease.holder);
    deliver(c, t.lease.holder, "answer", taskId, { question: t.question, text, by });
  }
  return { ok: true, task };
}

export function close(c: Ctx, t: Task, state: TerminalState, result: string, actor: Actor): Task {
  const changed = c.sql.exec(
    `UPDATE tasks SET state = ?, result = ?, holder = NULL, lease_expires = NULL, stop_by = NULL, question = NULL, gate = NULL, updated_at = ? WHERE id = ? AND ${OPEN_SQL}`,
    state,
    result,
    c.now(),
    t.id,
  ).rowsWritten;
  const task = get(c, t.id)!;
  if (!changed) return task;
  record(c, task, state, actor, { result });
  revokeForTask(c, t.id);
  // Whoever opened it hears how it ended, if that was an agent. A person sees it in Slack.
  if (t.createdBy.startsWith("agent:")) deliver(c, t.createdBy.slice(6), "result", t.id, { state, result });
  // A task that ends takes its unfinished children with it.
  for (const r of rows(c, `SELECT id FROM tasks WHERE parent_id = ? AND ${OPEN_SQL}`, t.id))
    stop(c, r.id as string, "hub", `${t.id} ended (${state}).`);
  return task;
}

export function complete(
  c: Ctx,
  taskId: string,
  agent: string,
  epoch: number,
  state: "completed" | "failed" | "canceled",
  result: string,
): Result<{ task: Task }> {
  const h = held(c, taskId, agent, epoch, true);
  if (!h.ok) return h;
  return { ok: true, task: close(c, h.task, state, result, `agent:${agent}`) };
}

/** Say no to an offer. */
export function decline(c: Ctx, taskId: string, agent: string, reason: string): Result<{ task: Task }> {
  const t = get(c, taskId);
  if (!t) return fail("not_found", `There is no task ${taskId}.`);
  if (t.state !== "submitted") return fail("wrong_state", `${t.id} is ${t.state}.`);
  if (t.assignee !== agent) return fail("not_yours", `${t.id} is not offered to ${agent}.`);
  return { ok: true, task: close(c, t, "rejected", reason, `agent:${agent}`) };
}

// ---------- stopping ----------

/** Stop a task. Nobody holding it: it is canceled now. Somebody holding it: they are told, and have a minute. */
export function stop(c: Ctx, taskId: string, by: Actor, why: string): Result<{ task: Task }> {
  const t = get(c, taskId);
  if (!t) return fail("not_found", `There is no task ${taskId}.`);
  if (isTerminal(t.state)) return fail("wrong_state", `${t.id} is already ${t.state}.`);
  if (!t.lease) return { ok: true, task: close(c, t, "canceled", why, by) };
  if (t.stopBy === null) {
    const stopBy = c.now() + STOP_GRACE_MS;
    c.sql.exec("UPDATE tasks SET stop_by = ? WHERE id = ?", stopBy, taskId);
    record(c, t, "stop_requested", by, { why, stopBy });
    // A courtesy: the refusal to renew the lease is what a holder can rely on.
    deliver(c, t.lease.holder, "stop", taskId, { why, stopBy });
  }
  return { ok: true, task: get(c, taskId)! };
}

// ---------- time ----------

/**
 * Everything that happens because time passed. Run from the object's alarm.
 * `reoffer` says who an interrupted task is offered to now; left out, it is whoever had it.
 * `idleMs` is how long a task may wait for someone to take it, answer it or approve it before it is closed.
 */
export function tick(
  c: Ctx,
  reoffer: (c: Ctx, t: Task) => string | null = (_c, t) => t.assignee,
  idleMs = IDLE_CLOSE_MS,
): void {
  const now = c.now();
  for (const r of rows(c, `SELECT * FROM tasks WHERE ${OPEN_SQL} AND stop_by IS NOT NULL AND stop_by <= ?`, now))
    close(c, toTask(r), "canceled", "Stopped. The holder did not report in time.", "hub");
  for (const r of rows(
    c,
    `SELECT id FROM tasks WHERE ${OPEN_SQL} AND holder IS NOT NULL AND stop_by IS NULL AND lease_expires <= ? AND NOT ${WAITING_CLOUD}`,
    now,
  )) {
    const t = get(c, r.id as string)!;
    if (!t.lease || t.stopBy !== null) continue;
    if (t.reoffers >= MAX_REOFFERS) {
      close(c, t, "failed", `Interrupted ${t.reoffers + 1} times; not offered again.`, "hub");
      continue;
    }
    revokeForTask(c, t.id);
    c.sql.exec(
      "UPDATE tasks SET state = 'submitted', holder = NULL, lease_expires = NULL, question = NULL, reoffers = reoffers + 1, updated_at = ? WHERE id = ?",
      now,
      t.id,
    );
    record(c, t, "lease_expired", "hub", { holder: t.lease!.holder, epoch: t.lease!.epoch });
    const to = reoffer(c, get(c, t.id)!);
    if (to && !isTerminal(get(c, t.id)!.state)) deliver(c, to, "offer", t.id, { ask: t.ask, resume: true });
  }
  for (const r of rows(
    c,
    `SELECT * FROM tasks WHERE state IN ('submitted', 'input-required', 'auth-required') AND updated_at <= ?`,
    now - idleMs,
  )) {
    const t = toTask(r),
      hours = Math.round(idleMs / 3_600_000),
      span = hours === 1 ? "an hour" : `${hours} hours`;
    close(
      c,
      t,
      "canceled",
      t.state === "submitted" ? `Nobody took it in ${span}.` : `Nobody answered in ${span}.`,
      "hub",
    );
  }
}

/** When `tick` next has something to do. */
export function nextDue(c: Ctx, idleMs = IDLE_CLOSE_MS): number | null {
  const r = first(
    c,
    `
    SELECT MIN(due) AS due FROM (
      SELECT MIN(stop_by) AS due FROM tasks WHERE stop_by IS NOT NULL
      UNION ALL SELECT MIN(lease_expires) FROM tasks WHERE holder IS NOT NULL AND stop_by IS NULL AND NOT ${WAITING_CLOUD}
      UNION ALL SELECT MIN(updated_at) + ${idleMs} FROM tasks WHERE state IN ('submitted', 'input-required', 'auth-required')
    )`,
  );
  return r?.due == null ? null : Number(r.due);
}
