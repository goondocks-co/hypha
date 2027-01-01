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
  branchOf,
  isTerminal,
  traceparent,
  type Actor,
  type ErrorCode,
  type InboxItem,
  type InboxKind,
  type Result,
  type Task,
  type TaskEvent,
  type TaskSession,
  type TaskState,
  type TerminalState,
  type ThreadTask,
} from "@hypha/protocol";
import { first, rows, type Ctx, type Row } from "./db";
import { nameOf } from "./names";
import { revokeForTask } from "./token-revocation";

const fail = (error: ErrorCode, message: string): { ok: false; error: ErrorCode; message: string } => ({
  ok: false,
  error,
  message,
});
export const OPEN_SQL = `state NOT IN (${TERMINAL_STATES.map((state) => `'${state}'`).join(", ")})`;

const toTask = (r: Row): Task => ({
  ...(r.checkpoint && { checkpoint: JSON.parse(String(r.checkpoint)) }),
  ...(r.handoff && { handoff: r.handoff as "open" | "over" }),
  ...(r.follows && { follows: JSON.parse(String(r.follows)) }),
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
  from: JSON.parse(r.starts_from as string) as string[],
  after: JSON.parse(r.waits_for as string) as string[],
  waiting: !!r.waiting,
  session: r.session ? (JSON.parse(r.session as string) as TaskSession) : null,
  traceparent: r.traceparent as string,
  createdAt: r.created_at as number,
  updatedAt: r.updated_at as number,
});

export const get = (c: Ctx, id: string): Task | undefined => {
  const r = first(c, "SELECT * FROM tasks WHERE id = ?", id);
  return r && toTask(r);
};

/** Task ids as a sentence names them: `T-3`, `T-3 and T-4`, `T-3, T-4 and T-5`. */
export const listed = (ids: string[]): string =>
  ids.length < 2 ? ids.join("") : `${ids.slice(0, -1).join(", ")} and ${ids.at(-1)}`;

// ---------- the tasks of one thread ----------

const start = (s: string, most: number) => (s.length > most ? `${s.slice(0, most)}…` : s);

/** Every task of a thread, oldest first: the first task and all that was opened under it. */
export const thread = (c: Ctx, contextId: string): Task[] =>
  rows(c, "SELECT * FROM tasks WHERE context_id = ? ORDER BY created_at, rowid", contextId).map(toTask);

/** The work of a thread as it stands: its first task, or the latest one that a person asked to change it. */
export function current(c: Ctx, contextId: string): Task | undefined {
  const r = first(
    c,
    "SELECT * FROM tasks WHERE context_id = ? AND (id = context_id OR follows IS NOT NULL) ORDER BY rowid DESC LIMIT 1",
    contextId,
  );
  return r && toTask(r);
}

/** A task as `get_task` lists it among the tasks of its thread: who is doing what and in what order, with long text cut short. */
export const brief = (t: Task): ThreadTask => ({
  id: t.id,
  state: t.state,
  ask: start(t.ask, 200),
  assignee: t.assignee,
  holder: t.lease?.holder ?? null,
  parentId: t.parentId,
  from: t.from ?? [],
  after: t.after ?? [],
  waiting: !!t.waiting,
  ...(t.follows && { follows: t.follows }),
  result: t.result === null ? null : start(t.result, 300),
});

// ---------- the event log and the inbox ----------

export function record(
  c: Ctx,
  task: Pick<Task, "id" | "traceparent" | "checkpoint"> | null,
  type: string,
  actor: Actor,
  data: Record<string, unknown> = {},
  conversation: string | null = null,
): void {
  c.sql.exec(
    "INSERT INTO events (at, task_id, type, actor, data, traceparent, conversation) VALUES (?, ?, ?, ?, ?, ?, ?)",
    c.now(),
    task?.id ?? null,
    type,
    actor,
    JSON.stringify(data),
    task?.traceparent ?? null,
    conversation,
  );
  if (task) c.notify?.(`task:${task.id}`);
  // Progress and messages do not change the card. A claim can clear an outstanding question.
  if (
    task?.checkpoint &&
    ["claimed", "returned", "lease_expired", "asked", "answered", ...TERMINAL_STATES].includes(type)
  )
    refreshFor(c, [task.id], type === "asked");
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
  to?: { conversation: string; address: string },
): void {
  // A successor's conversation mail goes to the run just like a message in its task.
  if (to?.address.startsWith("T-")) {
    const t = get(c, to.address);
    if (!t?.assignee || isTerminal(t.state)) return;
    agent = t.assignee;
    taskId = t.id;
    to = { ...to, address: agent };
  }
  c.sql.exec(
    "INSERT INTO inbox (agent, kind, task_id, body, at, conversation) VALUES (?, ?, ?, ?, ?, ?)",
    to?.address ?? agent,
    kind,
    taskId,
    JSON.stringify(body),
    c.now(),
    to?.conversation ?? null,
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

/** Whether one agent has written to another in this thread. */
export const wrote = (c: Ctx, from: string, to: string, contextId: string): boolean =>
  !!first(
    c,
    `SELECT 1 FROM events e JOIN tasks t ON t.id = e.task_id WHERE t.context_id = ? AND e.type = 'message'
    AND e.actor = ? AND lower(json_extract(e.data, '$.to')) = ? LIMIT 1`,
    contextId,
    `agent:${from}`,
    to,
  );

/** What is waiting for an agent. Items come back on every read until their ids are passed in `ack`. */
export function inbox(c: Ctx, agent: string, ack: number[] = [], root?: string): InboxItem[] {
  const subtree =
    root === undefined
      ? ""
      : ` AND task_id IN (
    WITH RECURSIVE subtree(id) AS (SELECT ? UNION ALL SELECT tasks.id FROM tasks JOIN subtree ON tasks.parent_id = subtree.id)
    SELECT id FROM subtree)`;
  // A conversation follows the session under its current name. Task mail stays under the name itself.
  const mine = root === undefined ? "agent IN (?, (SELECT address FROM directory WHERE name = ?))" : "agent = ?";
  const scope = root === undefined ? [agent, agent] : [agent, root];
  for (const id of ack) c.sql.exec(`UPDATE inbox SET acked = 1 WHERE id = ? AND ${mine}${subtree}`, id, ...scope);
  // Whoever is to work in some projects only can tell from an offer's project whether it is for them.
  const items = rows(
    c,
    `SELECT *, (SELECT project FROM tasks WHERE id = inbox.task_id AND inbox.kind = 'offer') AS project FROM inbox
    WHERE ${mine} AND acked = 0${subtree} ORDER BY id`,
    ...scope,
  ).map((r) => ({
    id: r.id as number,
    agent,
    kind: r.kind as InboxKind,
    taskId: r.task_id as string | null,
    body: { ...JSON.parse(r.body as string), ...(r.project && { project: r.project }) },
    at: r.at as number,
  }));
  // The person may have resumed under a different name since the invitation was sent.
  for (const { body, taskId } of items) {
    if (!body.agreement || !body.answer) continue;
    // An unread proposal can change hands. Give instructions for whoever reads it.
    if (taskId) {
      body.answer = false;
      body.text += `\nAnswer ${body.agreement} version ${body.version} with agreement as your task lead.`;
      continue;
    }
    const call = JSON.stringify({ agent, id: body.agreement, version: body.version, say: "accept" });
    body.text += `\nAnswer with agreement(${call}) or change "accept" to "decline".`;
  }
  return items;
}

// ---------- opening ----------

export interface NewTask {
  checkpoint?: Task["checkpoint"];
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
  /** The tasks whose branches it starts from. It waits for them too, as for those in `after`. */
  from?: string[];
  /** The tasks that must be completed before it is offered to anyone. */
  after?: string[];
  /** The finished task it changes: it goes in that one's thread. */
  follows?: Task;
}

/**
 * May a new task start from, or wait for, these tasks? Each must be there, must not be a task the new one is
 * opened under, and must not have ended in any way but completed; one it starts from must be of its project.
 * Answers with those not completed yet: what the new task waits for.
 */
function mayFollow(
  c: Ctx,
  after: string[],
  from: string[],
  parent: Task | undefined,
  project: string | null,
): Result<{ waits: string[] }> {
  const above: string[] = [];
  for (let p = parent; p; p = p.parentId ? get(c, p.parentId) : undefined) above.push(p.id);
  const waits: string[] = [];
  for (const id of after) {
    const t = get(c, id);
    if (!t) return fail("not_found", `There is no task ${id}.`);
    if (above.includes(id))
      return fail(
        "invalid",
        `${id} is ${id === parent!.id ? "the task" : "above the task"} this one is opened under: it cannot be completed while a task under it waits for it. Name only tasks opened beside this one, or leave ${id} out.`,
      );
    if (from.includes(id) && (t.project ?? "").toLowerCase() !== (project ?? "").toLowerCase())
      return fail(
        "invalid",
        `${id} is work on ${t.project ?? "no project"} and this task is for ${project ?? "no project"}: a task starts from branches of its own project. Give this task the same project, or name ${id} in \`after\` to wait for it without its branch.`,
      );
    if (isTerminal(t.state) && t.state !== "completed")
      return fail(
        "wrong_state",
        `${id} ended as ${t.state}: nothing can start from it or wait for it. Leave it out, or have that work done again and name the new task.`,
      );
    if (t.state !== "completed") waits.push(id);
  }
  return { ok: true, waits };
}

/** The tasks this one is still held back for: those it names that are not completed yet. */
export const waitsFor = (c: Ctx, t: Task): string[] =>
  // One that is no longer kept had ended long ago, and completed: any other end would have ended this task too.
  t.waiting ? (t.after ?? []).filter((id) => (get(c, id)?.state ?? "completed") !== "completed") : [];

/**
 * Put the offer of a task in an agent's inbox. Every offer is made here, so that one rule holds on every
 * path: a task still waiting for other tasks is offered to nobody. It is offered when it is released.
 */
export function offer(c: Ctx, t: Task, to: string, resume = t.reoffers > 0): void {
  if (t.waiting) return;
  deliver(c, to, "offer", t.id, {
    ask: t.ask,
    resume,
    ...(t.from?.length ? { from: t.from } : {}),
    ...(t.follows && { changes: t.follows[0] }),
  });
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
  const project = a.project ?? parent?.project ?? null,
    from = [...new Set(a.from ?? [])],
    after = [...new Set([...from, ...(a.after ?? [])])];
  const follows = mayFollow(c, after, from, parent, project);
  if (!follows.ok) return follows;
  const n = Number(first(c, "SELECT v FROM meta WHERE k = 'next_task'")?.v ?? 1);
  c.sql.exec(
    "INSERT INTO meta (k, v) VALUES ('next_task', ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v",
    String(n + 1),
  );
  const id = `T-${n}`,
    now = c.now();
  c.sql.exec(
    `INSERT INTO tasks (id, context_id, state, ask, created_by, assignee, parent_id, depth, project, channel, traceparent, created_at, updated_at, starts_from, waits_for, waiting, follows)
     VALUES (?, ?, 'submitted', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    parent?.contextId ?? a.follows?.contextId ?? id,
    ask,
    a.createdBy,
    a.assignee ?? null,
    parent?.id ?? null,
    parent ? parent.depth + 1 : 0,
    project,
    parent ? parent.channel : (a.channel ?? null),
    traceparent(parent?.traceparent ?? a.follows?.traceparent ?? a.traceparent),
    now,
    now,
    JSON.stringify(from),
    JSON.stringify(after),
    follows.waits.length ? 1 : 0,
    a.follows ? JSON.stringify([a.follows.id, ...(a.follows.follows ?? [])]) : null,
  );
  if (a.checkpoint) c.sql.exec("UPDATE tasks SET checkpoint=? WHERE id=?", JSON.stringify(a.checkpoint), id);
  // A part opened after its handoff was closed is not waited for by anyone.
  const handoff = a.checkpoint ? "open" : parent?.handoff;
  if (handoff) c.sql.exec("UPDATE tasks SET handoff=? WHERE id=?", handoff, id);
  const task = get(c, id)!;
  // Whose wish it is, kept as it was now: an agent's name can go to someone else while its work still waits.
  const by = a.createdBy.slice(a.createdBy.indexOf(":") + 1),
    person = a.createdBy.startsWith("person:") ? by : first(c, "SELECT owner FROM agents WHERE name = ?", by)?.owner;
  record(c, task, "created", a.createdBy, {
    ...(person ? { person } : {}),
    assignee: task.assignee,
    parentId: task.parentId,
    ...(task.follows && { changes: task.follows[0] }),
    ...(follows.waits.length ? { waits: follows.waits } : {}),
  });
  if (task.assignee && !a.hold) offer(c, task, task.assignee, false);
  return { ok: true, task };
}

// ---------- the lease ----------

/**
 * Who holds a task without a heartbeat. A host renews its lease every 30 seconds for as long as it runs. A
 * person's session (or one that session launched) and a cloud agent keep no such clock: they work in turns
 * and runs that start and end, with nothing going in between. So their claim lasts CLOUD_LEASE_MS from the
 * last thing they said about the task.
 *
 * Nobody's claim lapses while the task waits for someone else: for a person, or for a task opened under it.
 * Nobody is working then, the person may answer in a minute or in a week, a part may take days, and the
 * machine that waits may be off until then. A host's claim also stands once what it waited for has come,
 * until the host has read it: the person's answer in its inbox, or how a task opened under its own ended. A
 * host that was away takes the task up again with that when it is back, and it is not handed to anyone else
 * meanwhile. (A holder without a heartbeat has CLOUD_LEASE_MS from then, as from anything else it hears.)
 * Stopping the task ends any of these.
 */
const NO_HEARTBEAT = "('session', 'worker', 'cloud')";
const noHeartbeat = (c: Ctx, agent: string) =>
  !!first(c, `SELECT 1 AS n FROM agents WHERE name = ? AND kind IN ${NO_HEARTBEAT}`, agent);
/** How long a claim lasts without a word from its holder. */
const leaseMs = (c: Ctx, agent: string) => (noHeartbeat(c, agent) ? CLOUD_LEASE_MS : LEASE_MS);
/**
 * The same rule as SQL over `tasks`, for what time does (`tick`, `nextDue`): a claim on a task that waits for
 * a person, or while a task opened under it is still open; and a host's while the person's answer, or the end
 * of a task opened under its own, is unread in an inbox. `leaseCurrent` says the same of one task, and the
 * three must agree.
 */
const HELD_WAITING = `(state IN ('input-required', 'auth-required')
  OR EXISTS (SELECT 1 FROM tasks under WHERE under.parent_id = tasks.id AND under.${OPEN_SQL})
  OR (holder NOT IN (SELECT name FROM agents WHERE kind IN ${NO_HEARTBEAT}) AND (
    EXISTS (SELECT 1 FROM inbox WHERE inbox.task_id = tasks.id AND inbox.agent = tasks.holder AND inbox.kind = 'answer' AND inbox.acked = 0)
    OR EXISTS (SELECT 1 FROM inbox JOIN tasks under ON under.id = inbox.task_id WHERE under.parent_id = tasks.id AND inbox.kind = 'result' AND inbox.acked = 0))))`;
const waitsOnOthers = (c: Ctx, t: Task) =>
  t.state === "input-required" ||
  t.state === "auth-required" ||
  !!first(c, `SELECT 1 AS n FROM tasks WHERE parent_id = ? AND ${OPEN_SQL} LIMIT 1`, t.id) ||
  (!noHeartbeat(c, t.lease!.holder) &&
    (!!first(
      c,
      "SELECT 1 AS n FROM inbox WHERE task_id = ? AND agent = ? AND kind = 'answer' AND acked = 0 LIMIT 1",
      t.id,
      t.lease!.holder,
    ) ||
      // How a task ended goes to whoever opened it: for a host's task that is its lead, whose inbox the host reads.
      !!first(
        c,
        "SELECT 1 AS n FROM inbox JOIN tasks under ON under.id = inbox.task_id WHERE under.parent_id = ? AND inbox.kind = 'result' AND inbox.acked = 0 LIMIT 1",
        t.id,
      )));
/** Whether the holder's claim still stands. A stop imposes its own deadline, whoever holds the task. */
export function leaseCurrent(c: Ctx, t: Task): boolean {
  const now = c.now();
  return (
    !!t.lease &&
    !isTerminal(t.state) &&
    (t.stopBy === null || t.stopBy > now) &&
    (t.lease.expires > now || (t.stopBy === null && waitsOnOthers(c, t)))
  );
}
/**
 * A holder without a heartbeat keeps its claim by anything it says about the task, and its time starts again
 * when what it waited for arrives: a person's answer, or the end of a task opened under its own.
 */
const heard = (c: Ctx, t: Task, agent: string) => {
  if (t.stopBy === null && noHeartbeat(c, agent))
    c.sql.exec("UPDATE tasks SET lease_expires = ? WHERE id = ?", c.now() + CLOUD_LEASE_MS, t.id);
};

/** The address of whoever claimed it last. Null: nobody has, or a hub before 0.23.0 did not write it down. */
export const claimedBy = (c: Ctx, taskId: string) =>
  (first(c, "SELECT claimed_by FROM tasks WHERE id = ?", taskId)?.claimed_by as string | null | undefined) ?? null;

/** What kind of agent claimed it last. */
export const claimedKind = (c: Ctx, taskId: string) =>
  first(
    c,
    "SELECT json_extract(data, '$.kind') AS kind FROM events WHERE task_id = ? AND type = 'claimed' ORDER BY id DESC LIMIT 1",
    taskId,
  )?.kind as string | null | undefined;

/** Who claimed it last, and since which epoch nobody else has: its claims are written down with it, and go with it. */
export function last(c: Ctx, taskId: string): NonNullable<Task["last"]> | null {
  const claims = rows(
      c,
      "SELECT actor, json_extract(data, '$.epoch') AS epoch FROM events WHERE task_id = ? AND type = 'claimed' ORDER BY id DESC",
      taskId,
    ),
    actor = claims[0]?.actor as string | undefined;
  if (!actor) return null;
  const other = claims.find((x) => x.actor !== actor);
  return { holder: actor.slice("agent:".length), since: other ? (other.epoch as number) + 1 : 1 };
}

/**
 * Take a task that is offered. `again`: or take up at once a task the caller still holds by that epoch, when
 * what was working on it was cut off (a host that was killed and has started again). The lease need not run
 * out first: it is given a new epoch now, so whatever still speaks by the old one is refused. That counts as
 * an interruption, as the lapse it stands in for would have: a task that ends its host each time it is taken
 * up is not taken up forever. Without `again`, a claim on a task the caller holds is refused as it always was.
 */
/**
 * With the name no other hub has for it (Task.uid), for who gives the task and who takes it. Each has an id of its own:
 * who knows the name of one task cannot tell that of another.
 */
export function named(c: Ctx, t: Task): Task {
  c.sql.exec("UPDATE tasks SET uid = ? WHERE id = ? AND uid IS NULL", `${crypto.randomUUID()}/${t.id}`, t.id);
  return { ...t, uid: String(first(c, "SELECT uid FROM tasks WHERE id = ?", t.id)!.uid) };
}

export function claim(
  c: Ctx,
  taskId: string,
  agent: string,
  again?: number,
  /** Written down with the claim, beside whose the agent is and its pool: who the work is for (routing.asker). */
  more: { person?: string | null } = {},
): Result<{ epoch: number; expires: number; resume: boolean; task: Task }> {
  const t = get(c, taskId);
  if (!t) return fail("not_found", `There is no task ${taskId}.`);
  const back =
    again !== undefined &&
    t.lease?.holder === agent &&
    t.lease.epoch === again &&
    !isTerminal(t.state) &&
    t.stopBy === null;
  if (back) {
    if (t.reoffers >= MAX_REOFFERS) {
      close(c, t, "failed", `Interrupted ${t.reoffers + 1} times; not taken up again.`, "hub");
      return fail("wrong_state", `${t.id} was interrupted ${t.reoffers + 1} times, and has failed for that.`);
    }
  } else {
    if (t.state !== "submitted")
      return fail("wrong_state", t.lease ? `${t.id} is held by ${t.lease.holder}.` : `${t.id} is ${t.state}.`);
    if (t.assignee && t.assignee !== agent) return fail("not_yours", `${t.id} is offered to ${t.assignee}.`);
    if (t.waiting) {
      const open = waitsFor(c, t);
      return fail(
        "wrong_state",
        `${t.id} waits for ${listed(open.length ? open : (t.after ?? []))} to be completed. It is offered then, and nobody can take it before.`,
      );
    }
  }
  const epoch = (first(c, "SELECT epoch FROM tasks WHERE id = ?", taskId)!.epoch as number) + 1,
    expires = c.now() + leaseMs(c, agent),
    resume = back || t.reoffers > 0;
  // What was given to the run before (its lead's own access to the task) goes with that run's epoch.
  revokeForTask(c, taskId);
  c.sql.exec(
    `UPDATE tasks SET state = 'working', question = NULL, holder = ?, assignee = ?, epoch = ?, lease_expires = ?,
       reoffers = reoffers + ?, updated_at = ?, claimed_by = (SELECT address FROM directory WHERE name = ?) WHERE id = ?`,
    agent,
    agent,
    epoch,
    expires,
    back ? 1 : 0,
    c.now(),
    agent,
    taskId,
  );
  const task = get(c, taskId)!;
  // Whose the agent was and which pool it was in when it took this run, and who the work was for: a name
  // can pass to someone else and a host can change pools, and what the run used is still that person's to
  // say, that pool's to pay and that asker's share.
  const by = first(c, "SELECT owner, kind FROM agents WHERE name = ?", agent),
    owner = (by?.owner as string | undefined) ?? null,
    kind = (by?.kind as string | undefined) ?? null,
    pool = (first(c, "SELECT pool FROM pool_hosts WHERE host = ?", agent)?.pool as string | undefined) ?? null;
  record(c, task, "claimed", `agent:${agent}`, {
    epoch,
    resume,
    ...(back && { again: true }),
    owner,
    kind,
    pool,
    ...more,
  });
  return { ok: true, epoch, expires, resume, task };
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
 * The last holder of a task comes back for its claim, by the epoch it had, after its lease ran out: a laptop
 * that slept with its work intact, a machine that could not reach the hub for a while. It has the claim again
 * while nobody else has been given the task: while it is still this agent's by that epoch and time has not
 * dealt with it yet, or it was offered again to this same agent and nobody has claimed it since. It goes on
 * by the same epoch, since nobody was given another, and the interruption that turned out not to be one is
 * not counted. Work the hub offered to another host meanwhile is that host's: the one that comes back is
 * refused, as it is when the task was claimed, stopped or ended.
 */
function comeBack(c: Ctx, taskId: string, agent: string, epoch: number): void {
  const t = get(c, taskId);
  if (!t || isTerminal(t.state) || t.stopBy !== null) return;
  if (epoch < 1 || first(c, "SELECT epoch FROM tasks WHERE id = ?", taskId)!.epoch !== epoch) return;
  const expires = c.now() + leaseMs(c, agent);
  if (t.lease) {
    if (t.lease.holder === agent && !leaseCurrent(c, t))
      c.sql.exec("UPDATE tasks SET lease_expires = ? WHERE id = ?", expires, taskId);
    return;
  }
  if (t.state !== "submitted" || t.assignee !== agent || t.waiting || t.reoffers < 1) return;
  c.sql.exec(
    "UPDATE tasks SET state = 'working', holder = ?, lease_expires = ?, reoffers = reoffers - 1, updated_at = ? WHERE id = ?",
    agent,
    expires,
    c.now(),
    taskId,
  );
  record(c, t, "returned", `agent:${agent}`, { epoch });
}

/**
 * Keep the lease. This is also how a stop arrives: once a task has been told to stop, its lease is not
 * renewed and the holder is told so here. It then has until `stopBy` to report with `complete`.
 */
export function renew(c: Ctx, taskId: string, agent: string, epoch: number): Result<{ expires: number }> {
  comeBack(c, taskId, agent, epoch);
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

/**
 * The harness session the holder's lead works in: kept with the task, and said again when it changes. Whoever
 * reads the task can then see what to continue, and on which machine.
 */
export function session(c: Ctx, taskId: string, agent: string, epoch: number, text: string): Result {
  const h = held(c, taskId, agent, epoch);
  if (!h.ok) return h;
  let said: Partial<TaskSession> | null = null;
  try {
    said = JSON.parse(text) as Partial<TaskSession> | null;
  } catch {
    // Said below.
  }
  const short = (v: unknown): v is string => typeof v === "string" && !!v && v.length <= 400;
  if (!said || !short(said.harness) || !short(said.id) || (said.account !== undefined && !short(said.account)))
    return fail(
      "invalid",
      'A session post is JSON: {"harness": "claude", "id": "<the harness\'s session id>"}, and "account" when it is on one.',
    );
  const kept: TaskSession = {
    harness: said.harness,
    id: said.id,
    host: agent,
    ...(said.account && { account: said.account }),
  };
  if (JSON.stringify(h.task.session) !== JSON.stringify(kept)) {
    c.sql.exec("UPDATE tasks SET session = ? WHERE id = ?", JSON.stringify(kept), taskId);
    record(c, h.task, "session", `agent:${agent}`, { ...kept });
  }
  heard(c, h.task, agent);
  return { ok: true };
}

export function refreshHandoff(c: Ctx, card: string) {
  record(c, null, "handoff", "hub", {}, card);
}

// A task can change the card even before it takes the places, as when it declines.
// A session's new agreements and conversations matter only while it still holds them.
export function refreshFor(c: Ctx, addresses: string[], question = false) {
  for (const row of rows(
    c,
    `WITH changed AS (SELECT value FROM json_each(?))
    SELECT DISTINCT card FROM handoffs WHERE closed IS NULL AND
    (task IN changed OR (moved IS NULL AND address IN changed))`,
    JSON.stringify(addresses),
  )) {
    // Questions come first, even if the owner left a long card on a later page.
    if (question) c.sql.exec("DELETE FROM meta WHERE k=?", "handoff_page:" + row.card);
    refreshHandoff(c, String(row.card));
  }
}

export function ask(
  c: Ctx,
  taskId: string,
  agent: string,
  epoch: number,
  question: string,
  approval = false,
  choices?: string[],
): Result<{ task: Task }> {
  const h = held(c, taskId, agent, epoch);
  if (!h.ok) return h;
  if (h.task.state !== "working") return fail("wrong_state", `${taskId} is already waiting for an answer.`);
  if (!question.trim()) return fail("invalid", "A question needs words.");
  if (approval && choices) return fail("invalid", "Give choices or approval, not both: approval is a yes or a no.");
  const state: TaskState = approval ? "auth-required" : "input-required";
  c.sql.exec(
    "UPDATE tasks SET state = ?, question = ?, updated_at = ? WHERE id = ?",
    state,
    question.trim(),
    c.now(),
    taskId,
  );
  const task = get(c, taskId)!;
  record(c, task, "asked", `agent:${agent}`, { question: task.question, approval, ...(choices && { choices }) });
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
    // An agent is told a name: what Slack calls a person is a string of letters and digits.
    const name = by.startsWith("person:") ? nameOf(c, by.slice(7)) : undefined;
    const own = by === `person:${first(c, "SELECT owner FROM agents WHERE name = ?", t.lease.holder)?.owner}`;
    deliver(c, t.lease.holder, "answer", taskId, { question: t.question, text, by, own, ...(name && { name }) });
  }
  return { ok: true, task };
}

export function close(c: Ctx, t: Task, state: TerminalState, result: string, actor: Actor): Task {
  const changed = c.sql.exec(
    `UPDATE tasks SET state = ?, result = ?, holder = NULL, lease_expires = NULL, stop_by = NULL, question = NULL, gate = NULL, waiting = 0, updated_at = ? WHERE id = ? AND ${OPEN_SQL}`,
    state,
    result,
    c.now(),
    t.id,
  ).rowsWritten;
  const task = get(c, t.id)!;
  if (!changed) return task;
  // A host acknowledges mail for runs that have ended. Keep unread conversation mail with
  // the task until the owner gives its place back, even if the host leaves the directory.
  if (task.checkpoint?.taken)
    c.sql.exec(
      `UPDATE inbox SET agent=task_id WHERE task_id=? AND acked=0 AND kind='message'
       AND conversation GLOB 'C-*'`,
      task.id,
    );
  record(c, task, state, actor, { result });
  // Work that was moved is given back only once all that was opened under it has ended too.
  if (t.contextId !== t.id) refreshFor(c, [t.contextId]);
  revokeForTask(c, t.id);
  // Whoever opened it hears how it ended, if that was an agent. A person sees it in Slack. `parent` says which
  // task it was opened under, so a host can give the news to the run of that task.
  if (t.createdBy.startsWith("agent:"))
    deliver(c, t.createdBy.slice(6), "result", t.id, { state, result, parent: t.parentId });
  // Whoever holds the task it was opened under may have been waiting for it without a heartbeat: their time
  // starts again now, as it does when a person answers.
  const above = t.parentId ? get(c, t.parentId) : undefined;
  if (above?.lease && !isTerminal(above.state)) heard(c, above, above.lease.holder);
  // A task that ends takes its unfinished children with it. Those held back for others go first, so each
  // says it ended with this task, and not with the one beside it that it waited for.
  for (const r of rows(
    c,
    `SELECT id FROM tasks WHERE parent_id = ? AND ${OPEN_SQL} ORDER BY waiting DESC, rowid`,
    t.id,
  ))
    stop(c, r.id as string, "hub", `${t.id} ended (${state}).`);
  // What waited for it: completed, and nothing else is waited for, it is offered now. Any other end ends it too.
  for (const r of rows(
    c,
    `SELECT id FROM tasks WHERE waiting = 1 AND ${OPEN_SQL} AND EXISTS (SELECT 1 FROM json_each(tasks.waits_for) WHERE value = ?)`,
    t.id,
  )) {
    const w = get(c, r.id as string)!;
    if (!w.waiting || isTerminal(w.state)) continue;
    if (state !== "completed") close(c, w, "canceled", `${t.id}, which this waited for, ended (${state}).`, "hub");
    else if (!waitsFor(c, w).length) release(c, w);
  }
  return task;
}

/**
 * A task that waited for others stops waiting. Its time to be taken starts now: the wait was not its own. It
 * is offered, unless a host's owner has still to say yes; then the yes offers it (routing.settle).
 */
function release(c: Ctx, w: Task): void {
  c.sql.exec("UPDATE tasks SET waiting = 0, updated_at = ? WHERE id = ?", c.now(), w.id);
  const t = get(c, w.id)!;
  record(c, t, "released", "hub", { after: t.after ?? [], assignee: t.assignee, ...(t.gate ? { gate: t.gate } : {}) });
  if (t.assignee && !t.gate) offer(c, t, t.assignee);
}

export function complete(
  c: Ctx,
  taskId: string,
  agent: string,
  epoch: number,
  state: "completed" | "failed" | "canceled",
  result: string,
  location?: NonNullable<Task["checkpoint"]>["location"],
  helpers?: NonNullable<Task["checkpoint"]>["helpers"],
): Result<{ task: Task }> {
  const h = held(c, taskId, agent, epoch, true);
  if (!h.ok) return h;
  if ((location || helpers?.length) && h.task.checkpoint) {
    if (helpers?.some(({ branch }) => !branch.startsWith(branchOf(taskId) + ".")))
      return fail("invalid", "Name only helper branches of this task.");
    c.sql.exec(
      "UPDATE tasks SET checkpoint=? WHERE id=?",
      JSON.stringify({ ...h.task.checkpoint, location, helpers }),
      taskId,
    );
  }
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

/** A task nobody holds that waits for somebody: to be taken, or for a host's owner to say it may run there. */
const NOBODYS = `(state = 'submitted' OR (state IN ('input-required', 'auth-required') AND holder IS NULL))`;

/**
 * Everything that happens because time passed. Run from the object's alarm.
 * `reoffer` says who an interrupted task is offered to now; left out, it is whoever had it.
 * `idleMs` is how long a task may wait for someone to take it, or for a host's owner to let it run there,
 * before it is closed. A task someone holds is not closed for waiting on a person's answer, however long.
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
    `SELECT id FROM tasks WHERE ${OPEN_SQL} AND holder IS NOT NULL AND stop_by IS NULL AND lease_expires <= ? AND NOT ${HELD_WAITING}`,
    now,
  )) {
    const t = get(c, r.id as string)!;
    if (!t.lease || t.stopBy !== null || leaseCurrent(c, t)) continue;
    if (t.reoffers >= MAX_REOFFERS) {
      close(c, t, "failed", `Interrupted ${t.reoffers + 1} times; not offered again.`, "hub");
      continue;
    }
    // What the holder's lead was given for the task stays until someone claims it: it is good for nothing
    // while nobody holds the task by its epoch, and for a holder that comes back by that epoch it is again.
    c.sql.exec(
      "UPDATE tasks SET state = 'submitted', holder = NULL, lease_expires = NULL, question = NULL, reoffers = reoffers + 1, updated_at = ? WHERE id = ?",
      now,
      t.id,
    );
    record(c, t, "lease_expired", "hub", { holder: t.lease!.holder, epoch: t.lease!.epoch });
    const to = reoffer(c, get(c, t.id)!),
      again = get(c, t.id)!;
    if (to && !isTerminal(again.state)) offer(c, again, to, true);
  }
  // A task held back for other tasks is not closed for being idle: the wait is not its own. Nor is one that
  // someone holds and has asked a person about: it goes on whenever the answer comes.
  for (const r of rows(c, `SELECT * FROM tasks WHERE ${NOBODYS} AND waiting = 0 AND updated_at <= ?`, now - idleMs)) {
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

/**
 * When `tick` next has something to do. Nothing that `tick` leaves alone may count here, or the alarm would
 * fire, find nothing to do, and be due again at once: so a task held back for others, and a claim that does
 * not lapse while it waits, are left out of both.
 */
export function nextDue(c: Ctx, idleMs = IDLE_CLOSE_MS): number | null {
  const r = first(
    c,
    `
    SELECT MIN(due) AS due FROM (
      SELECT MIN(stop_by) AS due FROM tasks WHERE stop_by IS NOT NULL
      UNION ALL SELECT MIN(lease_expires) FROM tasks WHERE holder IS NOT NULL AND stop_by IS NULL AND NOT ${HELD_WAITING}
      UNION ALL SELECT MIN(updated_at) + ${idleMs} FROM tasks WHERE ${NOBODYS} AND waiting = 0
    )`,
  );
  return r?.due == null ? null : Number(r.due);
}
