// How a harness's sessions take part in Hypha. Everything a session does there is the session core's
// (../../session): the choice a project made, the name, what is said to the hub and what is said to the model.
// A driver holds only what the harness itself decides: how a hook's input arrives, how text reaches the model,
// how an idle session is woken, how its connection to the hub's tools signs in, and what its hooks file looks
// like. A new harness is one file here and a hooks file made from it.
import type { Question } from "@hypha/protocol";
import type { Decision } from "./questions";
import { claude } from "./claude";
import { codex } from "./codex";

/** One question that still stands in the terminal. Only the driver can give it an answer. */
export interface Permission {
  question: {
    tool: string;
    input: Record<string, unknown>;
    reason?: string;
    worker?: string;
    automatic: boolean;
    /** It can be answered only where the session runs. The person is still told that it waits. */
    here?: boolean;
    questions?: Question[];
  };
  limit?: number;
  started?: number;
  answer(value: Decision, out: (text: string) => void): boolean;
}

/** What a hook was given, as the core needs it. */
export interface Input {
  /** The harness's own id for the session. Empty: there is none, and the hook does nothing. */
  session: string;
  /** The folder the session works in. */
  cwd: string;
  /** True for a helper inside a session (a subagent): the session has already said who it is. */
  helper: boolean;
  permission?: Permission;
  /** A run with nobody at the terminal never inherits the machine default. */
  headless?: boolean | "unknown";
  /** The run ends with the turn it was started for: nobody is there to be woken after it. */
  once?: boolean;
  /** A prompt names its turn when the harness can steer that particular turn. */
  turn?: string;
  stop?: boolean;
  last?: string;
  /** The prompt this turn answers, where the harness numbers them. */
  prompt?: string;
  /** The harness's own check refused this call and asked nobody: what would have run, and why not. */
  blocked?: { call: string; why: string };
  /** The session starts again only because its context was compacted, perhaps in the middle of a turn. */
  compacted?: boolean;
  /** A person typed this prompt. The harness has prompts of its own too, as when work in the background ends. */
  typed?: boolean;
  /** The prompt came from the waiter steering an existing turn. */
  steering?: boolean;
  /** After the claim tool: who claimed what, and the hub's answer as the text it sent. Absent when the call failed. */
  claim?: { agent: string; task: string; answer: string };
  /** After the harness loaded a skill: which one, as the harness names it. */
  skill?: string;
}

/** The events a harness's hooks call the core for. */
export const EVENTS = [
  "declare",
  "context",
  "wake",
  "rearm",
  "news",
  "keep",
  "end",
  "skill",
  "permission",
  "blocked",
] as const;
export type Event = (typeof EVENTS)[number];

/**
 * A harness as its sessions meet Hypha. A session is open for days, through many updates, and nobody starts it again for
 * one. What it holds from the day it began, and how each part gets newer, is the same for every harness, and a new one
 * is tried for each: "What an open session gets of an update" in docs/implementation.md says what was found.
 */
export interface SessionDriver {
  /** What `--harness` names, and what the hub is told the session runs in. */
  name: string;
  /** What a person calls it: "Claude Code on <machine>". */
  title: string;
  /** How a person is told to do each thing in this harness. */
  words: { link: string; reread: string };
  /** Read a hook's input. The environment is given for what a harness says there. */
  read(event: Event, stdin: string, env: NodeJS.ProcessEnv): Input;
  /** Text for the model, as this harness takes it from the hook of that event: what to write on stdout. */
  say(event: "declare" | "context" | "skill", text: string): string;
  /** Once the session is listed: whatever the harness needs done so that what it launches knows who launched it. */
  started?(mark: { agent: string; sid: string }, env: NodeJS.ProcessEnv): void;
  /** Can an idle session be woken at all here, now? When not, no waiter runs and what arrives waits for the next prompt. */
  wakes(env: NodeJS.ProcessEnv): boolean;
  /**
   * True when this runs in a server that several sessions share: its environment is then that of whichever
   * terminal started the server, and says nothing of this session. "unknown" when the system did not say what
   * runs this (place.ts, `trusted`, says what then counts). `ms`: how long it may take.
   */
  shared?(ms: number): Promise<boolean | "unknown">;
  /** While this turn is active, pass on each question until the harness closes it. */
  listen?(
    input: Input,
    turn: string,
    env: NodeJS.ProcessEnv,
    current: () => boolean,
    stop: AbortSignal,
    offer: (request: Permission, pending: AbortSignal) => Promise<void>,
  ): Promise<void>;
  /** The session as a command outside the hooks can identify it. */
  current(env: NodeJS.ProcessEnv): Pick<Input, "session" | "headless">;
  /** A waiter either shows the words itself or asks for a prompt that will show them. */
  wake:
    | { show(text: string): Promise<void> }
    | {
        nudge(
          input: Input,
          current: () => boolean,
          env: NodeJS.ProcessEnv,
          news?: { turn: string; ready: () => Promise<boolean> },
        ): Promise<boolean>;
      };
  /**
   * How the harness's connection to the hub's tools signs in. `machine`: with this machine's sign-in, which
   * the `headers` action gives it. `own`: with one the harness keeps itself (OAuth), which the core never sees.
   */
  signIn: "machine" | "own";
  /** The hub address the harness's own settings hold, if they hold one, to be told apart from the sign-in's. */
  setting?(env: NodeJS.ProcessEnv): string | undefined;
  /**
   * Where the connection the harness is asking headers for goes, when the harness says: the sign-in is then
   * given only if that is the hub that issued it.
   */
  connectsTo?(env: NodeJS.ProcessEnv): string | undefined;
  /**
   * What a session in this harness is told of Hypha: what the plugin's skill held until 0.7.0. It is the
   * program's now, given by a hook when the skill is loaded where the harness has one for that and printed by
   * `hypha-host session guide` everywhere, so that it changes with the program, which updates itself, and not
   * with the plugin, which an open session cannot load again by itself. `tools`: every tool, apart. `main` is
   * kept under 9,000 characters: Claude Code gives a model a hook's words whole only up to 10,000.
   */
  guide: { main: string; tools?: string };
  /** The hooks file a plugin for this harness ships: each command one call of `hypha-host session`. */
  hooks(): unknown;
  /** The file that gives the harness its connection to the hub's tools, where its plugin ships one. */
  connector?(): unknown;
}

export const SESSION_DRIVERS: Record<string, SessionDriver> = { claude, codex };

export { either, headers, NOT_INSTALLED, powershell, sh, TOO_OLD, WOKE } from "./hook-command";
