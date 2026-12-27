// How a host drives a harness as a task's lead. One process per turn, continued by session id: the one way
// every harness supports with documented commands. A driver only describes: what to put on disk, the command
// for a turn, and how to read the harness's output. The runner starts the command (inside the task's sandbox
// when there is one), so a driver never starts or stops anything itself.
import { acpDrivers } from "./acp";
import { claude } from "./claude";
import { codex } from "./codex";
import { pi } from "./pi";
import { program } from "../tree";

export interface Setup {
  /** The task's work copy. */
  cwd: string;
  /** A folder of this task's own, for what the driver writes: instructions, tool configuration. */
  dir: string;
  /** Standing instructions for the lead, beside whatever the harness and the project already say. */
  instructions: string;
  /** Left out: the harness's own default. */
  model?: string;
  effort?: string;
  /** Its person lets their own work use their browser on this machine. */
  browser?: boolean;
  /** Hypha's tools: the hub's MCP address, and the environment variable that holds the task's own token. */
  hub: { url: string; tokenEnv: string };
}

export interface Usage {
  input: number;
  cached: number;
  written: number;
  output: number;
}

/** What is known of a turn so far. `status` is set when the harness says the turn is over. */
export interface Turn {
  session?: string;
  /** The lead's last message. */
  text: string;
  status?: "ok" | "error";
  error?: string;
  usage?: Usage;
  /** Only from a harness that reports cost. The harness's own estimate, not a bill. */
  costUsd?: number;
}

/**
 * A harness's own folders for one task, where the task can be kept from changing them: it reads them all, the
 * owner's settings and what the harness has kept of the owner's other work, and writes only what is its own.
 * Where the task's session goes is the harness's own rule, which a new release of it may change, so the host
 * tries the rule on each machine before it relies on it (see fit.ts).
 */
export interface Narrow {
  read: string[];
  write: string[];
  /** Single files it may write in a folder it may not otherwise write, each with the names that begin as it does. */
  files: string[];
  /** Where the harness keeps this task's sessions: one file each, `<session>.jsonl`. */
  sessions: string;
}

/**
 * Where a harness keeps a sign-in, for one that can be told to keep it in another folder and so can have more
 * than one account on a machine: an account is a harness and the folder it is signed in from (accounts.ts).
 */
export interface Home {
  /** The harness's own variable that names the folder: its documented way to use another. */
  variable: string;
  /** The folder under the home folder that it uses with the variable unset. It is never named in the variable. */
  folder: string;
  /** Asks the harness whether the folder it is started with is signed in: it ends with 0 only when it is. */
  status: string[];
}

/**
 * Something worth showing while a turn runs. `said`: one line for the host's log, for what a harness reports
 * that has no figure of its own in a turn (how full its context is, credits where it counts no money).
 */
export type Step = { kind: "tools"; missing: string[] } | { kind: "said"; text: string };

export interface ModelList {
  command: string[];
  /** With no separate command the levels come from the model list itself. */
  effort?: {
    command?: string[];
    read?(printed: string): string[] | Record<string, string[]> | null;
    note?: string;
    perModel?: boolean;
    inId?: RegExp;
  };
  /** Null when the harness did not print a readable list. */
  read(printed: string): string[] | null;
  /** A name the list did not mention may still be used. */
  open: boolean;
}

export interface Driver {
  /** The name people see. The short name stays in settings and on the wire. */
  product: string;
  name: string;
  /** The command the harness is started with, looked up on PATH. */
  bin: string;
  /** Left out when the harness has no command to ask for its models and any name may be used. */
  models?: ModelList;
  /** What this harness cannot do is said, not papered over. */
  reports: {
    cost: boolean;
    /** True when each turn's figures are totals for the session so far; false when they are that turn's alone. */
    running: boolean;
  };
  /** Where it keeps a sign-in, and how another folder is named to it. Left out: it has one account, in its default folder. */
  home?: Home;
  /**
   * For a harness with no such folder: asks it whether it is signed in, ending with 0 only when it is. A
   * harness that says it is not is not offered as a lead. Left out too: it is not asked, and is taken as there
   * when it is installed (one that works with no sign-in at all).
   */
  signedIn?: string[];
  /**
   * For a harness whose `signedIn` command ends with 0 whether or not it is ready to work: what that command
   * printed says which. Left out: the way the command ends says it, and nothing it prints is read.
   */
  ready?(printed: string): boolean;
  /**
   * True for a harness Hypha does not start inside the sandbox: it leads its owner's own work where that is
   * outside the sandbox, and nothing else.
   */
  open?: boolean;
  /** True for a harness that has an extension of its own for its person's browser. */
  browser?: boolean;
  /**
   * The harness's own folders under a home folder: its sign-in, settings and sessions. A sandboxed lead needs
   * them. `dir`: the folder of the account the task runs on, when that is not the harness's default folder.
   */
  folders(home: string, dir?: string): { read: string[]; write: string[] };
  /**
   * The same for one task whose work folder is `work`, narrowed to that task. Left out, or null: this harness
   * on this system, or with this work folder, is given all of `folders` as before.
   */
  narrow?(home: string, work: string, dir?: string): Narrow | null;
  /**
   * A command that makes the harness begin a session and needs no answer from anyone, with what it must be
   * started with. The host starts it with no network to see where the session is kept.
   */
  probe?: { command: string[]; env: Record<string, string> };
  /** The places this harness must reach to work at all: its model, its sign-in. */
  reach: string[];
  /**
   * Running on a key instead of a person's sign-in: the secret a host keeps for it, where it is used, and the
   * variable the harness reads it from. Left out: it runs only on its owner's sign-in, so it leads no work of
   * anyone else's and none of a pool's.
   */
  key?: { secret: string; host: string; env: string };
  /** Environment variables this harness keeps its temp files by, beside the usual one. */
  tmpEnv: string[];
  /** Write what a turn needs under `dir`. Returns environment the harness must be started with. */
  prepare(s: Setup): Record<string, string>;
  /** The command for one turn: the first, or another in the session given. */
  turn(s: Setup, prompt: string, session?: string): string[];
  /** What a person types in the task's work folder to take that session up themselves. */
  byHand?(session: string): string;
  /** Read one line of the harness's output into `turn`. */
  read(line: string, turn: Turn): Step[];
}

// A harness that speaks the Agent Client Protocol itself is led by one driver, and is a row in its table
// (acp.ts). One that does not has a driver of its own, on the harness's own commands: Claude Code, Codex, Pi.
const DRIVERS: Record<string, Driver> = { claude, codex, ...acpDrivers, pi };

/** A driver by its harness id, even when its command is not installed. */
export const driverFor = (id: string): Driver | undefined => (Object.hasOwn(DRIVERS, id) ? DRIVERS[id] : undefined);

/** The harnesses this machine can lead with: a driver exists and its command is installed. */
export const installed = (): Driver[] => Object.values(DRIVERS).filter((d) => program(d.bin) !== null);

/** What the page can say about installed harnesses without asking them to start. */
export function harnessFacts(path: string | undefined, version: (harness: string) => string | null) {
  const harnessDetails: Record<string, { product: string; path: string; canConfine: boolean; reportsCost: boolean }> =
      {},
    harnessVersions: Record<string, string> = {};
  for (const d of Object.values(DRIVERS)) {
    if (!program(d.bin, path)) continue;
    const at = Bun.which(d.bin, path === undefined ? {} : { PATH: path });
    if (!at) continue;
    harnessDetails[d.name] = { product: d.product, path: at, canConfine: !d.open, reportsCost: d.reports.cost };
    const v = version(d.name);
    if (v) harnessVersions[d.name] = v;
  }
  return { harnessDetails, harnessVersions };
}
