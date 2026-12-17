// People, the tokens they have signed in with, and the agents that act for them.
//
// A person is a Slack user of the workspace. A token says "this caller acts for that person"; the hub keeps
// only its hash. An agent's name belongs to the person whose sign-in first used it.
import { hex, type AgentKind, type Result } from "@hypha/protocol";
import { first, rows, type Ctx, type Row } from "./db";
import { get, leaseCurrent, OPEN_SQL } from "./tasks";
import { WAKE_AGAIN_MS, WAKE_TRIES } from "./wake";

/** An agent not heard from for this long is not here. */
export const PRESENT_MS = 120_000;

export const sha256 = async (s: string) =>
  hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))));
export const secret = (prefix: string) => `${prefix}_${hex(crypto.getRandomValues(new Uint8Array(32)))}`;

export function sawPerson(c: Ctx, id: string, name?: string): void {
  c.sql.exec(
    "INSERT INTO people (id, name, seen_at) VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE SET name = COALESCE(excluded.name, name), seen_at = excluded.seen_at",
    id,
    name ?? null,
    c.now(),
  );
}

// ---------- tokens ----------

/** The hub's own tokens, from a sign-in by code or made for one task: `<workspace>.<secret>`. */
export const OWN = /^([A-Za-z0-9]+)\.(hy[pt]_[0-9a-f]{64})$/;

export interface Who {
  person: string;
  label: string;
  /** Set on a token made for one task: it may act only on that task, as that agent. */
  taskId: string | null;
  agent: string | null;
  epoch: number | null;
}

export async function issue(
  c: Ctx,
  person: string,
  label: string,
  scope?: { taskId: string; agent: string; epoch: number },
  browser = false,
): Promise<string> {
  const token = secret(scope ? "hyt" : "hyp");
  c.sql.exec(
    "INSERT INTO tokens (hash, person, label, task_id, agent, created_at, browser, lease_epoch) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    await sha256(token),
    person,
    label,
    scope?.taskId ?? null,
    scope?.agent ?? null,
    c.now(),
    browser ? 1 : 0,
    scope?.epoch ?? null,
  );
  return token;
}

/** Of a person's sign-ins made through a browser, keep those with these hashes: the ones whose grant still stands. Returns how many went. */
export function keepBrowser(c: Ctx, person: string, hashes: string[]): number {
  const gone = rows(c, "SELECT hash FROM tokens WHERE person = ? AND browser = 1", person)
    .map((r) => r.hash as string)
    .filter((h) => !hashes.includes(h));
  for (const h of gone) c.sql.exec("DELETE FROM tokens WHERE hash = ?", h);
  return gone.length;
}

export async function whoIs(c: Ctx, token: string): Promise<Who | null> {
  const hash = await sha256(token),
    r = first(c, "SELECT * FROM tokens WHERE hash = ?", hash);
  if (!r) return null;
  const who = {
    person: r.person as string,
    label: r.label as string,
    taskId: r.task_id as string | null,
    agent: r.agent as string | null,
    epoch: r.lease_epoch as number | null,
  };
  if (!current(c, who)) return null;
  c.sql.exec("UPDATE tokens SET used_at = ? WHERE hash = ?", c.now(), hash);
  return who;
}

export function current(c: Ctx, who: Who): boolean {
  if (!who.taskId) return true;
  const task = get(c, who.taskId);
  return !!task?.lease && task.lease.epoch === who.epoch && leaseCurrent(c, task);
}

export const signIns = (c: Ctx, person: string) =>
  rows(
    c,
    "SELECT label, created_at, used_at FROM tokens WHERE person = ? AND task_id IS NULL ORDER BY created_at",
    person,
  ).map((r) => ({ label: r.label as string, createdAt: r.created_at as number, usedAt: r.used_at as number | null }));

/** Take back a person's sign-ins: one by its label, or all of them. Returns how many went. */
export function revoke(c: Ctx, person: string, label?: string): number {
  const cur =
    label === undefined
      ? c.sql.exec("DELETE FROM tokens WHERE person = ?", person)
      : c.sql.exec("DELETE FROM tokens WHERE person = ? AND label = ?", person, label);
  return cur.rowsWritten;
}

/**
 * The people this deployment names as operators: they may take back anyone's sign-ins, and nothing else. The
 * setting holds Slack member IDs separated by commas or spaces. A member ID is a workspace's own, so a hub
 * that serves more than one workspace writes `T….U…` to say which; one written without is taken for each.
 */
export const operators = (configured: string | undefined, workspace: string): string[] =>
  (configured ?? "").split(/[\s,]+/).flatMap((entry) => {
    const m = entry.match(/^(?:([A-Z0-9]+)\.)?([UW][A-Z0-9]+)$/);
    return m && (!m[1] || m[1] === workspace) ? [m[2]!] : [];
  });

/** A task's own tokens go when its lease ends. */
export function revokeForTask(c: Ctx, taskId: string): void {
  c.sql.exec("DELETE FROM tokens WHERE task_id = ?", taskId);
}

// ---------- agents ----------

export interface Agent {
  name: string;
  owner: string;
  kind: AgentKind;
  /** An A2A Agent Card's fields (description, skills) and what Hypha adds (project, harnesses, limits). */
  card: Record<string, unknown>;
  available: boolean;
  seenAt: number;
  here: boolean;
  /** Set when the hub calls an address to start this agent as something arrives for it: how the last call went (an HTTP status, 0 when unreachable, null before the first), and `away` when it was called as often as it will be and did not come. The address and its key are never given out. */
  woken?: { status: number | null; away?: boolean };
}

const NAME = /^[a-z][a-z0-9-]{1,39}$/;

/** Say what an agent is, or say it again to stay listed. The first person to use a name keeps it. */
export function declare(
  c: Ctx,
  person: string,
  a: { name: string; kind?: AgentKind; card?: Record<string, unknown>; available?: boolean },
): Result<{ agent: Agent }> {
  if (!NAME.test(a.name))
    return {
      ok: false,
      error: "invalid",
      message: "An agent's name is 2 to 40 lower-case letters, digits and hyphens, starting with a letter.",
    };
  const was = first(c, "SELECT * FROM agents WHERE name = ?", a.name);
  if (was && was.owner !== person)
    return { ok: false, error: "not_yours", message: `The name ${a.name} belongs to someone else's agent.` };
  prune(c); // as one arrives, those long gone leave
  c.sql.exec(
    `INSERT INTO agents (name, owner, kind, card, available, seen_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (name) DO UPDATE SET kind = excluded.kind, card = excluded.card, available = excluded.available, seen_at = excluded.seen_at`,
    a.name,
    person,
    a.kind ?? (was?.kind as string | undefined) ?? "session",
    JSON.stringify(a.card ?? (was ? JSON.parse(was.card as string) : {})),
    (a.available ?? (was ? !!was.available : false)) ? 1 : 0,
    c.now(),
  );
  return { ok: true, agent: agent(c, a.name)! };
}

/** How long a session that went without saying so keeps its name from the next one. One that says it has ended frees it at once. */
export const NAME_KEPT_MS = 30 * 60_000;

/** What a session's hooks tell the hub of it, for a name. */
export interface Session {
  /** An id of the session's own, the same on every call of its life. */
  session: string;
  /** `owner/name`, or a folder's name where there is no remote. */
  project?: string;
  /** What its person is called on the machine it runs on. */
  login?: string;
  /** The session that launched it, when one did. */
  lead?: string;
  /** A name its person asked for. */
  wish?: string;
}

const plain = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^[^a-z]+/, "")
    .replace(/-+$/, "");

/**
 * The name a session goes by. One rule, for every harness, kept here so that no two sessions are told the
 * same name and none has to guess what is free:
 *  - the name its person asked for, when they did;
 *  - the name it already has, when it says it is here again;
 *  - a launched session: its launcher's name, `-w-` and the start of its own id (a worker, gone a day after it
 *    stops). That name is not looked up to see that it is free, as it was not in 0.4.0: two sessions one lead
 *    launched share one only if their ids begin with the same four letters, and then the later is listed over
 *    the earlier;
 *  - otherwise the project and the person's login (`app-ann`), with a number when that is in use: by someone
 *    else, by an agent that is not a session, or by another session of this person's that has not ended and
 *    was heard from inside NAME_KEPT_MS.
 * A name freed by a session that ended goes to the next one, and with it whatever was left unread under it.
 */
export function nameFor(c: Ctx, person: string, s: Session): string {
  if (s.wish) return s.wish.toLowerCase();
  const mine = first(c, "SELECT name FROM agents WHERE owner = ? AND session = ? ORDER BY name", person, s.session);
  if (mine) return mine.name as string;
  const id = s.session.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (s.lead) return `${plain(s.lead).slice(0, 33)}-w-${id.slice(0, 4)}`;
  // The login is kept whole and the project gives way, with room left for a number.
  const login = plain(s.login || "me").slice(0, 16) || "me",
    project = plain((s.project ?? "").split("/").pop() ?? "").slice(0, 36 - login.length);
  const base = plain(`${project}-${login}`);
  for (let n = 1; n < 100; n++) {
    const end = n === 1 ? "" : `-${n}`,
      name = base.slice(0, 40 - end.length).replace(/-+$/, "") + end,
      r = first(c, "SELECT owner, kind, card, available, seen_at FROM agents WHERE name = ?", name);
    if (!r) return name;
    if (r.owner !== person || r.kind !== "session") continue;
    const ended = !r.available && JSON.parse(r.card as string).ended === true;
    if (ended || c.now() - (r.seen_at as number) >= NAME_KEPT_MS) return name;
  }
  return `${base.slice(0, 31)}-${id.slice(0, 8)}`;
}

/** The name is this session's from now on, and no other name is. */
export function bind(c: Ctx, person: string, name: string, session: string): void {
  c.sql.exec("UPDATE agents SET session = NULL WHERE owner = ? AND session = ? AND name != ?", person, session, name);
  c.sql.exec("UPDATE agents SET session = ? WHERE owner = ? AND name = ?", session, person, name);
}

/**
 * Whether a name is, by now, another session's than the one asking under it: it was this session's, the
 * session was not heard from for longer than a name is kept (or said it had ended), and the next session was
 * given it. A name that no session was given (a caller's own, as the plugins of 0.4.0 bring) is nobody else's.
 */
export function elsewhere(c: Ctx, person: string, name: string, session: string): boolean {
  const r = first(c, "SELECT session FROM agents WHERE owner = ? AND name = ?", person, name.toLowerCase());
  return typeof r?.session === "string" && r.session !== session;
}

export function agent(c: Ctx, name: string): Agent | undefined {
  const r = first(c, "SELECT * FROM agents WHERE name = ?", name);
  const card = r && JSON.parse(r.card as string);
  return (
    r && {
      name: r.name as string,
      owner: r.owner as string,
      kind: r.kind as AgentKind,
      card,
      available: !!r.available,
      seenAt: r.seen_at as number,
      here:
        !(r.kind === "session" && !r.available && card.ended === true) && c.now() - (r.seen_at as number) < PRESENT_MS,
      ...(r.wake_url ? { woken: { status: r.wake_status as number | null, ...(away(c, r) && { away: true }) } } : {}),
    }
  );
}

/** Called as often as it will be for what is waiting, long enough ago, and not heard from since. */
const away = (c: Ctx, r: Row): boolean =>
  Number(r.wake_calls) >= WAKE_TRIES &&
  Number(r.seen_at) < Number(r.woken_at) &&
  c.now() - Number(r.woken_at) >= WAKE_AGAIN_MS;

export const agents = (c: Ctx): Agent[] =>
  rows(c, "SELECT name FROM agents ORDER BY name").map((r) => agent(c, r.name as string)!);

/** May a caller with this sign-in act as this agent? */
export function mayActAs(c: Ctx, who: Who, name: string): boolean {
  if (who.taskId) return who.agent === name;
  return agent(c, name)?.owner === who.person;
}

/** An agent that makes a call is here. */
export function touch(c: Ctx, name: string): void {
  c.sql.exec("UPDATE agents SET seen_at = ? WHERE name = ?", c.now(), name);
}

/** How long an agent made for one session's side work stays listed after it was last heard from. Its name is made anew each time, so it never comes back. */
export const WORKER_KEPT_MS = 24 * 60 * 60 * 1000;

/** Take agents off the list: their owner's to do, and not while one has work. One that declares again is listed again. Returns what to tell the person. */
export function forget(c: Ctx, person: string, names: string[]): string {
  if (!names.length)
    return `Name the agent to take off the list: \`/hypha forget <agent>\`. Yours: ${
      agentsOf(c, person)
        .map((n) => `\`${n}\``)
        .join(", ") || "none"
    }.`;
  return names
    .map((raw) => {
      const name = raw.toLowerCase(),
        a = agent(c, name);
      if (!a) return `There is no agent named \`${name}\`.`;
      if (a.owner !== person) return `\`${name}\` is <@${a.owner}>'s to take off the list.`;
      const busy = rows(
        c,
        `SELECT id FROM tasks WHERE ${OPEN_SQL} AND (holder = ? OR assignee = ?) ORDER BY created_at`,
        name,
        name,
      ).map((r) => r.id as string);
      if (busy.length)
        return `\`${name}\` still has ${busy.join(", ")}. Stop ${busy.length === 1 ? "it" : "them"} first: \`/hypha cancel ${busy[0]}\`.`;
      drop(c, name);
      return `\`${name}\` is off the list.${a.here ? " It is running now, so it will be listed again when it next reports; stop it where it runs." : ""}`;
    })
    .join("\n");
}

function drop(c: Ctx, name: string): void {
  c.sql.exec("DELETE FROM agents WHERE name = ?", name);
  c.sql.exec("DELETE FROM inbox WHERE agent = ?", name);
  c.sql.exec("DELETE FROM channel_hosts WHERE host = ?", name);
  c.sql.exec("DELETE FROM pool_hosts WHERE host = ?", name);
}

/** Because time passed: the agents made for one session's side work that ended long ago leave the list. */
function prune(c: Ctx): void {
  for (const r of rows(
    c,
    `SELECT name FROM agents WHERE kind = 'worker' AND seen_at <= ? AND name NOT IN (SELECT holder FROM tasks WHERE ${OPEN_SQL} AND holder IS NOT NULL) AND name NOT IN (SELECT assignee FROM tasks WHERE ${OPEN_SQL} AND assignee IS NOT NULL)`,
    c.now() - WORKER_KEPT_MS,
  ))
    drop(c, r.name as string);
}

export const agentsOf = (c: Ctx, person: string): string[] =>
  rows(c, "SELECT name FROM agents WHERE owner = ? ORDER BY name", person).map((r) => r.name as string);
