// One driver for every harness that speaks the Agent Client Protocol (ACP, agentclientprotocol.com): JSON-RPC
// on the agent's own input and output, at the protocol's stable version 1. A harness is a row in the table
// below: the handful of facts the protocol does not carry, each found by trying that harness.
//
// The protocol is a conversation with a process that stays, and a host starts one process a turn (index.ts).
// So a turn's command is the host's own program as a client (acp-turn.ts): it starts the agent, opens the
// session or takes it up again, sends the one prompt, answers what the agent asks, and prints what happened
// as lines this driver reads. The runner, the tether and the page then treat it as any other harness.
//
// What a row says, and nothing else differs between harnesses:
//   - its program and the words that make it speak the protocol;
//   - how it is asked whether it is signed in;
//   - how it takes standing instructions (none takes the protocol's own field for them);
//   - how it is made to work with nobody there;
//   - what it reports of usage, and where;
//   - how a person takes a session up by hand, and how one is deleted.
// Claude Code and Codex have no ACP of their own, only adapters from others, and stay on their own drivers.
// Either could be a row here: nothing below is about the four that are.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HARNESS_PRODUCTS } from "@hypha/protocol";
import { BUILT } from "../version";
import { effortsInHelp, agyList, grokList, kiroList, opencodeList } from "./model-lists";
import type { Driver, ModelList, Setup, Step, Turn, Usage } from "./index";

/** What a turn's client is told, in a file in the task's own folder (never in the harness's). */
export interface Conf {
  agent: string;
  /** The task's work copy. */
  cwd: string;
  /** The file the standing instructions are in. */
  instructions: string;
  /**
   * True when the agent reads them from nowhere this task could put them: they then open the first prompt
   * of every session begun.
   */
  inPrompt: boolean;
  model?: string;
  effort?: string;
  hub: { url: string; tokenEnv: string };
}

/** What a turn used, as the host counts it. `said`: what has no figure there, for the host's log. */
export interface Figures {
  usage?: Usage;
  /** The session's cost so far, where the harness says one. */
  sessionUsd?: number;
  said?: string[];
}

/** What the client saw of a turn that a row may read figures from. */
export interface Seen {
  /** The answer to the prompt, beside why it stopped. */
  answer: Record<string, any>;
  /** Every `session/update` of the turn that was not text or a tool. */
  updates: Record<string, any>[];
}

export interface Agent {
  product: string;
  name: string;
  /** Its program, and the words after it that make it speak the protocol on its own input and output. */
  bin: string;
  speak: string[];
  effortArgs?(level: string): string[];
  /** Asks it whether it is signed in: ends with 0 only when it is. Left out: it works with no sign-in, and is not asked. */
  signedIn?: string[];
  models?: ModelList;
  /**
   * How it takes standing instructions. `env`: a setting in its environment. `session`: a field of its own on
   * the request that opens a session. `file`: only as `AGENTS.md` in the folder it works in.
   */
  instructions: "env" | "session" | "file";
  /** What it is started with beside the host's own environment. */
  env?(c: Conf, env: Record<string, string | undefined>): Record<string, string>;
  /**
   * What goes with the request that opens a session, a new one or one taken up again: its instructions, and
   * what makes it ask nobody. An agent forgets these between processes, so they are sent every time.
   */
  session?(text: string): Record<string, unknown>;
  /** Settings of its own made once a session is open, for the same end. One it refuses is passed over. */
  options?: { configId: string; value: string }[];
  /** Does it say what a session cost in money? */
  cost: boolean;
  figures(seen: Seen): Figures;
  /** What a person types in the task's work folder to take the session up themselves. */
  byHand(session: string): string;
  /** How its owner deletes a session it keeps: the host never does. For the docs and the page. */
  remove: string;
}

const n = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/** The protocol's own token counts, as three of the four give them: what came from cache is beside the input, not in it. */
const standard = (u: Record<string, any> | undefined): Usage | undefined => {
  if (!u || typeof u !== "object") return undefined;
  const input = n(u.inputTokens),
    cached = n(u.cachedReadTokens),
    written = n(u.cachedWriteTokens);
  // Thinking is counted in the output by some and beside it by others; the total settles which.
  const output = Math.max(n(u.outputTokens), n(u.totalTokens) - input - cached - written);
  return { input, cached, written, output };
};

/** How full the context is, where an agent says: one line for the log. */
const context = (updates: Record<string, any>[]): string[] => {
  const last = updates.filter((u) => u.sessionUpdate === "usage_update" && n(u.size) > 0).pop();
  return last ? [`its context holds ${n(last.used)} of ${n(last.size)} tokens`] : [];
};

export const AGENTS: Agent[] = [
  {
    // Tried with 1.18.21. It works with no sign-in on its own free models, so it is not asked for one.
    name: "opencode",
    product: HARNESS_PRODUCTS.opencode,
    bin: "opencode",
    models: { command: ["opencode", "models"], read: opencodeList, open: true },
    speak: ["acp"],
    instructions: "env",
    // Its settings can be given whole in a variable, laid over the owner's own: only the instructions are added.
    env(c, env) {
      let own: Record<string, any> = {};
      try {
        own = JSON.parse(env.OPENCODE_CONFIG_CONTENT ?? "{}");
      } catch {
        // What was there was not settings: the task's own take its place.
      }
      const before = Array.isArray(own.instructions) ? own.instructions : [];
      return { OPENCODE_CONFIG_CONTENT: JSON.stringify({ ...own, instructions: [...before, c.instructions] }) };
    },
    cost: true,
    // Token counts are the turn's own, in the prompt's answer. The cost is the session's so far, in an update.
    figures({ answer, updates }) {
      const usage = standard(answer.usage),
        cost = updates.filter((u) => u.sessionUpdate === "usage_update" && u.cost?.currency === "USD").pop();
      return {
        ...(usage && { usage }),
        ...(cost && { sessionUsd: n(cost.cost.amount) }),
        said: context(updates),
      };
    },
    byHand: (session) => `opencode --session ${session}`,
    remove: "opencode session delete <id>",
  },
  {
    // Tried with 1.6.1.
    name: "antigravity",
    product: HARNESS_PRODUCTS.antigravity,
    bin: "agy",
    models: { command: ["agy", "models"], read: agyList, open: false },
    speak: ["acp"],
    signedIn: ["agy", "login", "--status"],
    instructions: "session",
    session: (text) => ({ _meta: { antigravity: { systemPrompt: { append: text } } } }),
    // Its freest way of working that is a setting. It still asks about tools from outside, and is answered.
    options: [{ configId: "mode", value: "auto" }],
    cost: false,
    figures({ answer, updates }) {
      const usage = standard(answer.usage);
      return { ...(usage && { usage }), said: context(updates) };
    },
    byHand: (session) => `agy --conversation ${session}`,
    remove: "agy conversations clean <id>",
  },
  {
    // Tried with 3.0.0. It counts credits, not tokens or money.
    name: "kiro",
    product: HARNESS_PRODUCTS.kiro,
    bin: "kiro-cli",
    models: {
      command: ["kiro-cli", "chat", "--list-models", "--format", "json"],
      read: kiroList,
      effort: {
        command: ["kiro-cli", "chat", "--help"],
        read: effortsInHelp,
        note: "Kiro also uses the level you pick here as its default for this model outside Hypha.",
      },
      open: false,
    },
    speak: ["acp"],
    effortArgs: (level) => ["--effort", level],
    signedIn: ["kiro-cli", "whoami"],
    instructions: "file",
    // The preset is a list: a single name is taken and ignored.
    session: () => ({ _meta: { kiro: { policyPreset: ["allow-all"] } } }),
    cost: false,
    figures({ updates }) {
      const credits = updates
        .filter((u) => u.sessionUpdate === "session_info_update" && u._meta?.kiro?.kind === "turn_completion")
        .flatMap((u) => (Array.isArray(u._meta.kiro.promptTurnSummaries) ? u._meta.kiro.promptTurnSummaries : []))
        .filter((s: any) => s?.unit === "credit")
        .reduce((sum: number, s: any) => sum + n(s.usage), 0);
      return { said: credits ? [`the turn used ${credits.toFixed(3)} credits`] : [] };
    },
    byHand: (session) => `kiro-cli chat --resume-id ${session}`,
    remove: "kiro-cli chat --delete-session <id>",
  },
  {
    // Tried with 2.0.25.
    name: "grok",
    product: HARNESS_PRODUCTS.grok,
    bin: "grok",
    models: {
      command: ["grok", "models"],
      read: grokList,
      effort: {
        note: "Grok Build lists no effort levels. If the model does not take the level you enter, it uses its own default.",
        inId: /-(minimal|low|medium|high|xhigh|max)(?:-[a-z0-9]+)?$/,
      },
      open: true,
    },
    speak: ["agent", "stdio"],
    // The flag can change the owner's defaults. The overlay lasts only for this process.
    env(c) {
      return c.effort ? { GROK_CONFIG: JSON.stringify({ models: { default_reasoning_effort: c.effort } }) } : {};
    },
    // Asked as JSON, which ends with 1 when nobody is signed in; as text it ends with 0 either way. Not
    // `grok agent status`: that is a prompt to the agent, and begins a session each time it is asked.
    signedIn: ["grok", "whoami", "--format", "json"],
    instructions: "session",
    // Always said: left out, it follows whatever another harness's settings file on the machine says.
    session: (text) => ({ _meta: { rules: text, yoloMode: true } }),
    cost: false,
    // Its counts are in the answer's own extra field, with what came from cache inside the input.
    figures({ answer }) {
      const u = answer._meta?.usage ?? answer._meta;
      if (!u || typeof u !== "object" || !("inputTokens" in u)) return {};
      const cached = n(u.cachedReadTokens);
      return {
        usage: {
          input: Math.max(0, n(u.inputTokens) - cached),
          cached,
          written: n(u.cacheCreationTokens),
          output: n(u.outputTokens),
        },
      };
    },
    byHand: (session) => `grok --resume ${session}`,
    remove: "grok sessions delete <id>",
  },
];

/** The client for a turn: this program again, from the release file or from the checkout. */
const CLIENT = BUILT ? [process.execPath, "acp-turn"] : [process.execPath, join(import.meta.dir, "..", "acp-turn.ts")];

const files = (s: Setup) => ({ conf: join(s.dir, "acp.json"), instructions: join(s.dir, "instructions.md") });

/** The first line of an `AGENTS.md` the host wrote, so that it knows its own file from a project's. */
export const OURS =
  "<!-- Written by Hypha for this task. It is not part of the project and is kept out of commits. -->";

/**
 * Put the standing instructions where an agent that reads them only from the folder it works in will find
 * them: `AGENTS.md` in the task's own copy of the project, kept out of commits by that copy's own exclude
 * file. False when the project has an `AGENTS.md` of its own, which is left as it is.
 */
export function inFolder(cwd: string, text: string): boolean {
  const at = join(cwd, "AGENTS.md");
  try {
    if (existsSync(at) && !readFileSync(at, "utf8").startsWith(OURS)) return false;
    writeFileSync(at, `${OURS}\n\n${text}\n`);
    // The copy is the task's own clone, so this is no file of the owner's checkout.
    const info = join(cwd, ".git", "info"),
      exclude = join(info, "exclude");
    mkdirSync(info, { recursive: true });
    const before = existsSync(exclude) ? readFileSync(exclude, "utf8") : "";
    if (!before.split("\n").includes("/AGENTS.md"))
      appendFileSync(exclude, `${before && !before.endsWith("\n") ? "\n" : ""}/AGENTS.md\n`);
    return true;
  } catch {
    return false;
  }
}

/** The driver a row makes. `client`: the command that is a turn's client, which a test replaces with one that knows its stand-in. */
export function acp(a: Agent, client: string[] = CLIENT): Driver {
  return {
    name: a.name,
    product: a.product,
    bin: a.bin,
    // The client hands on each turn's own figures, whatever the agent counts by.
    reports: { cost: a.cost, running: false },
    ...(a.models && { models: a.models }),
    ...(a.signedIn && { signedIn: a.signedIn }),
    // Not started inside the sandbox yet: each agent needs folders, places and sockets of its own opened
    // there, which were tried on macOS alone.
    open: true,
    folders: () => ({ read: [], write: [] }),
    reach: [],
    tmpEnv: [],
    prepare(s: Setup) {
      const f = files(s);
      mkdirSync(s.dir, { recursive: true });
      writeFileSync(f.instructions, s.instructions);
      const conf: Conf = {
        agent: a.name,
        cwd: s.cwd,
        instructions: f.instructions,
        inPrompt: a.instructions === "file" && !inFolder(s.cwd, s.instructions),
        ...(s.effort && a.models?.effort && { effort: s.effort }),
        ...(s.model && { model: s.model }),
        hub: s.hub,
      };
      writeFileSync(f.conf, JSON.stringify(conf));
      return {};
    },
    turn: (s, prompt, session) => [...client, files(s).conf, prompt, ...(session ? [session] : [])],
    byHand: a.byHand,
    read(line: string, turn: Turn): Step[] {
      let ev: any;
      try {
        ev = JSON.parse(line);
      } catch {
        return [];
      }
      if (!ev || typeof ev !== "object") return [];
      if (ev.t === "session" && typeof ev.id === "string") turn.session = ev.id;
      // What it said last is its message: what came before a tool was on the way there.
      if (ev.t === "message" && typeof ev.text === "string" && ev.text.trim()) turn.text = ev.text;
      if (ev.t === "said" && typeof ev.text === "string") return [{ kind: "said", text: ev.text }];
      if (ev.t === "end") {
        turn.status = "ok";
        if (ev.usage) turn.usage = ev.usage;
        if (typeof ev.costUsd === "number") turn.costUsd = ev.costUsd;
      }
      if (ev.t === "error") {
        turn.status = "error";
        turn.error = String(ev.message ?? "the agent gave no reason");
      }
      return [];
    },
  };
}

export const acpDrivers: Record<string, Driver> = Object.fromEntries(AGENTS.map((a) => [a.name, acp(a)]));
