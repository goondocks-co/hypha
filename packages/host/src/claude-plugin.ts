// Keeping Hypha's plugin in Claude Code current with the program. Claude Code updates the plugins of a
// marketplace a person added only where they turned that on, so a release that changes the plugin's hooks
// would wait until somebody typed two commands. The updater (auto.ts) does it with those two commands,
// after the program is the newest.
//
// Only the plugin `hypha@hypha` that is already there for the person (user scope) and turned on, only from
// the marketplace in Hypha's own repository on GitHub, and never to a release later than this program: a
// plugin needs a hypha-host of its own release or a later one. That repository's marketplace names a
// release's tag, and the plugin at a tag has the tag's version; of another's nothing of the kind is known,
// so it is left as it is. No file of Claude Code's is written here, and no flag that
// accepts something for the person is ever passed: where Claude Code wants a confirmation, the plugin stays
// as it is and the person is told what to type. Only Claude Code's default settings folder is looked after: a
// second one, named by CLAUDE_CONFIG_DIR, is its owner's to update. Codex is not done this way: a changed hook there has to be
// reviewed by the person, so an update by itself could turn Hypha's hooks off.
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { unattendedIn } from "./git";
import { endFamily, program } from "./tree";
import { isRelease, newer, REPO } from "./update";

const ID = "hypha@hypha";
const MARKETPLACE = "hypha";
/** Hypha's repository as a git marketplace's address, over https or ssh. */
const ADDRESS = new RegExp(
  `^(https://github\\.com/|ssh://git@github\\.com/|git@github\\.com:)${REPO}(\\.git)?/?$`,
  "i",
);
const REFRESH = "claude plugin marketplace update hypha";
const UPDATE = "claude plugin update hypha@hypha --scope user";
/** What the folder Claude Code is run in is called, before the number of the process that made it. */
const FOLDER = "hypha-claude-";
/** A list is answered from files here; a refresh clones a repository. */
const LIMITS = { ask: 30_000, change: 180_000 };
/** More than any list of plugins is. */
const MOST = 4_000_000;

export interface Plugin {
  /**
   * "failed": it should have been updated and was not. "ahead": it is now later than this program. The line
   * of either says what to type.
   */
  state: "current" | "updated" | "left" | "failed" | "ahead";
  /** One line for a person, starting "Claude Code plugin:". */
  line: string;
}

export interface Look {
  /** The release this machine's program is now. */
  program: string;
  /** The newest stable release the program is not behind, which is what a marketplace gives. */
  release?: string;
  env: Record<string, string | undefined>;
  /** Time limits in milliseconds. A test gives shorter ones. */
  limits?: { ask: number; change: number };
}

interface Ran {
  ok: boolean;
  /** True when it was ended at its time limit. */
  late: boolean;
  out: string;
  /** Everything it printed, for why it failed. */
  said: string;
}

/** Gather what a stream says without waiting for it to close: what a command started may hold it open. */
function gather(stream: ReadableStream<Uint8Array>) {
  let text = "";
  const decoder = new TextDecoder();
  const done = (async () => {
    for await (const chunk of stream) if (text.length < MOST) text += decoder.decode(chunk, { stream: true });
  })().catch(() => {});
  return { done, text: () => text };
}

/** Run a command with nothing to read and a time limit; at the limit it and what it started are ended. */
async function run(argv: string[], cwd: string, env: Look["env"], ms: number): Promise<Ran> {
  let timer: ReturnType<typeof setTimeout> | undefined,
    grace: ReturnType<typeof setTimeout> | undefined,
    late = false;
  try {
    const p = Bun.spawn(argv, {
      cwd,
      env,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    });
    const out = gather(p.stdout),
      err = gather(p.stderr);
    const code = await Promise.race([
      p.exited,
      new Promise<null>((r) => {
        timer = setTimeout(() => {
          late = true;
          try {
            endFamily(p.pid);
          } catch {
            // gone already
          }
          r(null);
        }, ms);
      }),
    ]);
    // It has ended: its number may be another process's by the time the limit is reached.
    clearTimeout(timer);
    await Promise.race([Promise.all([out.done, err.done]), new Promise((r) => (grace = setTimeout(r, 1000)))]);
    return { ok: !late && code === 0, late, out: out.text(), said: `${out.text()}\n${err.text()}` };
  } catch (e) {
    return { ok: false, late, out: "", said: String((e as Error)?.message ?? e) };
  } finally {
    clearTimeout(timer);
    clearTimeout(grace);
  }
}

/** Why a command failed, short: the last line that says it did (else its last line), without the mark before it. */
function why(r: Ran, ms: number): string {
  if (r.late) return `it did not finish in ${Math.round(ms / 1000)} seconds`;
  const lines = r.said
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const line = lines.findLast((l) => /✘|\bfail|\berror\b/i.test(l)) ?? lines.at(-1) ?? "it said nothing";
  return line
    .replace(/^[^\p{L}\p{N}"'(]+/u, "")
    .slice(0, 200)
    .replace(/[.\s]+$/, "");
}

/** Claude Code asks before it runs a command a marketplace declares; run by itself it stops and names the flag. */
const wantsConfirmation = (said: string): boolean => /--yes\b|(^|[\s/])-y\b|--accept-command/.test(said);

/** The array a `--json` list printed. Null: it printed no such thing. */
function listed(r: Ran): Record<string, unknown>[] | null {
  if (!r.ok) return null;
  try {
    const v = JSON.parse(r.out) as unknown;
    return Array.isArray(v) ? v.filter((e) => e && typeof e === "object") : null;
  } catch {
    return null;
  }
}

/** The release a marketplace's own file gives the plugin from (its tag). Null: it names none. */
function offered(location: string): string | null {
  try {
    const file = statSync(location).isFile() ? location : join(location, ".claude-plugin", "marketplace.json");
    const list = JSON.parse(readFileSync(file, "utf8")) as {
      plugins?: { name?: string; source?: { ref?: unknown } }[];
    };
    const ref = list.plugins?.find((p) => p?.name === MARKETPLACE)?.source?.ref;
    return typeof ref === "string" && isRelease(ref) ? ref.replace(/^v/, "") : null;
  } catch {
    return null;
  }
}

const say = (state: Plugin["state"], text: string): Plugin => ({ state, line: `Claude Code plugin: ${text}` });

/** What a shell or a session is shown: nothing when it uses another settings folder, which this is not about. */
export const lineFor = (plugin: Plugin | null | undefined, env: Look["env"]): string | null =>
  (!env.CLAUDE_CONFIG_DIR && plugin?.line) || null;

/** What a person who typed the update is told: what was just done is said wherever they typed it. */
export const resultFor = (plugin: Plugin | null | undefined, env: Look["env"]): string | null =>
  plugin && env.CLAUDE_CONFIG_DIR
    ? `${plugin.line}\nThat is the plugin in Claude Code's default settings folder. CLAUDE_CONFIG_DIR names another one here: unset it before you type a command for the default one.`
    : (plugin?.line ?? null);

/** The checkout a folder lies in: the nearest folder above it that holds `.git`. Null: it lies in none. */
function checkout(folder: string): string | null {
  for (let at = realpathSync(folder); at !== dirname(at);) if (existsSync(join((at = dirname(at)), ".git"))) return at;
  return null;
}

/** Is the marketplace Claude Code lists under our name the one in Hypha's own repository? */
const hyphas = (m: Record<string, unknown>): boolean =>
  (m.source === "github" && String(m.repo).toLowerCase() === REPO) ||
  (m.source === "git" && ADDRESS.test(String(m.url)));

async function look(o: Look): Promise<Plugin | null> {
  // A task never changes what its owner has installed.
  if (o.env.HYPHA_TASK_ID) return null;
  // Claude Code's own installer puts it beside this program, which a service's PATH may not name.
  const home = o.env.HOME ?? o.env.USERPROFILE ?? homedir(),
    path = [o.env.PATH, join(home, ".local", "bin")].filter(Boolean).join(delimiter),
    claude = program("claude", path);
  // With no default folder nothing is installed there, and asking Claude Code would make one.
  if (!claude || !existsSync(join(home, ".claude"))) return null;
  // Windows takes a variable's name in any case.
  const env = Object.fromEntries(Object.entries(o.env).filter(([name]) => name.toUpperCase() !== "CLAUDE_CONFIG_DIR"));
  // Claude Code reads the settings of the folder it is run in, and in a checkout the local settings at its
  // root. Hypha's own folders may lie in one, so it is run in a new, empty temporary folder: what is listed and
  // changed is then the person's own.
  const cwd = mkdtempSync(join(tmpdir(), `${FOLDER}${process.pid}-`));
  try {
    // A temporary folder may itself be in one (TMPDIR says where it is): then nothing is asked or changed.
    const inside = checkout(cwd);
    if (inside) return say("left", `not checked: the temporary folder is inside the git checkout at ${inside}.`);
    return await asked({ ...o, env }, claude, cwd);
  } finally {
    try {
      rmSync(cwd, { recursive: true, force: true });
    } catch {
      // Windows keeps a folder while a process that was ended in it is still going
    }
  }
}

/** Remove the folder a run that was ended had made: it did not get to do so itself. */
export function clearFolders(pid: number): void {
  try {
    for (const f of readdirSync(tmpdir()))
      if (f.startsWith(`${FOLDER}${pid}-`))
        rmSync(join(tmpdir(), f), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {
    // held a moment longer, or gone already: it is empty, and the system's to clear
  }
}

async function asked(o: Look, claude: string[], cwd: string): Promise<Plugin | null> {
  const limits = o.limits ?? LIMITS;
  const ask = (...args: string[]) => run([...claude, ...args], cwd, o.env, limits.ask),
    // What reaches a repository runs git: nobody is there to answer it or ssh, as for the host's own git.
    change = async (...args: string[]) => run([...claude, ...args], cwd, await unattendedIn(cwd, o.env), limits.change);
  /** The person's own install of the plugin. Undefined: there is none. Null: the list could not be had. */
  const installed = async () => {
    const r = await ask("plugin", "list", "--json"),
      all = listed(r);
    return { r, entry: all === null ? null : all.find((e) => e.id === ID && e.scope === "user") };
  };

  const first = await installed();
  if (first.entry === null)
    return say("left", `not checked: claude plugin list --json did not work (${why(first.r, limits.ask)}).`);
  if (!first.entry) return null;
  const has = String(first.entry.version ?? "");
  if (!isRelease(has)) return say("left", `its version, ${has || "none"}, is no release's, so it is left as it is.`);
  if (newer(has, o.program))
    return say("left", `${has}, newer than this hypha-host (${o.program}), so it is left as it is.`);
  const target = o.release && !newer(o.release, o.program) ? o.release : o.program;
  if (!newer(target, has)) return say("current", `${has}, current.`);
  if (first.entry.enabled === false) return say("left", `${has}, turned off in Claude Code, so it is left as it is.`);

  const marketplaces = await ask("plugin", "marketplace", "list", "--json"),
    all = listed(marketplaces);
  if (!all)
    return say(
      "failed",
      `still ${has}: Claude Code's marketplaces could not be listed (${why(marketplaces, limits.ask)}). To update it, type: ${REFRESH}, then ${UPDATE}`,
    );
  const from = all.find((m) => m.name === MARKETPLACE);
  if (!from) return say("left", `${has}, and Claude Code has no marketplace named hypha, so it is left as it is.`);
  if (!hyphas(from)) return say("left", `${has}, from another marketplace than Hypha's own, so it is left as it is.`);

  const refreshed = await change("plugin", "marketplace", "update", MARKETPLACE);
  if (!refreshed.ok)
    return say(
      "failed",
      wantsConfirmation(refreshed.said)
        ? `still ${has}: Claude Code wants you to confirm this. Type: ${REFRESH}, then ${UPDATE}`
        : `still ${has}: its marketplace could not be refreshed (${why(refreshed, limits.change)}). Type: ${REFRESH}, then ${UPDATE}`,
    );
  const next = offered(String(from.installLocation ?? ""));
  if (!next)
    return say(
      "failed",
      `still ${has}: its marketplace does not say which release it gives, so it was not updated by itself. To update it, type: ${UPDATE}`,
    );
  if (!newer(next, has)) return say("left", `${has}, the newest its marketplace offers.`);
  if (newer(next, o.program))
    return say(
      "left",
      `still ${has}: its marketplace offers ${next}, which is newer than this hypha-host (${o.program}).`,
    );

  const updated = await change("plugin", "update", ID, "--scope", "user");
  if (!updated.ok)
    return say(
      "failed",
      wantsConfirmation(updated.said)
        ? `still ${has}: Claude Code wants you to confirm this update. Type: ${UPDATE}`
        : `still ${has}: Claude Code could not update it (${why(updated, limits.change)}). Type: ${UPDATE}`,
    );
  // Asked again, so that what is said is what is there.
  const now = String((await installed()).entry?.version ?? "");
  if (!isRelease(now))
    return say(
      "updated",
      `the update of ${has} ran, but the version now installed could not be read. To see it, type: claude plugin list`,
    );
  if (now === has) return say("failed", `still ${has} after Claude Code's update. Type: ${UPDATE}`);
  // A refresh of the marketplace by someone else can come between reading it and updating from it, and Claude
  // Code has no way to hold an update to what was read. It takes a release published within those seconds, and
  // the next look brings the program up; so it is not guarded against, only said.
  if (newer(now, o.program))
    return say(
      "ahead",
      `updated from ${has} to ${now}, which is newer than this hypha-host (${o.program}). Type: hypha-host update`,
    );
  return say(
    "updated",
    `updated from ${has} to ${now}. A session that is already open keeps ${has} until you start it again or type /reload-plugins in it.`,
  );
}

/**
 * Bring the person's plugin to what its marketplace offers, if that is no later than the program. Null:
 * there is nothing to say (no Claude Code, the plugin is not installed for the person, or this is a task).
 * It never throws.
 */
export function claudePlugin(o: Look): Promise<Plugin | null> {
  return look(o).catch((e) => say("left", `not checked: ${String((e as Error)?.message ?? e).slice(0, 200)}.`));
}
