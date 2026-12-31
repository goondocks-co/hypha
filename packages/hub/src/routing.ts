// Whose host may take whose work, and which host work goes to.
//
// A host is its owner's: the owner's own work runs on it, always. Anyone else reaches a host only through
// a channel: a pool attached there, for the people on the pool's list, or a personal host its owner offered
// there, and then each request waits for that owner's yes before anything reaches the host. Work an agent
// opens, and work opened outside a channel, is personal: it runs only on the opener's own hosts.
//
// The order is always: the opener's own host, then a pool, then another person's offered host. Once an
// owner has said yes, work that host fails or declines moves only to the opener's own hosts, a pool, or the
// host already approved, never to a third person's.
import {
  PROJECT,
  RENEW_EVERY_MS,
  isTerminal,
  type Actor,
  type ErrorCode,
  type Result,
  type Task,
} from "@hypha/protocol";
import { first, rows, type Ctx } from "./db";
import * as channels from "./channels";
import * as directory from "./directory";
import * as people from "./people";
import * as pools from "./pools";
import * as tasks from "./tasks";
import * as usage from "./usage";

const fail = (error: ErrorCode, message: string) => ({ ok: false as const, error, message });

/** Whose work something is, and the channel it was opened in. No channel: it is personal. */
export interface Asker {
  person: string | null;
  channel: string | null;
  /** It is part of work that was moved: only a host that knows of handoffs keeps to what was approved for it. */
  moved?: boolean;
  /** It changes finished work: only a host that knows of such tasks goes on with the same branch. */
  changes?: boolean;
}

const personOf = (c: Ctx, a: Actor): string | null =>
  a.startsWith("person:") ? a.slice(7) : a.startsWith("agent:") ? (people.agent(c, a.slice(6))?.owner ?? null) : null;
/** The task this one was opened under, through all of them. A task that asks for changes to finished work is opened
 * under none: whose it is, and what an owner has said yes to, begins with it. */
export function rootOf(c: Ctx, t: Task): Task {
  for (let above; t.parentId && (above = tasks.get(c, t.parentId));) t = above;
  return t;
}

/** Work opened under other work belongs to whoever opened the first of it, where they opened it. */
export function asker(c: Ctx, t: Task): Asker {
  const root = rootOf(c, t);
  return {
    person: personOf(c, root.createdBy),
    channel: root.createdBy.startsWith("person:") ? root.channel : null,
    moved: !!t.handoff,
    changes: !!t.follows,
  };
}

/** The hosts whose owners have said yes to this work: to the task itself, or to the work it is part of. */
function approvals(c: Ctx, t: Task): string[] {
  return rows(c, "SELECT approved FROM tasks WHERE id IN (?, ?) AND approved IS NOT NULL", t.id, rootOf(c, t).id).map(
    (r) => r.approved as string,
  );
}
const routed = (c: Ctx, id: string): boolean => !!first(c, "SELECT routed FROM tasks WHERE id = ?", id)?.routed;
/** A machine that takes work. What is in a pool is one whatever it calls itself, so a pool's rules cannot be stepped around. */
const isHost = (c: Ctx, a: people.Agent | undefined): a is people.Agent =>
  !!a && (a.kind === "host" || !!pools.of(c, a.name));

// ---------- who may use what ----------

/** yours: 0. A pool's: 1. Another person's, offered: 2. `gate`: its owner must say yes first. */
type Terms =
  { ok: true; rank: 0 | 1 | 2; pool: string | null; gate: boolean } | { ok: false; error: ErrorCode; message: string };

/** May this host take this person's work, and on what terms? */
function terms(c: Ctx, host: people.Agent, who: Asker, approved: string[] = []): Terms {
  if (who.moved && host.card.checkpoint !== true)
    return fail(
      "no_host",
      `\`${host.name}\` cannot take part of work that was moved: its program is older than that. Run \`hypha-host update\` on that host.`,
    );
  if (who.changes && host.card.changes !== true)
    return fail(
      "no_host",
      `\`${host.name}\` cannot go on with finished work: its program is older than that. Run \`hypha-host update\` on that host.`,
    );
  const mine = !!who.person && host.owner === who.person,
    pool = pools.of(c, host.name);
  if (pool) {
    // A pool's host is the pool's, whoever set it up: its keys are shared, so its list and its budget hold for everyone.
    if (!mine && !(who.channel && pools.isAttached(c, who.channel, pool)))
      return fail(
        "not_yours",
        who.channel
          ? `\`${host.name}\` is in pool \`${pool}\`, which is not attached to this channel.`
          : `\`${host.name}\` is in pool \`${pool}\`. A pool is used from a channel it is attached to; work opened anywhere else runs only on the opener's own hosts.`,
      );
    const b = pools.block(c, pool, who.person);
    return b ? fail(b.error, b.message) : { ok: true, rank: 1, pool, gate: false };
  }
  if (mine) return { ok: true, rank: 0, pool: null, gate: false };
  if (approved.includes(host.name)) return { ok: true, rank: 2, pool: null, gate: false };
  if (!who.channel || !who.person)
    return fail(
      "not_yours",
      `\`${host.name}\` is <@${host.owner}>'s host. Work an agent opens, and work opened outside a channel, runs only on the opener's own hosts.`,
    );
  const o = channels.offeredIn(c, who.channel, host.name);
  if (!o)
    return fail("not_yours", `\`${host.name}\` is <@${host.owner}>'s host and has not been offered in this channel.`);
  const no = channels.refusal(c, who.channel, who.person, o);
  return no ? fail("not_yours", no) : { ok: true, rank: 2, pool: null, gate: true };
}

interface Choice {
  host: people.Agent;
  rank: 0 | 1 | 2;
  pool: string | null;
  gate: boolean;
}

const why = (x: Choice) =>
  x.rank === 0 ? "yours" : x.pool ? `pool \`${x.pool}\`` : `<@${x.host.owner}>'s, offered here`;
const load = (h: people.Agent) => {
  const t = (h.card.tasks ?? {}) as { limit?: number; running?: number; waiting?: number };
  return { free: Number(t.running ?? 0) < Number(t.limit ?? 1), waiting: Number(t.waiting ?? 0) };
};
export const carries = (h: people.Agent, project: string | null) =>
  !project ||
  (Array.isArray(h.card.projects) && h.card.projects.some((p) => String(p).toLowerCase() === project.toLowerCase()));
const eligible = (h: people.Agent, project: string | null) =>
  h.kind === "host" && h.available && (h.here || people.callable(h)) && carries(h, project);

/** Why a host that may take this work could not run it: other people's work, and a pool's, runs only on a key lent to its project. */
const keyless = (h: people.Agent, x: { rank: number; pool: string | null }, project: string | null): string | null =>
  project && (x.pool || x.rank) && people.lacksKey(h, project)
    ? `\`${h.name}\` has no key for other people's work on ${project}, so it cannot run this. <@${h.owner}> can add one under Sandbox → Secrets on that host's page.`
    : null;

/**
 * The hosts that may take this work and are here, or are started by a call, best first: the opener's own, then a
 * pool, then another person's offered host; within each, a machine that is on before one that is started for the
 * work, then one with room before one that would queue it, then the shorter queue.
 */
export function candidates(
  c: Ctx,
  who: Asker,
  project: string | null,
  approved: string[],
  except: string[] = [],
  /** Told why each host that may take it was left out all the same. */
  tell?: (why: string) => void,
): Choice[] {
  return people
    .agents(c)
    .filter((h) => eligible(h, project) && !except.includes(h.name))
    .flatMap((h) => {
      const t = terms(c, h, who, approved);
      // That someone else's machine carries this project is theirs to know, unless both are in a channel it is attached to.
      if (t.ok && t.gate && project && !directory.knows(c, who.person ?? "", h.owner, project)) return [];
      if (!t.ok) return [];
      const no = keyless(h, t, project);
      if (no) tell?.(no);
      return no ? [] : [{ host: h, rank: t.rank, pool: t.pool, gate: t.gate }];
    })
    .sort(
      (a, b) =>
        a.rank - b.rank ||
        Number(!!a.host.woken) - Number(!!b.host.woken) ||
        Number(load(b.host).free) - Number(load(a.host).free) ||
        load(a.host).waiting - load(b.host).waiting ||
        b.host.seenAt - a.host.seenAt ||
        a.host.name.localeCompare(b.host.name),
    );
}

/** Why what is attached to the channel will not take this person's work: a pool's list or budget, an offered host's terms. */
function reasons(c: Ctx, who: Asker): { error: ErrorCode; messages: string[] } {
  const out = new Set<string>();
  let error: ErrorCode = "no_host";
  if (who.channel) {
    for (const p of pools.attached(c, who.channel)) {
      const b = pools.block(c, p, who.person);
      if (b) {
        out.add(b.message);
        if (b.error === "over_budget") error = "over_budget";
      }
    }
    for (const o of channels.offered(c, who.channel)) {
      const h = people.agent(c, o.host),
        no = h && who.person && h.owner !== who.person ? channels.refusal(c, who.channel, who.person, o) : null;
      if (no) out.add(no);
    }
  }
  return { error, messages: [...out] };
}

function sessionProject(agent: people.Agent | undefined): string | null {
  const project = agent?.card.project;
  return agent?.kind === "session" && typeof project === "string" && PROJECT.test(project) ? project : null;
}

/** The project of a bot that works in just one. */
function botProject(agent: people.Agent | undefined): string | null {
  const its = agent?.kind === "cloud" ? directory.projectsOf(agent) : [];
  return its.length === 1 ? its[0]! : null;
}

/** An explicit project comes first, then a named session's checkout or a named bot's one project, then the channel default. */
export function projectIn(
  c: Ctx,
  viewer: string,
  channel: string | null,
  text: string,
  named?: people.Agent,
): string | null {
  const checkout = sessionProject(named) ?? botProject(named);
  const here = channels.isChannel(channel) ? channels.projects(c, channel) : [];
  const hosts = text.includes("/") ? directory.visible(c, viewer).filter((a) => a.kind === "host") : [];
  const known = new Set([
    ...here,
    ...(named?.kind === "cloud" ? directory.projectsOf(named) : []),
    ...hosts.flatMap((h) => (Array.isArray(h.card.projects) ? h.card.projects.map(String) : [])),
  ]);
  const words = new Set(text.split(/\s+/).map((w) => w.replace(/^[`(<"']+|[`)>"'.,;:!?]+$/g, "").toLowerCase()));
  return (
    [...known].find((p) => words.has(p.toLowerCase()) && p.toLowerCase() !== checkout?.toLowerCase()) ??
    checkout ??
    (here.length === 1 ? here[0]! : null)
  );
}

// ---------- the owner's yes ----------

/** Hold a task until the owner of this host says whether it may run there. Nothing reaches the host before. */
function askOwner(c: Ctx, t: Task, host: people.Agent, who: Asker): void {
  const question = `${who.person ? `<@${who.person}>` : "Someone"} asks to run this on \`${host.name}\`. <@${host.owner}>, may it? Nothing reaches the host until you say.`;
  c.sql.exec(
    "UPDATE tasks SET state = 'auth-required', assignee = ?, gate = ?, pool = NULL, question = ?, updated_at = ? WHERE id = ?",
    host.name,
    host.name,
    question,
    c.now(),
    t.id,
  );
  tasks.record(c, t, "gate_asked", "hub", { host: host.name, owner: host.owner, question });
}

/** The answer to that question. Only the host's owner gives it. No: the task is closed. */
export function settle(c: Ctx, taskId: string, user: string, yes: boolean): Result<{ task: Task }> {
  const t = tasks.get(c, taskId),
    host = t?.gate ? people.agent(c, t.gate) : undefined;
  if (!t || !t.gate || t.state !== "auth-required")
    return fail("wrong_state", "Nothing is waiting for an owner's yes there.");
  if (!host || host.owner !== user) {
    tasks.record(c, t, "gate_not_yours", `person:${user}`, { host: t.gate, owner: host?.owner ?? null });
    return fail("not_yours", `Only ${host ? `<@${host.owner}>` : "the host's owner"} can decide this.`);
  }
  if (!yes)
    return {
      ok: true,
      task: tasks.close(c, t, "rejected", `<@${user}> declined to run this on \`${host.name}\`.`, `person:${user}`),
    };
  c.sql.exec(
    "UPDATE tasks SET state = 'submitted', gate = NULL, question = NULL, approved = ?, updated_at = ? WHERE id = ?",
    host.name,
    c.now(),
    t.id,
  );
  // A yes to a task still held back for other tasks offers nothing yet: it is offered when they are completed.
  const waits = tasks.waitsFor(c, t);
  tasks.record(c, t, "gate_answered", `person:${user}`, { host: host.name, ...(waits.length ? { waits } : {}) });
  tasks.offer(c, tasks.get(c, t.id)!, host.name);
  return { ok: true, task: tasks.get(c, t.id)! };
}

// ---------- opening ----------

/**
 * Open a task: the one way in, for people and agents alike. A named host is checked against whose work
 * this is; work a person opens and names nobody for goes to the best host that may take it.
 */
export function open(c: Ctx, a: tasks.NewTask): Result<{ task: Task }> {
  const parent = a.parentId ? tasks.get(c, a.parentId) : undefined;
  if (a.parentId && !parent) return tasks.create(c, a); // it says what is wrong
  const byPerson = a.createdBy.startsWith("person:");
  const who: Asker = parent
    ? { ...asker(c, parent), changes: false } // a part has a branch of its own
    : {
        person: personOf(c, a.createdBy),
        channel: byPerson && channels.isChannel(a.channel) ? a.channel : null,
        changes: !!a.follows,
      };
  const approved = parent ? approvals(c, parent) : [];
  // The caller names the destination, even when opening a part on someone else's behalf.
  const caller = personOf(c, a.createdBy);
  const named = a.assignee && caller ? directory.visible(c, caller, undefined, a.assignee)[0] : undefined;
  let project = a.project ?? parent?.project ?? (a.follows ? null : botProject(named));
  // Work opened in a channel with one project attached is for that project unless it says otherwise.
  // Changes to work that named none are for whatever that was, and not for one attached since.
  if (!project && !parent && !a.follows && who.channel) {
    const here = channels.projects(c, who.channel);
    if (here.length === 1) project = here[0]!;
  }

  if (a.assignee && !named)
    return fail("not_found", `There is no agent named \`${a.assignee}\`. Check the name with \`/hypha\`.`);
  if (byPerson && named) {
    if (named.kind !== "host" && !named.available)
      return fail("wrong_state", `\`${named.name}\` is not taking work. Choose an available agent with \`/hypha\`.`);
    const checkout = sessionProject(named);
    if (checkout && project && checkout.toLowerCase() !== project.toLowerCase())
      return fail(
        "invalid",
        `\`${named.name}\` is working in \`${checkout}\`, not \`${project}\`. Choose a session for that project.`,
      );
  }
  let choice: Choice | undefined,
    chose = false;
  if (isHost(c, named)) {
    // A host away for now is waited for. One whose owner has it take no work is given none, named or not.
    if (!named.available)
      return fail("no_host", `\`${named.name}\` is not taking work: its owner has "Take work" unticked on its page.`);
    const t = terms(c, named, who, approved);
    if (!t.ok) return t;
    const no = keyless(named, t, project);
    if (no) return fail("no_host", no);
    // Starting from other tasks' branches is the host's work to do, and a host says in its card that it can.
    if (a.from?.length && named.card.startsFrom !== true)
      return fail(
        "no_host",
        `\`${named.name}\` cannot start a task from other tasks' branches: its program is older than that. Run \`hypha-host update\` on that host and open the task again, or open it without \`from\`.`,
      );
    choice = { host: named, rank: t.rank, pool: t.pool, gate: t.gate };
  } else if (!a.assignee && !parent && byPerson) {
    const left: string[] = [];
    choice = candidates(c, who, project, approved, [], (no) => left.push(no))[0];
    chose = !!choice;
    if (!choice) {
      const r = reasons(c, who);
      r.messages.push(...left);
      if (r.messages.length) return fail(r.error, `No host can take this. ${r.messages.join(" ")}`);
      // A project says where the work is done: with nowhere to do it, say so now. With none named, it waits to be taken.
      if (project)
        return fail(
          "no_host",
          who.person && who.channel
            ? `No host here can take work on ${project} for <@${who.person}> right now: <@${who.person}> has none running with it, and none is offered in this channel. The owner of one can offer it here with \`/hypha offer <host>\`.`
            : `No host that may take this work on ${project} is here right now. Work opened outside a channel runs only on the opener's own hosts.`,
        );
    }
  }
  const made = tasks.create(c, {
    ...a,
    project,
    channel: who.channel,
    assignee: choice?.host.name ?? a.assignee ?? null,
    hold: !!choice?.gate,
  });
  if (!made.ok || !choice) return made;
  c.sql.exec("UPDATE tasks SET pool = ?, routed = ? WHERE id = ?", choice.pool, chose ? 1 : 0, made.task.id);
  if (choice.gate) askOwner(c, made.task, choice.host, who);
  else if (chose && choice.rank !== 0)
    tasks.record(c, made.task, "routed", "hub", { host: choice.host.name, why: why(choice) });
  return { ok: true, task: tasks.get(c, made.task.id)! };
}

// ---------- when a host does not take it, or goes away ----------

/**
 * Is a host still answering? One that is running starts a call at least every 50 seconds (its inbox waits
 * that long at most), and every RENEW_EVERY_MS while it holds work. So one not heard from for a minute has
 * gone. `here` cannot say this when a lease runs out: it allows as long as a lease lasts, and a host says
 * other things after its last renewal, so at that moment a host that stopped is still "here" by a few
 * seconds, every time. One that is started by a call answers whenever it is called.
 */
const answering = (c: Ctx, h: people.Agent) => people.callable(h) || c.now() - h.seenAt < 2 * RENEW_EVERY_MS;

/**
 * The next host for work the hub placed: never one that has said no to it, and no new owner to ask once one
 * has said yes. A host the hub took it from for not answering has said nothing, and may be given it again
 * later. `answers`: only a host that is answering now, for work whose own host has stopped.
 */
function next(c: Ctx, t: Task, from: string, answers = false): Choice | undefined {
  if (!routed(c, t.id)) return undefined;
  const approved = approvals(c, t);
  const tried = tasks
    .events(c, t.id)
    .filter((e) => e.type === "passed" && e.actor !== "hub")
    .map((e) => String(e.data.from));
  return candidates(c, asker(c, t), t.project, approved, [...tried, from]).find(
    (x) => (!x.gate || !approved.length) && (!answers || answering(c, x.host)),
  );
}

/** Give a task to another host. Returns the host to offer it to now, or null when its owner is being asked first. */
function pass(c: Ctx, t: Task, from: string, by: Actor, reason: string, to: Choice): string | null {
  c.sql.exec(
    "UPDATE tasks SET assignee = ?, pool = ?, updated_at = ? WHERE id = ?",
    to.host.name,
    to.pool,
    c.now(),
    t.id,
  );
  tasks.record(c, t, "passed", by, { from, reason, to: to.host.name, why: why(to) });
  if (!to.gate) return to.host.name;
  askOwner(c, tasks.get(c, t.id)!, to.host, asker(c, t));
  return null;
}

/** A host says no to an offer. Work the hub placed goes to the next host that may take it; else it ends there. */
export function decline(c: Ctx, taskId: string, agent: string, reason: string): Result<{ task: Task }> {
  const t = tasks.get(c, taskId),
    to = t && t.state === "submitted" && t.assignee === agent ? next(c, t, agent) : undefined;
  if (!t || !to) return tasks.decline(c, taskId, agent, reason);
  const offer = pass(c, t, agent, `agent:${agent}`, reason, to);
  if (offer) tasks.offer(c, tasks.get(c, t.id)!, offer);
  return { ok: true, task: tasks.get(c, t.id)! };
}

/**
 * Who an interrupted task is offered to now (for `tasks.tick`). Work the hub placed can move to an eligible
 * host: it goes back to its own when that host is still answering, else to another that may take it. With
 * nobody to pass it to, the offer waits for its previous host while its terms still allow it.
 */
export function reoffer(c: Ctx, t: Task): string | null {
  if (!t.assignee) return null;
  const h = people.agent(c, t.assignee),
    auto = routed(c, t.id);
  if (!auto && !isHost(c, h)) return t.assignee;
  const m = isHost(c, h) ? terms(c, h, asker(c, t), approvals(c, t)) : null,
    may = !!m?.ok && !m.gate;
  if (h && may && (!auto || (eligible(h, t.project) && answering(c, h)))) return h.name;
  // Its own host may still take it and has stopped: it goes only to a host that is answering, so that two
  // machines cut off together do not have the work moved from one that is silent to another that is.
  const to = next(c, t, t.assignee, may);
  if (!to && (!m || may)) return t.assignee;
  const reason =
    m && !m.ok
      ? m.message
      : m?.gate && h
        ? `\`${h.name}\` may take this only once <@${h.owner}> has said yes to it.`
        : `\`${t.assignee}\` is no longer able to take this work.`;
  if (to) return pass(c, t, t.assignee, "hub", reason, to);
  tasks.close(c, t, "canceled", reason, "hub");
  return null;
}

/**
 * Take a task. A host takes only work it may take: its owner's, its pool's, or work its owner said yes to.
 * Work offered to nobody is its person's own to take: only an agent of theirs may, whatever kind it says it
 * is, and to anyone else it is not there.
 */
export function claim(c: Ctx, taskId: string, agent: string, again?: number): ReturnType<typeof tasks.claim> {
  const t = tasks.get(c, taskId),
    h = people.agent(c, agent);
  if (t && !t.assignee && (!h || h.owner !== asker(c, t).person))
    return fail("not_found", `There is no task ${taskId}.`);
  // One held back for other tasks is taken by nobody yet, and is not moved on for being asked about. One its
  // holder takes up again is already where it may be: nothing is asked of a holder that renews, either.
  if (!t || !isHost(c, h) || t.state !== "submitted" || (t.assignee && t.assignee !== agent) || t.waiting)
    return tasks.claim(c, taskId, agent, again, t && { person: asker(c, t).person });
  const m = terms(c, h, asker(c, t), approvals(c, t));
  if (!m.ok || m.gate) {
    // Offered here and no longer allowed here: it moves on or ends, so it does not wait for nothing.
    if (t.assignee === agent) {
      const to = reoffer(c, t);
      if (to && to !== agent) tasks.offer(c, tasks.get(c, t.id)!, to);
    }
    return m.ok ? fail("not_yours", `${t.id} may run on \`${agent}\` only once <@${h.owner}> has said yes to it.`) : m;
  }
  const r = tasks.claim(c, taskId, agent, undefined, { person: asker(c, t).person });
  if (!r.ok) return r;
  c.sql.exec("UPDATE tasks SET pool = ? WHERE id = ?", m.pool, taskId);
  return { ...r, task: tasks.get(c, taskId)! };
}

// ---------- what was used ----------

/**
 * A holder says what its run has used so far, or an agent what a run of its own used that was cut off. Kept,
 * and counted at once: if that brings the pool to its
 * budget, or a person to their share, their work on the pool is told to stop. Hosts report at an interval
 * while a task runs, so a budget is passed by what is spent between reports and while the work stops, and
 * by more when a report is late or does not arrive.
 */
export function used(c: Ctx, taskId: string, agent: string, epoch: number, text: string): Result {
  const report = usage.parse(text);
  if (!report)
    return fail(
      "invalid",
      "A usage post is JSON: {run, counted: [{secret, host, model, input, cached, written, output, calls}], reported}.",
    );
  const posted = tasks.post(c, taskId, agent, epoch, "usage", text),
    t = tasks.get(c, taskId);
  if (!t) return posted;
  const run = tasks.events(c, t.id).find((e) => e.type === "claimed" && e.data.epoch === report.run);
  // Whose the agent was when it took the run, where that was written down (claims from 0.13.5 on). A name
  // taken off the list is anyone's to use next, and the runs under it stay the person's who made them: the
  // one who has the name now says nothing of them, holding the task or not.
  const owner = run?.actor === `agent:${agent}` ? run.data.owner : undefined,
    same = typeof owner === "string" && owner === people.agent(c, agent)?.owner;
  if (posted.ok && typeof owner === "string" && !same)
    return fail("not_yours", `Run ${report.run} of ${t.id} was not ${agent}'s, so ${agent} cannot say what it used.`);
  // A run that was cut off says what it used once its host is back, with the epoch it had. By then the task
  // may have gone to another holder or have ended. It is still what that run used, and is taken from the
  // agent whose run it was. Without this a host that lost a task could never say it, and kept the task's
  // folder for good waiting to.
  if (!posted.ok && (report.run !== epoch || !same)) return posted;
  // The pool the host was in when it took the run, and who the work was for then, where written down: a
  // host that has changed pools since, or an asking agent whose name has passed on, does not move what the
  // run cost to another budget or another person's share.
  const at = <T>(key: "pool" | "person", now: () => T) => (run && key in run.data ? (run.data[key] as T) : now()),
    pool = at<string | null | undefined>("pool", () => pools.of(c, agent)) ?? null,
    person = at<string | null>("person", () => asker(c, t).person);
  const kept = usage.keep(c, t, agent, report, { person, pool });
  if (!kept.ok) return posted.ok ? kept : posted;
  if (!posted.ok) tasks.record(c, t, "post", `agent:${agent}`, { kind: "usage", text });
  if (pool) meter(c, pool);
  return { ok: true };
}

/** Stop the work a pool is running for anyone it would now refuse. */
function meter(c: Ctx, pool: string): void {
  for (const r of rows(
    c,
    `SELECT id FROM tasks WHERE pool = ? AND holder IS NOT NULL AND stop_by IS NULL AND ${tasks.OPEN_SQL}`,
    pool,
  )) {
    const t = tasks.get(c, r.id as string)!,
      b = isTerminal(t.state) ? null : pools.block(c, pool, asker(c, t).person);
    if (b) tasks.stop(c, t.id, "hub", b.message);
  }
}
