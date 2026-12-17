// How a harness's sessions take part in Hypha. Everything a session does there is the session core's
// (../../session): the choice a project made, the name, what is said to the hub and what is said to the model.
// A driver holds only what the harness itself decides: how a hook's input arrives, how text reaches the model,
// how an idle session is woken, how its connection to the hub's tools signs in, and what its hooks file looks
// like. A new harness is one file here and a hooks file made from it.
import { claude } from "./claude";
import { codex } from "./codex";

/** What a hook was given, as the core needs it. */
export interface Input {
  /** The harness's own id for the session. Empty: there is none, and the hook does nothing. */
  session: string;
  /** The folder the session works in. */
  cwd: string;
  /** True for a helper inside a session (a subagent): the session has already said who it is. */
  helper: boolean;
  /** After the claim tool: who claimed what, and the hub's answer as the text it sent. Absent when the call failed. */
  claim?: { agent: string; task: string; answer: string };
  /** After the harness loaded a skill: which one, as the harness names it. */
  skill?: string;
}

/** The events a harness's hooks call the core for. */
export const EVENTS = ["declare", "context", "wake", "keep", "end", "skill"] as const;
export type Event = (typeof EVENTS)[number];

/** What came of trying to wake an idle session with what arrived. */
export type Woken =
  /** The session was given the words themselves: they may be acknowledged, and the waiter ends with WOKE. */
  | { shown: true }
  /** The session was only told to look: its next prompt hook shows the words and acknowledges them. */
  | { shown: false; nudged: boolean };

export interface SessionDriver {
  /** What `--harness` names, and what the hub is told the session runs in. */
  name: string;
  /** What a person calls it: "Claude Code on <machine>". */
  title: string;
  /** How a person is told to do each thing in this harness. */
  words: { join: string; link: string; reread: string };
  /** Read a hook's input. The environment is given for what a harness says there. */
  read(event: Event, stdin: string, env: NodeJS.ProcessEnv): Input;
  /** Text for the model, as this harness takes it from the hook of that event: what to write on stdout. */
  say(event: "declare" | "context" | "skill", text: string): string;
  /** Once the session is listed: whatever the harness needs done so that what it launches knows who launched it. */
  started?(mark: { agent: string; sid: string }, env: NodeJS.ProcessEnv): void;
  /** Can an idle session be woken at all here, now? When not, no waiter runs and what arrives waits for the next prompt. */
  wakes(env: NodeJS.ProcessEnv): boolean;
  /**
   * Wake the session with what arrived. `ids` names it; `again` is true when this very batch was the last one
   * this session was nudged about. `current` says whether this waiter is still the session's.
   */
  wake(
    input: Input,
    arrived: { text: string; ids: string; again: boolean },
    current: () => boolean,
    env: NodeJS.ProcessEnv,
  ): Promise<Woken>;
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

// ---------- how a hook finds the program ----------

/**
 * What a session is told when the program its hooks call is not on the machine. One line, and in letters that
 * mean nothing to a shell: it stands inside quotes in the hook's line.
 */
export const NOT_INSTALLED =
  "The Hypha plugin is here but its program, hypha-host, is not, so this session is not in Hypha. Tell the person once: install it (https://hypha.build), then start a new session.";
/** And when the one that is there has no `session` command: a host of 0.4.0 or before, which ends such a call with 2. */
export const TOO_OLD =
  "The hypha-host here is older than the Hypha plugin, so this session is not in Hypha. Tell the person once: run hypha-host update, then start a new session.";

/**
 * The code the program ends with when it has shown an idle session what arrived. A harness that is woken by
 * a hook's code has its hook line turn this into the code it wants (`rewake`). It is not that code itself:
 * the code that wakes Claude Code is 2, and 2 is also what an earlier hypha-host ends any `session` call
 * with, which must wake nothing. For the same reason every hook line ends with 0 whatever the program did: a
 * hook's 2 stops a prompt in both harnesses.
 */
export const WOKE = 3;

const call = (event: string, harness: string) => `hypha-host session ${event} --harness ${harness}`;

/**
 * The hook line for a POSIX shell (`sh -c`: macOS, Linux, and Git's shell on Windows). The program is looked
 * for on PATH and then in the folder its installer puts it in. Only the session's first hook says that the
 * program is missing or too old; the others are silent. `rewake`: the code that wakes this harness.
 */
export function sh(event: string, harness: string, rewake?: number): string {
  const found = "command -v hypha-host >/dev/null 2>&1",
    run = call(event, harness);
  const does =
    event === "declare"
      ? `${found} || { echo '${NOT_INSTALLED}'; exit 0; }; ${run} || echo '${TOO_OLD}'`
      : `${found} && ${run}${rewake === undefined ? "" : `; [ $? = ${WOKE} ] && exit ${rewake}`}`;
  return `PATH="$PATH:$HOME/.local/bin"; ${does}; exit 0`;
}

/**
 * The same for PowerShell on Windows, in what both Windows PowerShell 5.1 and PowerShell 7 read. The program
 * is looked for with Windows's own `where`: PowerShell, asked whether a command exists, goes through every
 * module the machine has before it says no, which is a second or more of every prompt where the program is
 * not installed.
 */
export function powershell(event: string, harness: string, rewake?: number): string {
  const found = "where.exe /q hypha-host; if (-not $LASTEXITCODE)",
    run = call(event, harness);
  const does =
    event === "declare"
      ? `${found} { ${run}; if ($LASTEXITCODE) { '${TOO_OLD}' } } else { '${NOT_INSTALLED}' }`
      : `${found} { ${run}${rewake === undefined ? "" : `; if ($LASTEXITCODE -eq ${WOKE}) { exit ${rewake} }`} }`;
  return `$env:PATH += ";$HOME\\.local\\bin"; ${does}; exit 0`;
}

/**
 * The line a harness runs to be given the headers of its connection to the hub's tools. `arg` is the project's
 * folder as the harness writes it. Claude Code runs this line in a POSIX shell, and on Windows in `cmd`,
 * whatever its hooks run in: so it is written in the little those two share. Each place the program may be is
 * tried in turn (PATH, then where its installer puts it on each system), and the first that answers is the
 * answer. Where none does, because the program is missing or too old, the answer is `{}`: a connection with
 * no sign-in, which is what the machine then has.
 */
export function headers(harness: string, arg: string): string {
  const run = (program: string) => `${program} session headers --harness ${harness} ${arg}`;
  return [
    run("hypha-host"),
    run('"$HOME/.local/bin/hypha-host"'),
    run('"%USERPROFILE%\\.local\\bin\\hypha-host.exe"'),
    "echo {}",
  ].join(" || ");
}

/**
 * One line for a harness that has a single command string and runs it in whichever of the two shells the
 * machine has (Claude Code: `sh`, Git's shell on Windows, or PowerShell where Git for Windows is absent).
 * Each shell reads its own half and takes the other for a comment, and the opening that makes it so runs
 * nothing in either. To a POSIX shell `${none+"} <# "}` is what to put there if a variable named `none` were
 * set, which is nothing; its half follows and ends in `exit`, and what is after the `#` behind that is a
 * comment. To PowerShell `${none+"}` is a variable with an odd name, which is nothing, and `<#` to `#>` is a
 * comment that holds the whole POSIX half.
 *
 * It opened with `echo` once. That is a command to PowerShell, which then goes through its modules for it:
 * some tenths of a second on every hook, and most of a minute where a machine has many modules and Windows
 * PowerShell has not listed them yet.
 */
export const either = (event: string, harness: string, rewake?: number) =>
  `\${none+"} <# "}; ${sh(event, harness, rewake)} #>; ${powershell(event, harness, rewake)}`;
