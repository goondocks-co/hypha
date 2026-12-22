// Keeping Hypha's plugin in Claude Code current with the program. Claude Code updates the plugins of a
// marketplace a person added only where they turned that on, so a release that changes the plugin's hooks
// would wait until somebody typed two commands. The updater (auto.ts) does it with those two commands,
// after the program is the newest.
//
// Only the plugin `hypha@hypha` that is already there for the person (user scope) and turned on, only from a
// marketplace fetched from a repository, and never to a release later than this program: a plugin needs a
// hypha-host of its own release or a later one. No file of Claude Code's is written here, and no flag that
// accepts something for the person is ever passed: where Claude Code wants a confirmation, the plugin stays
// as it is and the person is told what to type. Codex is not done this way: a changed hook there has to be
// reviewed by the person, so an update by itself could turn Hypha's hooks off.
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { descendants, endTree, program } from "./tree";
import { isRelease, newer } from "./update";

const ID = "hypha@hypha";
const MARKETPLACE = "hypha";
/** The marketplaces whose files Claude Code fetches. A folder or a file on this machine is a developer's own. */
const FETCHED = ["github", "git", "url"];
const REFRESH = "claude plugin marketplace update hypha";
const UPDATE = "claude plugin update hypha@hypha";
/** A list is answered from files here; a refresh clones a repository. */
const LIMITS = { ask: 30_000, change: 180_000 };
/** More than any list of plugins is. */
const MOST = 4_000_000;

export interface Plugin {
  /** "failed": it should have been updated and was not, and the line says what to type. */
  state: "current" | "updated" | "left" | "failed";
  /** One line for a person, starting "Claude Code plugin:". */
  line: string;
}

export interface Look {
  /** The release this machine's program is now. */
  program: string;
  /** The newest stable release the program is not behind, which is what a marketplace gives. */
  release?: string;
  env: Record<string, string | undefined>;
  /** A folder with no project's settings in it, so that what is listed and changed is the person's own. */
  cwd: string;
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
async function run(argv: string[], o: Look, ms: number): Promise<Ran> {
  let timer: ReturnType<typeof setTimeout> | undefined,
    grace: ReturnType<typeof setTimeout> | undefined,
    late = false;
  try {
    const p = Bun.spawn(argv, {
      cwd: o.cwd,
      // Nobody is there to answer: git says it cannot sign in, and does not ask or open a window.
      env: { ...o.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" },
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
          if (process.platform !== "win32")
            for (const pid of descendants(p.pid))
              try {
                process.kill(pid, "SIGKILL");
              } catch {
                // gone already
              }
          endTree(p, "SIGKILL");
          r(null);
        }, ms);
      }),
    ]);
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

async function look(o: Look): Promise<Plugin | null> {
  // A task never changes what its owner has installed.
  if (o.env.HYPHA_TASK_ID) return null;
  // Claude Code's own installer puts it beside this program, which a service's PATH may not name.
  const home = o.env.HOME ?? o.env.USERPROFILE ?? homedir(),
    path = [o.env.PATH, join(home, ".local", "bin")].filter(Boolean).join(delimiter),
    claude = program("claude", path);
  if (!claude) return null;
  const limits = o.limits ?? LIMITS;
  const ask = (...args: string[]) => run([...claude, ...args], o, limits.ask),
    change = (...args: string[]) => run([...claude, ...args], o, limits.change);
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
  if (from.source === "directory" || from.source === "file")
    return say("left", `${has}, from a folder on this machine, so it is left as it is.`);
  if (!FETCHED.includes(String(from.source)))
    return say("left", `${has}, from a marketplace that is not a repository, so it is left as it is.`);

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
  // Asked again, so that what is said is what is there. A list that cannot be had leaves the command's word.
  const after = (await installed()).entry,
    now = after ? String(after.version ?? "") : next;
  if (now === has) return say("failed", `still ${has} after Claude Code's update. Type: ${UPDATE}`);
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
export async function claudePlugin(o: Look): Promise<Plugin | null> {
  try {
    return await look(o);
  } catch (e) {
    return say("left", `not checked: ${String((e as Error)?.message ?? e).slice(0, 200)}.`);
  }
}
