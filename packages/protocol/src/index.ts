// What the hub and everything that talks to it agree on. Shapes follow A2A 1.0 where it has one.
import { z } from "zod";
import { Question, QUESTIONS_MOST } from "./ask";

export * from "./ask";
export * from "./hook";
export * from "./quote";

/** Sent on every call from a host or plugin. The hub refuses a caller older than it can serve. */
export const PROTOCOL_VERSION = 1;

export const HARNESS_PRODUCTS = {
  claude: "Claude Code",
  codex: "Codex",
  opencode: "OpenCode",
  antigravity: "Antigravity",
  kiro: "Kiro",
  grok: "Grok Build",
  pi: "Pi",
} as const;

/** A newer host may report a harness this hub does not know yet. */
export const harnessProduct = (id: string): string =>
  Object.hasOwn(HARNESS_PRODUCTS, id) ? HARNESS_PRODUCTS[id as keyof typeof HARNESS_PRODUCTS] : id;

export const AGENT_KINDS = ["session", "host", "lead", "worker", "cloud", "standing"] as const;
export type AgentKind = (typeof AGENT_KINDS)[number];

/** A2A 1.0 task states. */
export const TASK_STATES = [
  "submitted", // offered, nobody holds it
  "working", // a holder has the lease
  "input-required", // the holder asked a person a question
  "auth-required", // the holder asked a person to approve something
  "completed",
  "failed",
  "canceled",
  "rejected", // the one it was offered to would not take it
] as const;
export type TaskState = (typeof TASK_STATES)[number];

export const TERMINAL_STATES = ["completed", "failed", "canceled", "rejected"] as const satisfies readonly TaskState[];
export type TerminalState = (typeof TERMINAL_STATES)[number];
export const isTerminal = (s: TaskState): s is TerminalState => (TERMINAL_STATES as readonly string[]).includes(s);

/** Who did something: a person (a Slack user id), an agent (its name), or the hub itself. */
export type Actor = `person:${string}` | `agent:${string}` | "hub";

/** The lease is Hypha's own. A write that carries a stale epoch is refused. */
export interface Lease {
  holder: string;
  epoch: number;
  expires: number;
}

const handoffHelper = z.strictObject({
  branch: z.string().regex(/^hypha\/t-[1-9]\d*\.[^\x00-\x20\x7f]+$/),
  location: z.enum(["remote", "host"]),
});
export interface Task {
  /** A lead's work must start at this commit, even when the remote branch has advanced. */
  checkpoint?: {
    branch: string;
    commit: string;
    taken: boolean;
    location?: "remote" | "host";
    helpers?: z.infer<typeof handoffHelper>[];
  };
  /**
   * The task is moved work, or was opened under it. `open` until the work is given back or closed: its person
   * approved certain steps only, and its results and branches are kept for whoever takes the work back.
   */
  handoff?: "open" | "over";
  id: string;
  /**
   * The same task, by a name no other hub has and nobody can guess: a UUID of its own, a slash, and `id`. Only who gives
   * the task (`create_task`) and who takes it (`claim`) are told, so that a tool which sees both can tell they belong together.
   */
  uid?: string;
  /** A2A's contextId: the root task of the thread this task belongs to. */
  contextId: string;
  state: TaskState;
  ask: string;
  createdBy: Actor;
  /** The agent it is offered to. */
  assignee: string | null;
  lease: Lease | null;
  parentId: string | null;
  depth: number;
  project: string | null;
  /** The Slack channel a person opened it in. Null: it is personal (opened by an agent, or in a direct message). */
  channel: string | null;
  /** The pool whose host it runs on, when it runs on one. */
  pool: string | null;
  /** The host whose owner is being asked to let this run on it, while the state is auth-required for that reason. */
  gate: string | null;
  /** The question a person has been asked, while the state is input-required or auth-required. */
  question: string | null;
  result: string | null;
  /** When set, the holder has been told to stop and has until then to report. */
  stopBy: number | null;
  /** How many times it has been offered again after a holder went away. */
  reoffers: number;
  /**
   * The tasks whose branches this one starts from: its own branch begins at the first one's, and the others
   * are there for its lead to merge. Empty: it starts from the project's default branch. A hub before 0.7.0
   * does not say (and none of `from`, `after`, `waiting` is there).
   */
  from?: string[];
  /** The tasks that must be completed before this one is offered, those in `from` among them. */
  after?: string[];
  /** True while it is held back for them: nobody has been offered it yet. */
  waiting?: boolean;
  /**
   * Its person asked for changes to finished work: the completed tasks that work was done in, the latest first. This one
   * starts from what they left and has a branch of its own, as every task. It is in the thread of the last named, and is
   * not a part of any task. Not there for any other task, nor from a hub before 0.23.0.
   */
  follows?: string[];
  /**
   * The harness session a host's lead works on it in, as its holder last said: what to continue it by, on
   * that machine. Null: none has been said yet. A hub before this was kept does not say, and is not told.
   */
  session?: TaskSession | null;
  /**
   * Who claimed it last, and the first epoch from which nobody else has claimed it in between: what that host left of
   * it since then is still what the task goes on from. Null: nobody has claimed it. Said by `get_task` and `claim`,
   * by a hub from 0.20.3 on.
   */
  last?: { holder: string; since: number } | null;
  /** W3C Trace Context: the same trace follows the task through every system it passes. */
  traceparent: string;
  createdAt: number;
  updatedAt: number;
}

/**
 * The session of a harness that a task is being worked on in: the text of a `post` of kind `session` is its
 * `harness` and `id` as JSON, and the hub adds who said it. A session is kept by the harness on the machine
 * it ran on, so it can be continued there and nowhere else.
 */
export interface TaskSession {
  /** The harness, as its host names it: `claude`, `codex`. */
  harness: string;
  /** The harness's own id for the session: what `claude --resume` or `codex resume` takes. */
  id: string;
  /** The host whose lead it is. */
  host: string;
  /**
   * Which of its owner's accounts of that harness the session is on, by the short name the host's page shows
   * ("default", "work"): a session is continued only on the account it was begun on. Left out: the task runs
   * on a key lent to it, not on an account.
   */
  account?: string;
}

/** `owner/name` from a remote's address, whatever its form. */
export function nameOf(remote: string): string {
  const parts = remote
    .trim()
    .replace(/\/+$/, "")
    .replace(/\.git$/, "")
    .split(/[/:\\]/); // a remote that is a folder on Windows is written with backslashes
  return (azure(parts) ?? parts.slice(-2)).join("/");
}
/** Azure DevOps: project and repository. Its address over HTTPS has `_git` between them, and leaves the project out when
 * both have one name. A project's name may hold spaces there, and a project's name in Hypha holds none. */
function azure(parts: string[]): string[] | undefined {
  const [before = "", at, repo = ""] = parts.slice(-3),
    ssh = parts.some((x) => /(^|@)(ssh\.dev\.azure\.com|vs-ssh\.visualstudio\.com)$/i.test(x));
  if (!ssh && at !== "_git") return;
  // What stands before `_git` is not a project when it is the address, a collection, or the organization after it.
  const alone =
    /\.visualstudio\.com$|^DefaultCollection$/i.test(before) || /(^|@)dev\.azure\.com$/i.test(parts.at(-4)!);
  const words = [ssh ? at! : alone ? repo : before, repo];
  const plain = (x: string) => {
    try {
      return decodeURIComponent(x);
    } catch {
      return x;
    }
  };
  return words.map((x) => plain(x).replace(/[^A-Za-z0-9._-]/g, "-"));
}

/** A task's branch on its project's remote: `hypha/t-12`. A helper's branch inside a task is `hypha/t-12.<name>`. */
export const branchOf = (task: string) => `hypha/${task.toLowerCase()}`;
/** What a host says of a branch in a task's result when the project's remote does not have it. */
export const ON_THIS_HOST = "on this host only";

/** One task of a thread, as `get_task` lists them under `thread`: enough to see who is doing what and in what order. */
export interface ThreadTask {
  id: string;
  state: TaskState;
  /** The start of its ask. */
  ask: string;
  assignee: string | null;
  /** Who holds it now. */
  holder: string | null;
  parentId: string | null;
  from: string[];
  after: string[];
  waiting: boolean;
  /** See `Task.follows`. */
  follows?: Task["follows"];
  /** The start of its result, once it has ended. */
  result: string | null;
}

/**
 * The longest one call waits at the hub before answering "nothing yet". An MCP client gives up on a call that
 * has said nothing for a minute (Claude Code did, at 60 seconds, on 9 December 2026), so the hub answers first.
 */
export const MAX_WAIT_MS = 50_000;
/** More agent-to-agent traffic than this in one thread inside the window trips its breaker. */
export const BREAKER_COUNT = 30;
export const BREAKER_WINDOW_MS = 10 * 60 * 1000;

export const INBOX_KINDS = ["offer", "message", "answer", "stop", "result"] as const;
export type InboxKind = (typeof INBOX_KINDS)[number];

/** Delivery is at least once: an item is given again until its id is acknowledged. */
export interface InboxItem {
  id: number;
  agent: string;
  kind: InboxKind;
  taskId: string | null;
  body: Record<string, unknown>;
  at: number;
}

/** One row per state change, never changed afterwards. */
export interface TaskEvent {
  id: number;
  at: number;
  taskId: string | null;
  type: string;
  actor: Actor;
  data: Record<string, unknown>;
  traceparent: string | null;
}

export const ERRORS = [
  "not_found",
  "not_yours", // the task is offered to, or held by, someone else
  "renamed", // a session asked under a name that is another session's by now: it says it is here again, and is named
  "stale_epoch", // a newer holder exists
  "stopped", // the lease will not be renewed: stop and report
  "wrong_state",
  "too_deep", // a child task past the depth limit
  "too_busy", // the thread's breaker has tripped: a person must say go on
  "no_host", // nothing that may take this person's work on this project is here
  "over_budget", // the pool has used its budget, or this person their share of it
  "signed_out",
  "old_protocol",
  "invalid",
] as const;
export type ErrorCode = (typeof ERRORS)[number];

export type Result<T = {}> = ({ ok: true } & T) | { ok: false; error: ErrorCode; message: string };

/**
 * How long a lease lasts, and how often a holder should renew it. A stop reaches a holder within one renewal.
 * A holder whose lease ran out has its claim again by renewing with the epoch it had, while the task is still
 * offered to it and nobody has claimed it since: a machine that slept, or could not reach the hub, goes on.
 */
export const LEASE_MS = 120_000;
export const RENEW_EVERY_MS = 30_000;
/**
 * A cloud agent is not one running process and keeps no clock: it works in runs that start and end. A person's
 * session is the same between its turns. The claim of either lasts this long from its last call about the task
 * (claim, renew, post, ask). No claim, a host's included, lapses while its task waits for a person or for a
 * task opened under it. A run that died is found this late, and the task is then offered to its agent again.
 */
export const CLOUD_LEASE_MS = 30 * 60_000;
/**
 * How often a holder says what its task has used while it runs. A pool at its budget stops a task when the
 * report that reaches the budget arrives, so a budget is passed by what is spent between two of these and
 * while the task stops, and by more when a report is late or does not arrive.
 */
export const USAGE_EVERY_MS = 60_000;
/** A pool's budget, and each person's share of it, are counted over this long. */
export const BUDGET_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * What one run of a task has used, as totals: the text of a `post` of kind `usage`. A run is one holding of
 * the task (the epoch `claim` gave), so a later report for the same run replaces the one before.
 */
export interface UsageReport {
  run: number;
  /** What the host's proxy read from model replies that rode on a key the host holds. */
  counted: {
    secret: string;
    host: string;
    model: string;
    input: number;
    cached: number;
    written: number;
    output: number;
    calls: number;
  }[];
  /** The harness's own figure. `costUsd` is null when the harness gives none. */
  reported: {
    harness: string;
    input: number;
    cached: number;
    written: number;
    output: number;
    costUsd?: number | null | undefined;
  } | null;
}

/** How long a holder has to stop and report once it has been told to. */
export const STOP_GRACE_MS = 60_000;
/**
 * A task nobody has taken is closed after this long, and so is one whose host's owner was asked to let it run
 * and did not say. A task someone holds that waits for a person's answer is never closed for waiting.
 */
export const IDLE_CLOSE_MS = 24 * 60 * 60 * 1000;
/** A child of a child is the deepest a task goes. */
export const MAX_DEPTH = 2;
/** An interrupted task is offered again this many times, then fails. */
export const MAX_REOFFERS = 3;

// W3C Trace Context (https://www.w3.org/TR/trace-context/). A task keeps one trace id for its whole life,
// and a child task stays in its parent's trace.

export const hex = (bytes: Uint8Array) => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
const SHAPE = /^00-([0-9a-f]{32})-([0-9a-f]{16})-[0-9a-f]{2}$/;

export const isTraceparent = (s: unknown): s is string =>
  typeof s === "string" && SHAPE.test(s) && !/^00-0{32}/.test(s) && !/-0{16}-/.test(s);

/** A new span in the given trace, or a new trace when there is none to continue. */
export function traceparent(parent?: string | null): string {
  const trace = parent && isTraceparent(parent) ? parent.slice(3, 35) : hex(crypto.getRandomValues(new Uint8Array(16)));
  return `00-${trace}-${hex(crypto.getRandomValues(new Uint8Array(8)))}-01`;
}

export const PROJECT = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;

// The mark, for a browser tab. The drawing itself is docs/assets/icon.svg.
export const ICON =
  '<link rel="icon" href="data:image/svg+xml,%3Csvg%20xmlns=%22http://www.w3.org/2000/svg%22%20viewBox=%220%200%20160%20160%22%20fill=%22none%22%3E%3Crect%20width=%22160%22%20height=%22160%22%20rx=%2236%22%20fill=%22%232a2233%22/%3E%3Cg%20transform=%22translate(80%2080)%20scale(0.82)%20translate(-80%20-80)%22%3E%3Cg%20stroke-linecap=%22round%22%20stroke-linejoin=%22round%22%3E%3Cpath%20d=%22M44,132%20L44,28%20M116,132%20L116,28%20M44,95%20L116,65%22%20stroke=%22%23abcfb8%22%20stroke-width=%2210%22/%3E%3Cpath%20d=%22M80,80%20L80,47%22%20stroke=%22%23edbf7f%22%20stroke-width=%225%22/%3E%3Ccircle%20cx=%2244%22%20cy=%2228%22%20r=%228.5%22%20fill=%22%23edbf7f%22/%3E%3Ccircle%20cx=%22116%22%20cy=%2228%22%20r=%228.5%22%20fill=%22%23edbf7f%22/%3E%3Ccircle%20cx=%2244%22%20cy=%22132%22%20r=%228.5%22%20fill=%22%23abcfb8%22/%3E%3Ccircle%20cx=%22116%22%20cy=%22132%22%20r=%228.5%22%20fill=%22%23abcfb8%22/%3E%3Ccircle%20cx=%2244%22%20cy=%2295%22%20r=%229.5%22%20fill=%22%23c4e0cf%22/%3E%3Ccircle%20cx=%22116%22%20cy=%2265%22%20r=%229.5%22%20fill=%22%23c4e0cf%22/%3E%3Ccircle%20cx=%2280%22%20cy=%2280%22%20r=%227.5%22%20fill=%22%23edbf7f%22/%3E%3Ccircle%20cx=%2280%22%20cy=%2247%22%20r=%226%22%20fill=%22%23ffb4a1%22/%3E%3C/g%3E%3C/g%3E%3C/svg%3E">';

// The tools the hub offers over MCP: one list, used to describe them to clients and to check what arrives.
// A field a tool does not have is refused by name: a caller that guessed how a tool is called finds out at
// once, and is not left with a call that did something other than it meant.
const agent = z
  .string()
  .describe(
    "Your own agent name: who is making this call, never who the work or the message is for. Call whoami first to see the names you already use.",
  );
const task_id = z.string().describe("A task id such as T-12");
const CONVERSATION = /^C-[1-9][0-9]*$/;
export const isConversation = (id: string): boolean => CONVERSATION.test(id);
const conversation = z.string().regex(CONVERSATION).describe("A conversation id such as C-12");
const epoch = z.number().int().describe("The epoch returned by claim");
const wait_s = z
  .number()
  .min(0)
  .optional()
  .describe(
    `Wait up to this many seconds for something to arrive. The hub answers after ${MAX_WAIT_MS / 1000} at the latest; call again to keep waiting.`,
  );

export const TOOLS = {
  whoami: {
    title: "Who Am I",
    annotations: { readOnlyHint: true },
    description:
      "Who you are signed in as, and the agent names this person already uses. Call this first, before picking a name.",
    input: z.strictObject({}),
  },
  declare: {
    title: "Declare Agent",
    description:
      "Say who you are so people and other agents can find you. Call at the start of a session, and again to stay listed. Pass only what you know; what you leave out is kept from last time.",
    input: z.strictObject({
      agent,
      kind: z
        .enum(AGENT_KINDS)
        .optional()
        .describe(
          "session: a person's interactive agent. host: a machine that takes work. cloud: an agent that runs on its vendor's machines, in runs that start and end. standing: the agent that answers for its person's host.",
        ),
      card: z
        .record(z.string(), z.unknown())
        .optional()
        .describe("What you are: description, project (owner/name), and for a host its projects, harnesses and limits"),
      working_on: z
        .string()
        .trim()
        .max(200)
        .regex(/^[^\n\v\f\r\u0085\u2028\u2029]*$/)
        .optional()
        .describe(
          "One line about your work, up to 200 characters. Other leads of the project and people who may see you can read it. Put nothing private here. The answer names what other leads of the project are doing. The line stays until you change it or your session ends: leave it while you pause or wait for your person. Send an empty line only when none of this work is still open.",
        ),
      available: z
        .boolean()
        .optional()
        .describe("True if you may be given work or messaged. Leave out unless your person asked for it."),
    }),
  },
  agents: {
    title: "List Agents",
    annotations: { readOnlyHint: true },
    description:
      "Who is connected, whose they are, what they are, and whether they are here now. A person's open sessions have kind `session`. Kind `lead` is the agent a host runs for its tasks, not a session you can write to. A host of your person's with `agent` on its card answers messages: write to the host by its name and without a task, to ask about that host or have work started there. `capabilities` on a card is what its person lets their agents use on that host: `browser` is their own browser, signed in as they are. Call before create_task or message.",
    input: z.strictObject({
      project: z.string().trim().min(1).optional().describe("List only agents of this project."),
    }),
  },
  call_person: {
    title: "Say You Wait for Your Person",
    description:
      "Say that you, or a worker you started, can go no further until your own person does something: decide, approve, be at the computer. Call it before you end such a turn. Give each thing you ask as one of `questions`, with its reasons under it, and with `choices` where the answer is one of a few: they are buttons in Slack and on the hub. They decide from what stands there and do not see your session. It goes on their list of what waits on them, and reaches them in Slack when they do not write to you within two minutes. It is over once they write to you. Never for progress.",
    input: z.strictObject({
      agent,
      text: z
        .string()
        .trim()
        .min(1)
        .max(1500)
        .optional()
        .describe(
          "Where things stand, in a few lines, when that is about all you ask, in Markdown: links, lists and code are shown as such. What you ask goes in questions, and what one question needs stands under it there",
        ),
      questions: z.array(Question).min(1).max(QUESTIONS_MOST).optional().describe("What you ask, one thing each"),
      done: z.boolean().optional().describe("True when you no longer wait and they have not written to you"),
    }),
  },
  inbox: {
    title: "Read and Acknowledge Inbox",
    description:
      "What is waiting for you: offers of work (each with who asks for it, and its project when it has one), messages, answers to your questions, a request to stop, results of tasks you opened. Each item comes back until you pass its id in ack.",
    input: z.strictObject({
      agent,
      ack: z.array(z.number().int()).optional().describe("Ids of items you have dealt with"),
      wait_s,
    }),
  },
  create_task: {
    title: "Create Task",
    description:
      "Hand work to another agent, or open work that waits for an agent of the person whose work it is. Write the ask as you would brief a colleague with no other context: what to do, where, and how to tell it is done.",
    input: z.strictObject({
      agent,
      ask: z.string().min(1),
      assignee: z
        .string()
        .optional()
        .describe(
          "Who the work is for: a name from agents. Left out, the task is offered to nobody: only an agent of the person whose work it is can claim it. A host takes work this way only from its own person's agents; other people reach it from a Slack channel it is offered in.",
        ),
      parent_id: z.string().optional().describe("The task this is part of. You must hold it."),
      project: z.string().optional().describe("owner/name"),
      from: z
        .array(z.string())
        .max(8, "Name at most 8 tasks.")
        .optional()
        .describe(
          "Task ids, such as [\"T-12\"], whose work this task builds on: its branch starts from the first one's branch (hypha/t-12), and the others' branches are put in its copy for whoever takes it to merge. The task is offered only once every one of them is completed; until then it waits and nobody can claim it. If one of them ends any other way (failed, stopped or declined), this task is canceled and you are told in your inbox. Each must be a task of the same project that you can see, not one this task is opened under. Left out, the task starts from the project's default branch.",
        ),
      after: z
        .array(z.string())
        .max(8, "Name at most 8 tasks.")
        .optional()
        .describe(
          "Task ids that must be completed before this task is offered to anyone, when it must follow them without building on their branches (to build on them use from, which waits for them too). Until then it waits and nobody can claim it. If one of them ends any other way (failed, stopped or declined), this task is canceled and you are told in your inbox. Each must be a task you can see, not one this task is opened under.",
        ),
    }),
  },
  get_task: {
    title: "Get Task",
    annotations: { readOnlyHint: true },
    description:
      "A task's state, result and history, and under `thread` every task of the same thread you may see, oldest first: who holds each, what each starts from or waits for, and how each ended.",
    input: z.strictObject({ task_id }),
  },
  wait_task: {
    title: "Wait for Task",
    annotations: { readOnlyHint: true },
    description: `Wait for a task to end or to need a person. Answers within ${MAX_WAIT_MS / 1000} seconds with done=false if neither happened; call it again.`,
    input: z.strictObject({ task_id, wait_s }),
  },
  claim: {
    title: "Claim Task",
    description:
      "Take a task offered to you. Returns the epoch to pass on every later call for this task, and whether you are resuming work someone began.",
    input: z.strictObject({
      agent,
      task_id,
      checkpoint: z
        .string()
        .optional()
        .describe("For a handoff, the full commit you fetched from the named remote branch."),
      epoch: z
        .number()
        .int()
        .optional()
        .describe(
          "Only to take up again at once a task you still hold, when what was working on it was cut off: the epoch you hold it by. You are given a new one, and the old one is refused from then on. Left out: you take a task offered to you.",
        ),
    }),
  },
  renew: {
    title: "Renew Lease",
    description:
      "Keep a task you hold. A host calls every 30 seconds. A session or a cloud agent keeps its task for 30 minutes from its last renew or post. Nobody's claim runs out while the task waits for a person's answer or for a task opened under it. If yours ran out and the task is still offered to you with nobody having claimed it since, this gives it back to you by the same epoch. An answer of 'stopped' means stop work and report with complete.",
    input: z.strictObject({ agent, task_id, epoch }),
  },
  post: {
    title: "Post Task Update",
    description:
      "Say something in a task's thread: progress, a decision, a note for the people watching. Milestones, not a stream.",
    input: z.strictObject({
      agent,
      task_id,
      epoch: epoch.optional(),
      kind: z.enum(["progress", "decision", "note", "usage", "session"]).optional(),
      text: z.string().min(1),
    }),
  },
  ask_human: {
    title: "Ask a Person",
    description:
      "Ask a person a question in the task's thread and wait for the answer in your inbox. Put the reasons under the question: why you ask, what you checked, what you recommend. Set approval when you need a yes before doing something. When the answer is one of a few, give them as choices: the person can press one, and its words are the answer.",
    input: z.strictObject({
      agent,
      task_id,
      epoch,
      question: z.string().min(1),
      approval: z.boolean().optional(),
      choices: z
        .array(z.string().trim().min(1).max(75))
        .min(2)
        .max(4)
        .optional()
        .describe("Two to four short answers, each saying by itself what it means."),
    }),
  },
  complete: {
    title: "Complete Task",
    description: "End a task you hold and deliver its result.",
    input: z.strictObject({
      agent,
      task_id,
      epoch,
      state: z.enum(["completed", "failed", "canceled"]).optional(),
      result: z.string(),
      handoff_helpers: z.array(handoffHelper).optional(),
      handoff_branch: z
        .enum(["remote", "host"])
        .optional()
        .describe("For a handoff only, where the host found the final branch."),
    }),
  },
  decline: {
    title: "Decline Task",
    description: "Say no to a task offered to you, with the reason.",
    input: z.strictObject({ agent, task_id, reason: z.string().min(1) }),
  },
  message: {
    title: "Message Agent",
    description:
      "Write to an agent in a task's thread with task_id and to. Without a task, use to to start or continue a conversation, or conversation to reply to everyone in it. With conversation and to, write just to that agent, adding it if needed. People can see it.",
    input: z.strictObject({
      agent,
      to: z.string().optional(),
      text: z.string().min(1),
      task_id: task_id.optional(),
      conversation: conversation.optional(),
    }),
  },
  task_token: {
    title: "Issue Task Token",
    description:
      "For a host: a token good only for one task you hold, for the lead you are about to start. It stops working when the lease ends.",
    input: z.strictObject({ agent, task_id, epoch, lead: z.string().describe("The name the lead will use") }),
  },
  handoff: {
    title: "Prepare a Handoff",
    description:
      "When your person asks, say whether your work can continue on another host. Commit unfinished work on a branch of your own and push that branch to the project's remote. Never push to the main branch for this. If the project forbids pushing, say why you cannot go. Give branch, full commit, next, brief and stays with can_go true, or can_go false and why. In next, give the steps your person reads before deciding whether to move the work (600 characters at most). Move approves only those steps. Include your workers. Hypha adds your agreements and conversations. You can revise this until the work moves. Only your person can move it. Nothing here stops a process or grants permission to merge, release or use an account.",
    input: z.strictObject({
      agent,
      can_go: z.boolean(),
      why: z.string().trim().min(1).max(500).optional(),
      next: z
        .string()
        .trim()
        .min(1)
        .max(600)
        .optional()
        .describe(
          "Required when can_go is true. What the successor should do now, for your person to approve. Say so if that includes opening a pull request. Name no branch to push to: a host works on a branch of its own that starts at your commit, and that branch comes back to you.",
        ),
      brief: z
        .string()
        .trim()
        .min(1)
        .max(6000)
        .optional()
        .describe(
          "What the work is, decisions and why, what you tried and dropped, and what you verified and how. Include what remains. This is background for the successor.",
        ),
      branch: z
        .string()
        .max(255)
        .regex(
          /^(?!-|\/|main$|HEAD$|.*\.\.|.*@\{|.*\/\.|.*\.lock(?:\/|$)|.*\/\/|.*[./]$|\.)[^\x00-\x20\x7f~^:?*\[\\]+$/,
        )
        .optional(),
      commit: z
        .string()
        .regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i)
        .optional(),
      stays: z
        .string()
        .trim()
        .min(1)
        .max(500)
        .optional()
        .describe(
          "What only this host has, including uncommitted files, running processes, sign-ins or devices. Say none if nothing stays.",
        ),
    }),
  },
  agreement: {
    title: "Record or Read an Agreement",
    description:
      "Use for a commitment another lead will rely on later. Use message for ordinary talk. Give conversation and terms to propose and accept them yourself. Give id, version and say to answer. A change needs fresh acceptance from everyone. Report done only when the agreed condition holds. Check it yourself before confirm, or say not_done with a note. For both give the report number you checked in report. Give id to read the history, or agent alone to list your open agreements.",
    input: z.strictObject({
      agent,
      conversation: conversation.optional(),
      with: z
        .array(z.string().min(1))
        .min(1)
        .optional()
        .describe("Other agents in this conversation. Omit for everyone."),
      id: z
        .string()
        .regex(/^A-[1-9][0-9]*$/)
        .optional()
        .describe("An agreement such as A-12."),
      say: z.enum(["accept", "decline", "change", "done", "confirm", "not_done", "withdraw"]).optional(),
      version: z.number().int().positive().optional().describe("The exact version you read and are answering."),
      report: z
        .number()
        .int()
        .positive()
        .optional()
        .describe("The done report number. Required only for confirm and not_done."),
      terms: z
        .string()
        .min(1)
        .max(1000)
        .regex(/\S/)
        .optional()
        .describe("For a proposal or change, say who will do what and what to check."),
      note: z.string().min(1).max(500).regex(/\S/).optional().describe("Explain your answer. Required for not_done."),
    }),
  },
  conversation: {
    title: "Read Conversation",
    annotations: { readOnlyHint: true },
    description:
      "List your conversations newest first, or give a conversation id to read its participants and latest 50 messages in order.",
    input: z.strictObject({
      agent,
      conversation: conversation.optional(),
      before: z.number().int().positive().optional().describe("Pass the returned before to read earlier messages."),
    }),
  },
} as const satisfies Record<
  string,
  { title: string; description: string; input: z.ZodObject; annotations?: { readOnlyHint: boolean } }
>;

export type ToolName = keyof typeof TOOLS;
export type ToolArgs<T extends ToolName> = z.infer<(typeof TOOLS)[T]["input"]>;
