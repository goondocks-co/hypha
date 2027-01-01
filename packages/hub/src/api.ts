// What a signed-in caller may do. Every tool call comes through here, inside the workspace's object, so the
// check and the change happen together.
//
// A person's sign-in acts as the agents that person owns. A task's own token acts as one agent on one task.
import {
  PROTOCOL_VERSION,
  TOOLS,
  isTerminal,
  type AgentKind,
  type ErrorCode,
  type Result,
  type Task,
  type ToolArgs,
  type ToolName,
  isConversation,
} from "@hypha/protocol";
import type { Read } from "./channels";
import * as handoffs from "./handoffs";
import { first, type Ctx } from "./db";
import * as agreements from "./agreements";
import * as briefing from "./briefing";
import * as conversations from "./conversations";
import * as directory from "./directory";
import * as messages from "./messages";
import * as people from "./people";
import * as peers from "./peers";
import * as pipeline from "./pipeline";
import * as routing from "./routing";
import * as tasks from "./tasks";
import * as waiting from "./waiting";

const no = (error: ErrorCode, message: string) => ({ ok: false as const, error, message });

/**
 * The agent this call acts as, if the caller may. A person's first use of a free name takes it. `heard`: the
 * call is the agent's own word, so the agent was heard from now. Not so when the hub reads again for a call
 * that has been waiting: whoever asked may have gone since.
 */
/**
 * Whose wish a task is, in words for the agent it is offered to. A part of other work is the wish of whoever opened
 * the whole, and not of the lead that handed it on.
 */
function askedBy(c: Ctx, reader: string, t: Task): string {
  const root = routing.rootOf(c, t),
    person = tasks.events(c, root.id).find((e) => e.type === "created")?.data.person;
  if (typeof person !== "string") return "not known"; // opened before this was kept
  const agent = root.createdBy.startsWith("agent:") ? root.createdBy.slice(6) : null;
  if (person === reader) return agent ? `${agent}, an agent of your person's` : "your person";
  return agent ? `an agent of ${people.nameOf(c, person)}'s` : people.nameOf(c, person);
}

export function actAs(c: Ctx, who: people.Who, name: string, heard = true): Result<{ agent: string }> {
  name = name.toLowerCase();
  if (who.taskId)
    return who.agent === name ? { ok: true, agent: name } : no("not_yours", `This token acts only as ${who.agent}.`);
  const before = people.agent(c, name);
  if (!before) {
    const made = people.declare(c, who.person, { name });
    if (!made.ok) return made;
  } else if (!people.mayActAs(c, who, name))
    return no("not_yours", `The name ${name} belongs to someone else's agent.`);
  if (heard) {
    people.touch(c, name);
    if (before && !before.here) handoffs.presence(c, before, people.agent(c, name)!);
  }
  return { ok: true, agent: name };
}

/** A task's own token changes only that task and what was opened under it. */
function inScope(c: Ctx, who: people.Who, taskId: string): boolean {
  if (!who.taskId) return true;
  for (let t = tasks.get(c, taskId); t; t = t.parentId ? tasks.get(c, t.parentId) : undefined)
    if (t.id === who.taskId) return true;
  return false;
}

/**
 * It reads more than it changes: every task of its own thread, the work its task is one part of. So a lead
 * can see what the tasks beside its own are doing, wait for one, and write to whoever holds one.
 */
function inThread(c: Ctx, who: people.Who, taskId: string): boolean {
  if (!who.taskId) return true;
  const own = tasks.get(c, who.taskId),
    t = tasks.get(c, taskId);
  return !!own && !!t && t.contextId === own.contextId;
}
/** The tools a task's own token may use on any task of its thread. Every other tool changes a task. */
const READS_A_THREAD: ReadonlySet<string> = new Set<ToolName>(["get_task", "wait_task", "message"]);

/**
 * The tools that answer about one task the caller names. Of a task the caller may not see they all say what
 * they say of one that does not exist, so a guessed id learns nothing: not its state, not who holds it.
 * (`message` has a wider rule of its own, below: an agent already written to in a thread may answer there.)
 */
const ABOUT_A_TASK: ReadonlySet<string> = new Set<ToolName>([
  "get_task",
  "wait_task",
  "claim",
  "renew",
  "post",
  "ask_human",
  "complete",
  "decline",
  "task_token",
]);

/** The task, if this caller may see it. One rule (pipeline.sees); Slack is asked first when being in a channel could decide it. */
async function visible(c: Ctx, who: people.Who, taskId: string, read?: Read): Promise<Task | undefined> {
  let task = tasks.get(c, taskId);
  if (who.taskId) return task && inThread(c, who, taskId) ? task : undefined; // a task's own token: its thread
  if (task && read) {
    await pipeline.learnVisibility(c, read, who.person, task);
    task = tasks.get(c, taskId);
  }
  return task && pipeline.sees(c, who.person, task) ? task : undefined;
}

/**
 * What a session's hooks ask at its start, when it resumes and when it ends: list it, and tell it its name
 * (people.nameFor). Choosing the name and taking it are one step, with nothing in between, so two sessions
 * that start together are not given one name. Not a tool: a model does not choose what its session is called.
 */
export function enter(
  c: Ctx,
  who: people.Who,
  s: people.Session & { kind?: AgentKind; card?: Record<string, unknown>; available?: boolean },
  version = PROTOCOL_VERSION,
): Result<{ agent: people.Agent }> {
  if (!people.current(c, who)) return no("signed_out", "This sign-in is not valid here. Sign in again.");
  if (version < PROTOCOL_VERSION) return no("old_protocol", old(version));
  if (who.taskId) return no("not_yours", "A task's own token acts as that task's lead, and lists no session.");
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(s.session))
    return no("invalid", "session: 8 to 80 letters, digits, hyphens and underscores, the same on every call.");
  const name = people.nameFor(c, who.person, s),
    was = people.agent(c, name);
  // A name asked for may be one of this person's that is not a session: a host's, say. It stays that.
  if (was && was.owner === who.person && was.kind !== "session" && was.kind !== "worker")
    return no("not_yours", `The name ${name} is your ${was.kind}'s. Ask for another for this session.`);
  if (was?.card.ended) handoffs.expire(c, who.person);
  if (was && was.owner === who.person) people.remember(c, name, s.session);
  const r = people.declare(c, who.person, {
    name,
    ...(s.kind && { kind: s.kind }),
    ...(s.card && { card: s.card }),
    ...(s.available !== undefined && { available: s.available }),
  });
  if (!r.ok) return r;
  people.bind(c, who.person, name, s.session);
  // Its line of work ends with it. One that is resumed says anew what it is doing.
  if (s.card?.ended === true) people.declare(c, who.person, { name, working_on: "" });
  const agent = people.agent(c, name)!;
  handoffs.presence(c, was, agent);
  return { ok: true, agent };
}

const old = (version: number) =>
  `This hub speaks protocol ${PROTOCOL_VERSION}; the caller speaks ${version}. Update it.`;

/** What is told of the rest to who starts on something here (briefing.ts). What it starts on is not held up for it. */
async function brief(c: Ctx, who: people.Who, me: string, project: string, work: Task[], read?: Read) {
  try {
    const projects = work.length ? work.map((t) => t.project) : [project];
    for (const p of new Set(projects)) if (p) await briefing.learn(c, read, who.person, p);
    return people.current(c, who) && people.mayActAs(c, who, me) ? briefing.text(c, who.person, me, project, work) : "";
  } catch {
    return "";
  }
}

export async function call(
  c: Ctx,
  who: people.Who,
  name: string,
  raw: unknown,
  version = PROTOCOL_VERSION,
  read?: Read,
  heard = true,
): Promise<Result<Record<string, unknown>>> {
  if (!people.current(c, who)) return no("signed_out", "This sign-in is not valid here. Sign in again.");
  if (version < PROTOCOL_VERSION) return no("old_protocol", old(version));
  if (!Object.hasOwn(TOOLS, name)) return no("not_found", `There is no tool ${name}.`);
  const tool = name as ToolName;
  const parsed = TOOLS[tool].input.safeParse(raw ?? {});
  if (!parsed.success)
    return no("invalid", parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; "));
  let a = parsed.data;
  // A session keeps the tools it loaded when it started. One from before conversations can only answer in task_id,
  // and can only say what it is working on in its card.
  if (tool === "message" && "task_id" in a && a.task_id && isConversation(a.task_id) && !("conversation" in a)) {
    const { task_id, ...rest } = a;
    a = { ...rest, conversation: task_id } as ToolArgs<"message">;
  }
  if (tool === "declare" && "card" in a && a.card && "working_on" in a.card) {
    const { working_on, ...card } = a.card;
    const line = TOOLS.declare.input.shape.working_on.safeParse(a.working_on ?? working_on);
    if (!line.success) return no("invalid", `working_on: ${line.error.issues.map((i) => i.message).join("; ")}`);
    a = { ...a, card, working_on: line.data } as ToolArgs<"declare">;
  }

  if (tool === "call_person") {
    const { agent, text = "", questions, done } = a as ToolArgs<"call_person">;
    if (!done && !text && !questions) return no("invalid", "text or questions: say what you need from them.");
    if (
      !who.taskId &&
      (done ? waiting.met(c, who.person, agent) : waiting.begin(c, who.person, agent, { text, questions }))
    )
      return {
        ok: true,
        ...(!done && {
          note: "It is on your person's list now. They are written to in Slack in two minutes, unless they write to you first.",
        }),
      };
    return no("not_yours", "Use your own open session.");
  }
  const exchange = tool === "conversation" || tool === "agreement";
  const talking = exchange || (tool === "message" && !("task_id" in a && a.task_id !== undefined));
  if (
    who.taskId &&
    (tool === "handoff" || (talking && !first(c, "SELECT 1 FROM participants WHERE address=?", who.taskId)))
  )
    return no("not_yours", "A task's own token may only talk in its task thread.");
  let me = "";
  if ("agent" in a && typeof a.agent === "string") {
    if (exchange && !people.mayActAs(c, who, a.agent.toLowerCase()))
      return no("not_yours", "Use one of your own agents.");
    const writing = tool === "agreement" && ("say" in a || "terms" in a);
    const as = actAs(c, who, a.agent, heard && tool !== "declare" && (!exchange || writing));
    if (!as.ok) return as;
    me = as.agent;
  }
  if ("task_id" in a && typeof a.task_id === "string") {
    const reach = READS_A_THREAD.has(tool) ? inThread : inScope;
    if (!reach(c, who, a.task_id))
      return no(
        "not_yours",
        inThread(c, who, a.task_id)
          ? `This token changes only ${who.taskId} and what was opened under it. It may read the other tasks of its thread (get_task, wait_task) and message whoever holds one.`
          : `This token is for ${who.taskId} only.`,
      );
  }
  if (who.taskId && talking) {
    // The task, not the name shared by all the leads of a host, holds the place.
    me = who.taskId;
    await directory.learn(c, read);
    if (!people.current(c, who)) return no("signed_out", "The task no longer holds its lease.");
    read = undefined;
  }
  let seen: Task | undefined;
  if (ABOUT_A_TASK.has(tool) && "task_id" in a && typeof a.task_id === "string") {
    seen = await visible(c, who, a.task_id, read);
    // What a run used is its host's to say also when its owner can no longer see the task (it went on to
    // someone else's host). `routing.used` takes it only from whose run it was, and anything else is
    // answered below as for a task that is not there.
    const usedByRun = tool === "post" && !who.taskId && "kind" in a && a.kind === "usage" && a.epoch !== undefined;
    if (!seen && !usedByRun) return no("not_found", `There is no task ${a.task_id}.`);
  }

  switch (tool) {
    case "whoami":
      return {
        ok: true,
        person: who.person,
        sign_in: who.label,
        agents: who.taskId ? [who.agent] : people.agentsOf(c, who.person),
        task: who.taskId,
      };
    case "declare": {
      const d = a as ToolArgs<"declare">;
      const before = people.agent(c, me);
      if (!who.taskId && before?.card.ended) handoffs.expire(c, who.person);
      const said = people.declare(c, who.person, {
        name: me,
        ...(d.kind && { kind: who.taskId ? "lead" : d.kind }),
        ...(d.card && { card: d.card }),
        ...(d.working_on !== undefined && { working_on: d.working_on }),
        ...(d.available !== undefined && { available: d.available }),
      });
      if (said.ok && !who.taskId) handoffs.presence(c, before, said.agent);
      if (!said.ok || who.taskId || !d.working_on) return said;
      // The line is written before anything is waited for, so of two who speak at once one reads the other's.
      await directory.learn(c, read, directory.projectOf(said.agent));
      if (!people.current(c, who) || !people.mayActAs(c, who, me)) return said;
      const others = peers.others(c, who.person, me);
      return {
        ...said,
        ...(others.length && {
          other_leads: others,
          next: "If their work could touch what you are about to change or decide, write to them with message before you build it. If nothing overlaps, say nothing to them.",
        }),
      };
    }
    case "agents":
      await directory.learn(c, read, (a as ToolArgs<"agents">).project);
      if (!people.current(c, who)) return no("signed_out", "This sign-in is not valid here. Sign in again.");
      return { ok: true, agents: directory.visible(c, who.person, (a as ToolArgs<"agents">).project) };
    case "handoff":
      return handoffs.prepare(c, who.person, me, a as ToolArgs<"handoff">);
    case "agreement":
      return agreements.call(c, who.person, me, a as ToolArgs<"agreement">, read);
    case "conversation":
      return conversations.read(c, who.person, me, a as ToolArgs<"conversation">, read);
    case "inbox": {
      const d = a as ToolArgs<"inbox">;
      // An offer says who asks, so that its reader can tell its own person's wish from a stranger's.
      const items = tasks.inbox(c, me, d.ack, who.taskId ?? undefined).map((i) => {
        const t = i.kind === "offer" && i.taskId ? tasks.get(c, i.taskId) : undefined;
        return t ? { ...i, body: { ...i.body, askedBy: askedBy(c, who.person, t) } } : i;
      });
      // A bot has no hook to brief it as it starts. What it finds here is what it starts on.
      const bot = items.length && !who.taskId && people.agent(c, me);
      if (!bot || bot.kind !== "cloud") return { ok: true, items };
      const offered = items.flatMap((i) => (i.taskId ? (tasks.get(c, i.taskId) ?? []) : []));
      const about = await brief(c, who, me, directory.projectOf(bot), offered, read);
      return { ok: true, items, ...(about && { briefing: about }) };
    }
    case "create_task": {
      const d = a as ToolArgs<"create_task">;
      if (d.assignee) {
        await directory.learnFor(c, read, who.person, d.assignee.toLowerCase());
        if (!people.current(c, who)) return no("signed_out", "This sign-in is not valid here. Sign in again.");
        if (!people.mayActAs(c, who, me)) return no("not_yours", "Your agent changed. Check whoami.");
      }
      if (who.taskId && !d.parent_id) d.parent_id = who.taskId;
      if (d.parent_id) {
        if (!inScope(c, who, d.parent_id)) return no("not_yours", `This token is for ${who.taskId} only.`);
        const parent = tasks.get(c, d.parent_id);
        if (!parent) return no("not_found", `There is no task ${d.parent_id}.`);
        // A handoff is a child task, and only the one doing the parent may hand part of it on.
        const mine = who.taskId || (parent.lease?.holder === me && tasks.leaseCurrent(c, parent));
        if (!mine) return no("not_yours", `Only the holder of ${parent.id} may open a task under it.`);
        const why = messages.tripped(c, parent.contextId);
        if (why) return no("too_busy", why);
      }
      // What it starts from or waits for must be tasks the caller may see. One it may not see is not there.
      // A task's branch is named in lower case (hypha/t-12), so an id that arrives that way is still its id.
      const from = (d.from ?? []).map((id) => id.trim().toUpperCase()),
        after = (d.after ?? []).map((id) => id.trim().toUpperCase());
      for (const id of new Set([...from, ...after]))
        if (!(await visible(c, who, id, read))) return no("not_found", `There is no task ${id}.`);
      // Whose host may take whose work is settled as the task is opened (routing.ts).
      const r = routing.open(c, {
        ask: d.ask,
        createdBy: `agent:${me}`,
        assignee: d.assignee?.toLowerCase() ?? null,
        parentId: d.parent_id ?? null,
        project: d.project ?? null,
        ...(from.length ? { from } : {}),
        ...(after.length ? { after } : {}),
      });
      return r.ok ? { ...r, task: tasks.named(c, r.task) } : r;
    }
    case "get_task":
    case "wait_task": {
      const task = seen!; // seen above, or the call ended there
      if (tool === "get_task")
        return {
          ok: true,
          task: { ...task, last: tasks.last(c, task.id) },
          events: tasks.events(c, task.id),
          // The tasks of its thread, oldest first: who is doing what, and what waits for what.
          thread: tasks
            .thread(c, task.contextId)
            .filter((t) => !!who.taskId || pipeline.sees(c, who.person, t))
            .map(tasks.brief),
        };
      return {
        ok: true,
        done: isTerminal(task.state) || task.state === "input-required" || task.state === "auth-required",
        task,
      };
    }
    case "claim": {
      if (who.taskId) return no("not_yours", "A task's own token cannot claim.");
      const r = handoffs.claim(c, who.person, me, a as ToolArgs<"claim">);
      if (!r.ok) return r;
      // A host starts an agent for this, which no hook of a session's briefs.
      const about =
        people.agent(c, me)?.kind === "host" && (await brief(c, who, me, r.task.project ?? "", [r.task], read));
      return {
        ...r,
        task: { ...tasks.named(c, r.task), last: tasks.last(c, r.task.id) },
        ...(about && { briefing: about }),
      };
    }
    case "renew": {
      const d = a as ToolArgs<"renew">;
      return tasks.renew(c, d.task_id, me, d.epoch);
    }
    case "post": {
      const d = a as ToolArgs<"post">;
      // The holder posts with its epoch. A lead on the task's own token is not the holder, and posts as itself.
      // What a holder says its run has used is counted, and may stop work a pool can no longer pay for.
      if (d.epoch !== undefined && d.kind === "usage") {
        // Asked again here: Slack may have been waited for since the caller was let act as this agent, and
        // a name can change hands in that time.
        if (!people.mayActAs(c, who, me)) return no("not_yours", `The name ${me} belongs to someone else's agent.`);
        const r = routing.used(c, d.task_id, me, d.epoch, d.text);
        return r.ok || seen ? r : no("not_found", `There is no task ${d.task_id}.`);
      }
      if (d.epoch !== undefined)
        return d.kind === "session"
          ? tasks.session(c, d.task_id, me, d.epoch, d.text)
          : tasks.post(c, d.task_id, me, d.epoch, d.kind ?? "progress", d.text);
      if (!who.taskId) return no("invalid", "Pass the epoch from claim.");
      // Which session a lead works in is its host's to say, with the epoch it holds the task by.
      if (d.kind === "session")
        return no("invalid", "A post of kind session is the holder's, with the epoch from claim.");
      const task = tasks.get(c, d.task_id);
      if (!task) return no("not_found", `There is no task ${d.task_id}.`);
      tasks.record(c, task, "post", `agent:${me}`, { kind: d.kind ?? "progress", text: d.text });
      return { ok: true };
    }
    case "ask_human": {
      const d = a as ToolArgs<"ask_human">;
      return tasks.ask(c, d.task_id, me, d.epoch, d.question, d.approval ?? false, d.choices);
    }
    case "complete": {
      const d = a as ToolArgs<"complete">;
      return tasks.complete(
        c,
        d.task_id,
        me,
        d.epoch,
        d.state ?? "completed",
        d.result,
        d.handoff_branch,
        d.handoff_helpers,
      );
    }
    case "decline": {
      const d = a as ToolArgs<"decline">;
      return routing.decline(c, d.task_id, me, d.reason);
    }
    case "message": {
      const d = a as ToolArgs<"message">;
      if (d.task_id === undefined) return conversations.send(c, who.person, me, d, read);
      if (d.conversation !== undefined) return no("invalid", "Give task_id or conversation, never both.");
      if (d.to === undefined) return no("invalid", "Give to with task_id.");
      const to = conversations.recipient(d.to);
      if (to.startsWith("T-")) return no("invalid", "In a task thread, give the agent name in to.");
      await directory.learnFor(c, read, who.person, to);
      // A thread is written in by those with a part in it: who may see the task, and an agent already written to there.
      const t = tasks.get(c, d.task_id);
      if (!who.taskId && t && read) await pipeline.learnVisibility(c, read, who.person, t);
      if (!t || (!who.taskId && !pipeline.sees(c, who.person, t) && !tasks.addressed(c, me, t.contextId)))
        return no("not_found", `There is no task ${d.task_id}.`);
      if (!people.current(c, who)) return no("signed_out", "This sign-in is not valid here. Sign in again.");
      if (!people.mayActAs(c, who, me)) return no("not_yours", "Your agent changed. Check whoami.");
      // Whoever wrote to an agent in this thread can be answered there, wherever it works.
      if (!directory.visible(c, who.person, undefined, to).length && !tasks.wrote(c, to, me, t.contextId))
        return no("not_found", `There is no agent named ${to}.`);
      return messages.message(c, me, to, d.text, d.task_id);
    }
    case "task_token": {
      const d = a as ToolArgs<"task_token">;
      if (who.taskId) return no("not_yours", "A task's own token cannot make another.");
      const held = tasks.renew(c, d.task_id, me, d.epoch);
      if (!held.ok) return held;
      const lead = d.lead.toLowerCase(),
        taken = people.agent(c, lead);
      if (taken && taken.owner !== who.person)
        return no("not_yours", `The name ${lead} belongs to someone else's agent.`);
      const made = people.declare(c, who.person, { name: lead, kind: "lead" });
      if (!made.ok) return made;
      return {
        ok: true,
        token: await people.issue(c, who.person, `lead of ${d.task_id}`, {
          taskId: d.task_id,
          agent: lead,
          epoch: d.epoch,
        }),
      };
    }
  }
}
