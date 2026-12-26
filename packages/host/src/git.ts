// A task's copy of a project, and how its work leaves the machine.
//
// Each task has two repositories of its own. `work` is what the lead sees and writes. `host.git` is the
// host's: the lead cannot write it. The host never runs git inside `work`: a repository's settings can name
// programs for git to run (hooks, helpers, filters), and `work` is in the lead's hands. Work is instead
// fetched from `work` into `host.git`, which is the one thing git is built to do safely with a repository it
// does not trust, and shared with the remote from there, with the owner's own access to it.
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join } from "node:path";
import type { Subprocess } from "bun";
import { branchOf, isTerminal, nameOf, type Task } from "@hypha/protocol";
import { syncFolder } from "./record";
import { endTree } from "./tree";

export interface Project {
  /** `owner/name`, from the remote. */
  name: string;
  /** The person's own checkout. Only read from, and given the task's branch at the end. */
  path: string;
  remote: string;
}

export interface Work {
  task: string;
  /** The task's folder: `work` and `host.git` are inside it. */
  root: string;
  /** The lead's copy. */
  dir: string;
  hostGit: string;
  /** `hypha/t-12`. A worker's branch is `hypha/t-12.<name>`. */
  branch: string;
  /** The project's default branch: where a pull request for the work goes. */
  base: string;
  /** The commit the work started from: the base's, or the tip of the first branch in `from`. */
  baseAt: string;
  /** The work was moved here from another machine. */
  moved?: boolean;
  /** Other tasks' branches this one starts from: its own began at the first, the rest are there to merge. Empty for most. */
  from: string[];
  /** True when the branch was already on the remote: someone began this task. */
  resumed: boolean;
  /** Where each of the task's branches was on the remote when this host last looked or pushed. */
  shared: Record<string, string>;
  /**
   * What this host has sent there, oldest first, and does not know the fate of: written down before each push. A push
   * may arrive long after the run that began it, or the whole host, has gone. Any of these found on the remote is this
   * host's own, and not another machine's.
   */
  sent?: Record<string, string[]>;
  /**
   * The branches of the finished work this task changes, the latest first: a pull request may be open from one. They are
   * brought along when this task is completed (`bringAlong`), and not before.
   */
  along?: string[];
}

/** Finished work that a task changes. */
export interface Before {
  /** The branches of the tasks it was done in, the latest first. */
  branches: string[];
  /** The latest of them was not on the remote when its task ended: only the machine it ran on has it. */
  here: boolean;
  /** The folder of the latest on this machine. It is there still when its commits reached neither the remote nor the checkout. */
  folder?: string;
}

export class GitError extends Error {
  /**
   * The call failed on the way to the remote or went quiet there, and not because the remote said no. The
   * same call may well go through a moment later.
   */
  constructor(
    message: string,
    readonly network = false,
  ) {
    super(message);
  }
}

/**
 * Remove a folder and everything in it. A task's tools may leave folders they have shut to writing (Go keeps
 * the modules it downloads that way), which nothing can be taken out of: those are opened again first.
 */
export function remove(path: string): void {
  try {
    rmSync(path, { recursive: true, force: true });
    return;
  } catch {
    // Something in it is shut: opened below, then tried once more.
  }
  const open = (dir: string) => {
    try {
      chmodSync(dir, 0o700);
      for (const e of readdirSync(dir, { withFileTypes: true })) if (e.isDirectory()) open(join(dir, e.name));
    } catch {
      // Not ours to open, or gone: the removal below says so if it matters.
    }
  };
  open(path);
  rmSync(path, { recursive: true, force: true });
}

/**
 * What host-side git runs with. Nobody is there to answer a question, so nothing may ask one: git itself
 * (GIT_TERMINAL_PROMPT), a credential manager's window (GCM_INTERACTIVE) or ssh, which asks at the terminal
 * for a passphrase or whether to trust a new server and otherwise waits for an answer until the call is killed.
 * ssh is told through GIT_SSH_COMMAND, which stands in place of whatever ssh the owner chose: so where the
 * owner chose one (that variable, GIT_SSH, or `core.sshCommand` in their git settings, given here as
 * `chosen`), theirs is left as it is and nothing is added.
 *
 * Nobody is there to notice a call that has stopped moving either, so a connection that has gone quiet ends
 * the call, by git's own means and ssh's. These watch for nothing moving, never for how long a call takes:
 * a large fetch on a slow line goes on for as long as it moves.
 * - ssh, in the command the host builds: it gives up connecting after CONNECT_SECONDS, and asks a server
 *   that has said nothing for 15 seconds whether it is still there, four times. These stand ahead of the
 *   same three settings in the owner's ssh config; an owner who needs others names their own ssh, as above.
 * - https: a dead connection is found by the system's own keep-alive in about a minute instead of ten. And
 *   a call that reads from the remote ends when not one byte has come for QUIET_SECONDS (`quiet`). A push is
 *   not given that one: after the last byte is sent a server may check the push for minutes and say nothing,
 *   and ending it there leaves nobody knowing whether it landed. Where the owner set a low-speed limit of
 *   their own, in the environment or in their git settings (`paced`), theirs stands.
 */
export const CONNECT_SECONDS = 30,
  QUIET_SECONDS = 60;
export function unattended(
  env: Record<string, string | undefined>,
  chosen: string,
  quiet = true,
  paced = false,
): Record<string, string | undefined> {
  const ssh =
      env.GIT_SSH_COMMAND || env.GIT_SSH || chosen
        ? {}
        : {
            GIT_SSH_COMMAND: `ssh -o BatchMode=yes -o ConnectTimeout=${CONNECT_SECONDS} -o ServerAliveInterval=15 -o ServerAliveCountMax=4`,
          },
    alive = Object.fromEntries(
      (
        [
          ["GIT_HTTP_KEEPALIVE_IDLE", "15"],
          ["GIT_HTTP_KEEPALIVE_INTERVAL", "15"],
          ["GIT_HTTP_KEEPALIVE_COUNT", "4"],
        ] as const
      ).filter(([k]) => !env[k]),
    ),
    pace =
      !quiet || paced || env.GIT_HTTP_LOW_SPEED_LIMIT || env.GIT_HTTP_LOW_SPEED_TIME
        ? {}
        : { GIT_HTTP_LOW_SPEED_LIMIT: "1", GIT_HTTP_LOW_SPEED_TIME: String(QUIET_SECONDS) };
  return { ...env, ...ssh, ...alive, ...pace, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" };
}

/** The machine a remote is on, for saying which one did not answer. Null for a folder on this machine. */
export function hostOf(remote: string): string | null {
  const m =
    /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]*@)?(\[[^\]]+\]|[^:/]+)/i.exec(remote) ??
    // user@host:path, as ssh writes it. One letter before the colon is a Windows drive.
    /^(?:[^@/\\:]+@)?([^:/\\]{2,}):(?!\/\/)/.exec(remote);
  return m && !/^file:/i.test(remote) ? m[1]! : null;
}

interface Ran {
  out: string;
  err: string;
  code: number;
  /** It was ended because it had not finished in time. */
  late: boolean;
}

const windows = process.platform === "win32";

/**
 * End a git call that is given up on, with everything it started. git speaks to a remote through a program
 * of its own (`git-remote-https`, or ssh), and ending git alone leaves that one running with its connection
 * to the remote open, for good: two such were found on a host four minutes after its start, and a forge that
 * sees connections held open stops answering new ones. On macOS and Linux git leads a group of its own and
 * the group is told to end, the way that lets git take its lock files away; on Windows the tree is ended.
 */
function end(p: Subprocess): void {
  if (windows) return endTree(p, "SIGKILL");
  try {
    process.kill(-p.pid, "SIGTERM");
  } catch {
    p.kill();
  }
}

async function spawned(
  cwd: string | null,
  args: string[],
  ms: number,
  env: Record<string, string | undefined>,
): Promise<Ran> {
  const p = Bun.spawn(["git", ...(cwd ? ["-C", cwd] : []), ...args], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    env,
    // A group of its own, so that it can be ended with what it started. On Windows that would be a window.
    detached: !windows,
    windowsHide: true,
  });
  const read = Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]).then(
    ([out, err, code]): Ran => ({ out, err, code, late: false }),
  );
  read.catch(() => {});
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Ended for time, it is not waited for: an ssh it started can hold its output open long after git is gone.
  const late = new Promise<Ran>((done) => {
    timer = setTimeout(() => {
      end(p);
      done({ out: "", err: "", code: -1, late: true });
    }, ms);
  });
  try {
    return await Promise.race([read, late]);
  } finally {
    clearTimeout(timer);
  }
}

// The owner's own choices in their git settings: which ssh, and whether they set a low-speed limit for
// https, for every remote or for one. Asked of git at most once a minute.
const OWN = "^(core\\.sshcommand|http\\.(.+\\.)?lowspeed(limit|time))$";
let chosen: { at: number; value: Promise<{ ssh: string; paced: boolean }> } | undefined;
function ownChoices(): Promise<{ ssh: string; paced: boolean }> {
  if (!chosen || Date.now() - chosen.at > 60_000) chosen = { at: Date.now(), value: choicesIn(null, process.env) };
  return chosen.value;
}

const choicesIn = (cwd: string | null, env: Record<string, string | undefined>) =>
  // Ends with 1 when nothing matches, which is the usual answer.
  spawned(cwd, ["config", "--get-regexp", OWN], 10_000, env).then(
    (r) => {
      const lines = r.code === 0 ? r.out.split("\n") : [];
      return {
        // The last one said is the one git uses.
        ssh:
          lines
            .findLast((l) => /^core\.sshcommand /i.test(l))
            ?.replace(/^\S+ /, "")
            .trim() ?? "",
        paced: lines.some((l) => /^http\..*lowspeed(limit|time) /i.test(l)),
      };
    },
    () => ({ ssh: "", paced: false }),
  );

/** `unattended` for another program that runs git, from a folder: with the choices git finds from there. */
export async function unattendedIn(
  cwd: string,
  env: Record<string, string | undefined>,
): Promise<Record<string, string | undefined>> {
  const own = await choicesIn(cwd, env);
  return unattended(env, own.ssh, true, own.paced);
}

const run = async (cwd: string | null, args: string[], ms: number): Promise<Ran> => {
  const own = await ownChoices();
  return spawned(cwd, args, ms, unattended(process.env, own.ssh, !args.includes("push"), own.paced));
};

/** Which machine a call was talking to: a remote named in it, or the `origin` of the copy it ran in. */
async function asked(cwd: string | null, args: string[]): Promise<string | null> {
  for (const a of args) {
    const host = hostOf(a);
    if (host) return host;
  }
  if (!cwd || !args.includes("origin")) return null;
  const r = await run(cwd, ["remote", "get-url", "origin"], 10_000).catch(() => null);
  return r && r.code === 0 ? hostOf(r.out.trim()) : null;
}

/**
 * A remote's address can hold a name and a password, and git repeats the address in what it says. What git
 * said is logged, shown on the host's page and posted to a task's thread, so that part is taken out first.
 */
export const plain = (text: string) => text.replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^/@\s'"]+@/gi, "$1");

/**
 * A call that ended because the remote went quiet or never answered, in words for a person: what curl, ssh
 * and the system say of it names a speed, a signal or a count of milliseconds. Null for any other ending.
 */
export function stalled(err: string): string | null {
  const slow = /Operation too slow\. Less than \d+ bytes\/sec transferred the last (\d+) seconds/.exec(err);
  if (slow) return `the remote stopped answering for ${slow[1]} seconds`;
  if (/Timeout, server \S+ not responding/.test(err)) return "the remote stopped answering";
  return /\btimed out\b|\btimeout\b/i.test(err) ? "the remote did not answer in time" : null;
}

/** Did a call fail on the way to the remote, as against the remote saying no? Then it is worth one more try. */
const lost = (err: string) =>
  /Could not resolve host|Couldn't (connect|resolve)|Failed to connect|Connection (refused|reset|closed|timed out)|(Recv|Send) failure|hung up unexpectedly|early EOF|unexpected disconnect|RPC failed|Network is unreachable|No route to host|name resolution|returned error: (5\d\d|429)/i.test(
    err,
  );

/**
 * Was a remote not reached, as against reached and saying no? `why` is what one of the tries below, or a
 * task's own push, said of it. One that was not reached is worth asking again by and by; one that said no
 * says the same until its owner changes something.
 */
export const away = (why: string) => /did not answer|stopped answering|timed out/i.test(why) || lost(why);

// A task's own calls to a forge that are under way, by the machine they speak to. What the host tries ahead
// of time waits for them (`idle`): a try does not begin while a task's call to the same forge is under way.
// A task's own call waits for nothing, so one may begin beside a try that is already running.
const under = new Map<string, Set<Promise<unknown>>>();
function during<T>(remote: string, call: Promise<T>): Promise<T> {
  const host = hostOf(remote)?.toLowerCase();
  if (!host) return call;
  const set = under.get(host) ?? new Set();
  under.set(host, set.add(call));
  const done = () => void set.delete(call);
  call.then(done, done);
  return call;
}
/** Resolves when no task's call to this remote's machine is under way, or after `ms` whatever is. */
export async function idle(remote: string, ms = 120_000): Promise<void> {
  const host = hostOf(remote)?.toLowerCase(),
    until = Date.now() + ms;
  for (let set = host && under.get(host); set && set.size && Date.now() < until; set = under.get(host!)) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.allSettled([...set]),
      new Promise((r) => (timer = setTimeout(r, Math.max(1, until - Date.now())))),
    ]);
    clearTimeout(timer);
  }
}

/**
 * What git said last, for a person. A fetch asked to report its progress writes that to the same place, one
 * count over the last, and none of it says why the call failed.
 */
const PROGRESS =
  /^(remote: )?(Enumerating|Counting|Compressing|Receiving|Resolving|Unpacking|Writing|Updating|Total|Delta compression)\b/;
const said = (err: string) =>
  err
    .split("\n")
    .map((l) => l.slice(l.lastIndexOf("\r", l.length - 2) + 1).trim())
    .filter((l) => l && !PROGRESS.test(l))
    .slice(-3)
    .join(" ");

/**
 * What git said when it refused, in a line for a person: its last lines, without the advice it adds after
 * them (which says nothing of this refusal) and without anything secret in an address.
 */
function refusal(err: string, otherwise: string): string {
  const quiet = stalled(err);
  if (quiet) return quiet;
  const lines = err
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean),
    advice = lines.findIndex((l) => l.startsWith("Please make sure you have the correct access rights"));
  return plain((advice < 0 ? lines : lines.slice(0, advice)).slice(-3).join(" ") || otherwise).slice(0, 240);
}

/**
 * Can this machine run git at all? Every task begins with it, and a machine without it finds no project
 * either, which reads as a host with nothing to do. Null when it can; otherwise why, for its owner.
 */
export async function runs(): Promise<string | null> {
  let none = false;
  const r = await spawned(null, ["--version"], 10_000, process.env).catch((e): Ran => {
    none = (e as NodeJS.ErrnoException)?.code === "ENOENT";
    return { out: "", err: String((e as Error)?.message ?? e), code: -2, late: false };
  });
  if (r.code === 0) return null;
  if (r.late) return "`git --version` did not answer within 10 seconds";
  if (none) return "no `git` program was found on this host's PATH";
  return r.code === -2
    ? `\`git\` could not be started (${plain(r.err).slice(0, 120)})`
    : `\`git --version\` ended with code ${r.code}: ${refusal(r.err, "it said nothing")}`;
}

/** Run git for the host, in a folder or in none. Its tests call it too, to see what a call that runs out of time says. */
export async function git(cwd: string | null, args: string[], ms = 120_000): Promise<string> {
  const r = await run(cwd, args, ms);
  if (r.late) {
    const host = await asked(cwd, args);
    throw new GitError(
      `git ${args[0]}: timed out after ${Math.round(ms / 1000)} s${host ? ` waiting for ${host}` : ""}`,
      host !== null,
    );
  }
  if (r.code !== 0) {
    const quiet = stalled(r.err);
    if (quiet) {
      const host = await asked(cwd, args);
      throw new GitError(`git ${args[0]}: ${quiet}${host ? ` (${host})` : ""}`, true);
    }
    throw new GitError(`git ${args[0]}: ${said(r.err) || `exit ${r.code}`}`, lost(r.err));
  }
  return r.out.trim();
}
const tryGit = (cwd: string | null, args: string[], ms?: number) => git(cwd, args, ms).catch(() => "");

/** A folder the host was told to look in and could not: which, and why, in words for its owner. */
export interface Unread {
  folder: string;
  why: string;
}

/** Why a folder cannot be listed, from what the system said when it was tried. */
function unreadable(e: unknown): string {
  const code = (e as NodeJS.ErrnoException)?.code;
  if (code === "ENOENT") return "there is no such folder";
  if (code === "ENOTDIR") return "it is a file, not a folder";
  if (code === "EACCES" || code === "EPERM")
    return `this host is not allowed to list it (${code}): check the folder's permissions and, on a Mac, Files and Folders under Privacy & Security`;
  return `it could not be listed (${code ?? String((e as Error)?.message ?? e).slice(0, 120)})`;
}

/** What the scan could find in one configured folder. */
export type Folder = { folder: string } & ({ projects: number } | { why: string });

/**
 * The checkouts under these folders (the folder itself, or one level down) that have a remote, and the folders
 * that could not be looked in. One folder that cannot be read never hides the projects in the others.
 */
export async function found(roots: string[]): Promise<{ projects: Project[]; unread: Unread[]; folders: Folder[] }> {
  const projects: Project[] = [],
    unread: Unread[] = [],
    folders: Folder[] = [];
  const cannotRead = (folder: string, why: string) => {
    unread.push({ folder, why });
    folders.push({ folder, why });
  };
  for (const root of roots) {
    // Read against whatever folder the host happened to be started in, a short path would name a different
    // folder from one start to the next.
    if (!isAbsolute(root)) {
      cannotRead(root, "give the folder's full path, from the top");
      continue;
    }
    let inside: string[];
    try {
      inside = readdirSync(root, { withFileTypes: true })
        .filter((d) => d.isDirectory() && !d.name.startsWith("."))
        .map((d) => join(root, d.name));
    } catch (e) {
      cannotRead(root, unreadable(e));
      continue;
    }
    const names = new Set<string>();
    for (const path of [root, ...inside]) {
      if (!existsSync(join(path, ".git"))) continue;
      const remote = await tryGit(path, ["remote", "get-url", "origin"]);
      const name = nameOf(remote);
      if (!remote) continue;
      names.add(name.toLowerCase());
      if (!projects.some((p) => p.name.toLowerCase() === name.toLowerCase())) projects.push({ name, path, remote });
    }
    folders.push({ folder: root, projects: names.size });
  }
  return { projects, unread, folders };
}

/**
 * Can this machine read a project's remote with nobody at the keyboard, as a task's first step must? Null
 * when it can; otherwise what git said, or that it did not answer in time and which machine that was.
 */
export async function reachable(p: Project, ms = 20_000): Promise<string | null> {
  await idle(p.remote);
  const args = ["ls-remote", "--symref", p.remote, "HEAD"];
  const r = await run(null, args, ms).catch((e): Ran => ({ out: "", err: String(e), code: -1, late: false }));
  if (r.late) {
    const host = hostOf(p.remote);
    return `it did not answer within ${Math.round(ms / 1000)} seconds${host ? ` (${host})` : ""}`;
  }
  return r.code === 0 ? null : refusal(r.err, `git ls-remote ended with code ${r.code}`);
}

/** The empty commit a push is tried with, made once in a repository of the host's own. Asked for by several at once. */
const tries = new Map<string, Promise<string>>();
function trial(dir: string): Promise<string> {
  const made = (async () => {
    const ref = "refs/heads/check",
      have = existsSync(dir) ? await tryGit(dir, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]) : "";
    if (have) return have;
    remove(dir);
    await git(null, ["init", "--bare", "--quiet", dir]);
    // Nothing is given to read, so the tree is the empty one.
    const tree = await git(dir, ["mktree"]),
      who = ["-c", "user.name=Hypha", "-c", "user.email=hypha@localhost"],
      sha = await git(dir, [...who, "commit-tree", tree, "-m", "Asks whether a push would be taken. Never sent."]);
    await git(dir, ["update-ref", ref, sha]);
    return sha;
  })();
  tries.set(dir, made);
  made.catch(() => tries.delete(dir));
  return made;
}

/**
 * Could a task's branch go to a project's remote now, with nobody at the keyboard? Asked the way a task's
 * push is made: by the host's git, from a repository of the host's own (`scratch`, never the person's
 * checkout, whose own settings a task's push does not have either), with nothing able to ask a question.
 * It is a dry run: git signs in, the remote says whether this machine may write, and nothing is sent or
 * changed there. What it would send is an empty commit kept in `scratch` for this, to a branch name of the
 * kind tasks use. Null when it could; otherwise what git said, or that it did not answer in time.
 */
export async function pushable(p: Project, scratch: string, ms = 30_000): Promise<string | null> {
  const sha = await (tries.get(scratch) ?? trial(scratch));
  await idle(p.remote);
  // No hook of the owner's is run for a push that is not one.
  const args = ["push", "--dry-run", "--quiet", "--no-verify", p.remote, `${sha}:refs/heads/hypha/push-check`];
  const r = await run(scratch, args, ms).catch((e): Ran => ({ out: "", err: String(e), code: -1, late: false }));
  if (r.late) {
    const host = hostOf(p.remote);
    return `it did not answer within ${Math.round(ms / 1000)} seconds${host ? ` (${host})` : ""}`;
  }
  if (r.code === 0) return null;
  // Its repository was taken away while the host ran: made again at the next try.
  if (!existsSync(scratch)) tries.delete(scratch);
  return refusal(r.err, `git push ended with code ${r.code}`);
}

/** The checkouts under these folders. A folder that cannot be looked in is left out: `found` says which. */
export const projects = async (roots: string[]): Promise<Project[]> => (await found(roots)).projects;

export { branchOf };
/** The task's own branch and its workers'. */
const mine = (branch: string) => [
  `+refs/heads/${branch}:refs/heads/${branch}`,
  `+refs/heads/${branch}.*:refs/heads/${branch}.*`,
];

/**
 * The backstop for a fetch from the remote. What ends a fetch that has stopped moving is in `unattended`,
 * within a minute or so; a fetch that moves may take as long as the project is large and the line is slow.
 */
const MOVING_MS = 3_600_000;
/**
 * A fetch from the remote. Quiet but for its progress, which is asked of the server on purpose: a server
 * that is told to be quiet says nothing at all while it prepares what to send, which can take minutes for a
 * large project and is not to be told from one that has gone. Asked for its progress, it reports as it goes.
 */
const fetching = (refs: string[]) => ["fetch", "--quiet", "--progress", "--no-tags", "origin", ...refs];

/**
 * Make a task's copy under `root`. If the task's branch is already on the remote, the copy starts from it.
 * `from` names other tasks' branches to start from instead of the project's default branch: the task's
 * branch begins at the first one's tip, and all of them are in the lead's copy as `origin/<branch>`.
 * What it asks of the remote is asked once more when the connection failed or went quiet, once for the whole
 * copy: `again` is told why first. A remote that said no is not asked again.
 */
export async function prepare(
  p: Project,
  task: string,
  root: string,
  from: string[] = [],
  base?: string,
  again?: (why: string) => void,
  checkpoint?: Task["checkpoint"],
  changes?: Before,
): Promise<Work> {
  putBack(root);
  // A copy left here by an earlier run of this task may hold commits that reached nowhere else. It is set
  // aside, what it has is brought into the new copy, and it is removed only when the new copy is whole.
  const before = existsSync(join(root, "work")) ? `${root}.before` : null;
  if (before) renameSync(root, before);
  else remove(root);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  let work: Work;
  try {
    work = await copy(p, task, root, before, from, base, again, checkpoint, changes);
  } catch (e) {
    // A copy that could not be made holds nothing of the task's own that the one set aside does not. It goes,
    // so a task that failed here leaves nothing, and the one set aside is put back as it was, to be brought
    // in when the task comes to this host again.
    remove(root);
    try {
      if (before) renameSync(before, root);
    } catch {
      // It stays where it was set aside.
    }
    throw e;
  }
  // `.before` is only ever a whole copy, one to go back to: it goes by a name of its own.
  const held = before && discard(before);
  if (held) throw new GitError(`the copy it replaces cannot be set aside: ${held}`);
  return work;
}

/**
 * Undo a copy that was cut off as it was made: the one it was to replace, which `.before` always is whole, is where it
 * was again.
 */
export function putBack(root: string): void {
  const before = `${root}.before`;
  if (!existsSync(before)) return;
  remove(root);
  renameSync(before, root);
}

async function copy(
  p: Project,
  task: string,
  root: string,
  before: string | null,
  from: string[],
  base: string | undefined,
  again: ((why: string) => void) | undefined,
  checkpoint?: Task["checkpoint"],
  changes?: Before,
): Promise<Work> {
  const hostGit = join(root, "host.git"),
    dir = join(root, "work"),
    branch = branchOf(task);
  // From the person's checkout, which is on this machine and is the owner's: quick, and nothing is downloaded twice.
  // Copied, not linked: nothing in a task's folder shares a file with the checkout.
  await git(null, ["clone", "--bare", "--no-hardlinks", "--quiet", p.path, hostGit], 600_000);
  await git(hostGit, ["remote", "set-url", "origin", p.remote]);
  let retried = false;
  /** Ask the remote, from the host's repository. Each of these can be asked twice with the same outcome. */
  const far = async (args: string[], ms?: number): Promise<string> => {
    try {
      return await during(p.remote, git(hostGit, args, ms));
    } catch (e) {
      if (retried || !(e instanceof GitError) || !e.network) throw e;
      retried = true;
      again?.(e.message);
      return await during(p.remote, git(hostGit, args, ms));
    }
  };
  // Fetch into a private ref. Neither a local branch nor the mere presence of the object
  // proves that this commit is on the branch the lead put on the remote.
  const verify = async () => {
    if (!checkpoint) return;
    const { branch, commit } = checkpoint;
    if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit)) throw new GitError("The checkpoint needs a full commit id.");
    await git(hostGit, ["check-ref-format", "refs/heads/" + branch]);
    try {
      await far(fetching([`+refs/heads/${branch}:refs/hypha/checkpoint`]), MOVING_MS);
      if ((await git(hostGit, ["rev-parse", commit + "^{commit}"])) !== commit) throw new GitError("Not a commit.");
      await git(hostGit, ["merge-base", "--is-ancestor", commit, "refs/hypha/checkpoint"]);
    } catch (e) {
      throw new GitError(`Could not verify ${commit} on remote branch ${branch}: ${(e as Error).message}`);
    }
  };
  if (!checkpoint?.taken) await verify();
  if (!base)
    base = (await far(["ls-remote", "--symref", "origin", "HEAD"])).match(/^ref: refs\/heads\/(\S+)\s+HEAD/m)?.[1];
  if (!base) throw new GitError(`could not tell which branch ${p.name} starts from`);
  await far(fetching([`+refs/heads/${base}:refs/heads/${base}`]), MOVING_MS);
  let resumed = (await far(["ls-remote", "--heads", "origin", branch, `${branch}.*`])) !== "";
  if (resumed) await far(fetching(mine(branch)), MOVING_MS);
  const shared: Record<string, string> = {};
  if (resumed)
    for (const l of (
      await git(hostGit, [
        "for-each-ref",
        "--format=%(refname:short) %(objectname)",
        `refs/heads/${branch}`,
        `refs/heads/${branch}.*`,
      ])
    )
      .split("\n")
      .filter(Boolean)) {
      const [n, sha] = l.split(" ");
      shared[n!] = sha!;
    }
  if (before) {
    // Only where it carries on from what the remote has: if another machine moved the task on, theirs stands.
    await tryGit(hostGit, [
      "-c",
      "protocol.file.allow=always",
      "fetch",
      "--quiet",
      "--no-tags",
      `file://${join(before, "work")}`,
      `refs/heads/${branch}:refs/heads/${branch}`,
      `refs/heads/${branch}.*:refs/heads/${branch}.*`,
    ]);
    resumed ||= (await tryGit(hostGit, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`])) !== "";
  }
  const has = async (b: string) =>
    (await tryGit(hostGit, ["rev-parse", "--verify", "--quiet", `refs/heads/${b}^{commit}`])) !== "";
  const begun = await has(branch);
  let started = checkpoint?.commit;
  if (checkpoint) {
    if (begun) {
      if (!checkpoint.taken) {
        // A claim can be lost on the way to the hub. Only our unchanged, unpublished copy can be tried again.
        if (
          !before ||
          shared[branch] ||
          (await git(hostGit, ["rev-parse", "refs/heads/" + branch])) !== checkpoint.commit
        )
          throw new GitError(`The task branch ${branch} already exists. Check it before moving this work.`);
        resumed = false;
      } else {
        // The task goes on from its own branch, which may have been rewritten since and no longer hold the
        // checkpoint. That commit is only what its progress is counted from: look for it where it was.
        const here = async () =>
          (await tryGit(hostGit, ["rev-parse", "--verify", "--quiet", checkpoint.commit + "^{commit}"])) !== "";
        if (before && !(await here()))
          await tryGit(hostGit, [
            "-c",
            "protocol.file.allow=always",
            "fetch",
            "--quiet",
            "--no-tags",
            `file://${join(before, "host.git")}`,
            "+refs/hypha/checkpoint:refs/hypha/checkpoint",
          ]);
        if (!(await here())) await verify().catch(() => {});
        // Gone everywhere: the progress is then counted from the default branch.
        if (!(await here())) started = undefined;
      }
    } else if (checkpoint.taken) await verify();
  }
  if (from.length) {
    // As the remote has them, when it does: the machine that ran each task put its branch there if it shares.
    const there = (await far(["ls-remote", "--heads", "origin", ...from.map((b) => `refs/heads/${b}`)]))
      .split("\n")
      .filter(Boolean)
      .map((l) => l.split("\t")[1]!);
    if (there.length) await far(fetching(there.map((r) => `+${r}:${r}`)), MOVING_MS);
    // One that is not on the remote may be in the person's checkout, where a host whose push was refused leaves a
    // task's branch at its end. The clone above brought every branch of the checkout, so that one is here already.
    const found: string[] = [];
    for (const b of from) if (await has(b)) found.push(b);
    // A task that was begun already holds what it started from: it goes on with whichever of them are still to be had.
    const missing = from.find((b) => !found.includes(b));
    if (missing && !begun)
      throw new GitError(
        `this task starts from the branch ${missing}, which is neither on the project's remote nor in this machine's checkout. The host that ran that task could not push it to the remote (its page says why), so only that machine can go on from it`,
      );
    from = found;
  }
  if (changes) {
    const [latest = ""] = changes.branches,
      local = async (b: string) => ((await has(b)) ? await git(hostGit, ["rev-parse", `refs/heads/${b}`]) : undefined),
      left = changes.here && changes.folder ? join(changes.folder, "host.git") : "";
    // The clone brought the checkout's branches: where a push was refused, that is where the commits are. The checkout
    // does not get them while it has that branch checked out: then the task's folder has the work as it was finished.
    if (left && existsSync(left)) {
      const copy = "refs/hypha/finished";
      await git(hostGit, [
        "-c",
        "protocol.file.allow=always",
        "fetch",
        "--quiet",
        "--no-tags",
        `file://${left}`,
        `+refs/heads/${latest}:${copy}`,
      ]);
      if (!(await within(hostGit, copy, `refs/heads/${latest}`)))
        await git(hostGit, ["update-ref", `refs/heads/${latest}`, copy]);
      await git(hostGit, ["update-ref", "-d", copy]);
    }
    const kept = changes.here ? await local(latest) : undefined;
    const there = (await far(["ls-remote", "--heads", "origin", ...changes.branches.map((b) => `refs/heads/${b}`)]))
      .split("\n")
      .filter(Boolean)
      .map((l) => l.split("\trefs/heads/")[1]!);
    if (there.length) await far(fetching(there.map((b) => `+refs/heads/${b}:refs/heads/${b}`)), MOVING_MS);
    // Its owner may have put it on the remote since, and others may have gone on from there.
    if (kept && !(there.includes(latest) && (await within(hostGit, kept, `refs/heads/${latest}`))))
      await git(hostGit, ["update-ref", `refs/heads/${latest}`, kept]);
    if (changes.here && !begun && !(await has(latest)))
      throw new GitError(
        `the work to be changed is on the branch ${latest}, which its host could not push to the project's remote, and this machine's checkout has no branch of that name`,
      );
    // It starts from the latest. Somebody may have added to the branch of the pull request since: then from there.
    // What is no longer on the remote was merged or removed, also when the checkout has an old copy of it.
    const whole = changes.branches.filter((b) => there.includes(b) || (kept && b === latest));
    let first = whole[0];
    if (!begun) for (const b of there) if (first && (await within(hostGit, first, b))) first = b;
    // What one of them holds that this task's branch will not is there to be merged.
    const mineNow = begun ? branch : first;
    from = first ? [first] : [];
    for (const b of whole) if (mineNow && (await has(b)) && !(await within(hostGit, b, mineNow))) from.push(b);
  }
  // A task that was begun is not started again; a new one starts from the first branch it was given, or the base.
  const start = from[0] ?? base;
  if (!begun) await git(hostGit, ["branch", branch, checkpoint?.commit ?? start]);
  const baseAt =
    started ??
    // Finished work's branch may have moved since a change to it was begun: that one began where the two part.
    (changes && begun && from.length
      ? await git(hostGit, ["merge-base", `refs/heads/${start}`, `refs/heads/${branch}`])
      : await git(hostGit, ["rev-parse", `refs/heads/${start}`]));

  // The last setting for each key wins. A name can itself contain a newline, so ask git to end each
  // setting with a zero byte. No signing key is inside a task.
  const identity = await tryGit(p.path, ["config", "--null", "--get-regexp", "^user\\.(name|email)$"]);
  let name = "",
    email = "";
  for (const setting of identity.split("\0")) {
    const [key, ...lines] = setting.split("\n");
    if (key === "user.name") name = lines.join("\n").trim();
    if (key === "user.email") email = lines.join("\n").trim();
  }
  await git(
    null,
    [
      "clone",
      "--no-hardlinks",
      "--quiet",
      "--branch",
      branch,
      "-c",
      `user.name=${name || "Hypha"}`,
      "-c",
      `user.email=${email || "hypha@localhost"}`,
      "-c",
      "commit.gpgsign=false",
      "-c",
      "tag.gpgsign=false",
      hostGit,
      dir,
    ],
    600_000,
  );
  // Only the host's repository uses the owner's remote as configured.
  const url = URL.parse(p.remote);
  let display = isAbsolute(p.remote) ? p.remote : "";
  if (url && p.remote.includes("://") && ["http:", "https:", "ssh:", "git:", "file:"].includes(url.protocol)) {
    url.username = url.password = url.search = url.hash = "";
    display = url.href;
  } else {
    // The SCP form has no password field. Keep the host and path for display.
    const scp = p.remote.match(/^(?:[^@/:]+@)?([\w.-]+:[^:]+)$/);
    if (scp && !isAbsolute(p.remote)) display = scp[1]!;
  }
  if (display) await git(dir, ["remote", "set-url", "origin", display]);
  else await git(dir, ["remote", "remove", "origin"]);
  return {
    task,
    root,
    dir,
    hostGit,
    branch,
    base,
    baseAt,
    from,
    resumed,
    shared,
    ...(checkpoint && { moved: true }),
    ...(changes && { along: changes.branches }),
  };
}

/** Does the second hold everything that the first does? Not when this repository does not know the first at all. */
const within = (repo: string, a: string, b: string) =>
  git(repo, ["merge-base", "--is-ancestor", a, b]).then(
    () => true,
    () => false,
  );

/** The commits on the task's branch that the project's default branch does not have, newest first. */
export const unmerged = async (w: Work): Promise<string[]> =>
  (await git(w.hostGit, ["log", "--format=%h %s", "-50", `refs/heads/${w.branch}`, `^refs/heads/${w.base}`]))
    .split("\n")
    .filter(Boolean);

/**
 * Put this task's commits on the branches of the finished work it changes too, so that its pull request shows them. Commits
 * are only ever added there: a branch that holds any this task's does not is left as it is. One that is no longer there
 * was merged or taken away, and stays away. Says which have them now, which were left, and which the remote would not
 * let this host add to.
 */
export async function bringAlong(w: Work): Promise<{ at: string; moved: string[]; left: string[]; refused: string[] }> {
  const at = await git(w.hostGit, ["rev-parse", `refs/heads/${w.branch}`]),
    out = { at, moved: [] as string[], left: [] as string[], refused: [] as string[] };
  if (!w.along?.length || w.shared[w.branch] !== at) return out;
  const origin = await git(w.hostGit, ["remote", "get-url", "origin"]);
  const look = async (branches: string[]) =>
    (
      await during(
        origin,
        git(w.hostGit, ["ls-remote", "--heads", "origin", ...branches.map((b) => `refs/heads/${b}`)], 60_000),
      )
    )
      .split("\n")
      .filter(Boolean)
      .map((l) => l.split("\trefs/heads/") as [sha: string, branch: string]);
  for (const [was, b] of await look(w.along)) {
    let now: string | undefined = was;
    const adds = was !== at && (await within(w.hostGit, was, at));
    if (adds)
      // Only from where it was just seen, so that git neither makes it again nor goes over what came meanwhile.
      now = await during(
        origin,
        git(
          w.hostGit,
          ["push", "--quiet", "origin", `--force-with-lease=refs/heads/${b}:${was}`, `${at}:refs/heads/${b}`],
          600_000,
        ),
      ).then(
        () => at,
        async () => (await look([b]))[0]?.[0],
      );
    if (now) out[now === at ? "moved" : adds && now === was ? "refused" : "left"].push(b);
  }
  return out;
}

export interface Progress {
  /** Commits on the task's branch that what it started from does not have. */
  ahead: number;
  /** The task's branches as they are now: name and commit. */
  heads: Record<string, string>;
  /** One line per commit on the task's branch since it started, newest first. */
  log: string[];
}

/** The task's own commits: those on its branch that nothing it started from has. */
const own = (w: Work) => [`refs/heads/${w.branch}`, `^${w.baseAt}`, ...w.from.slice(1).map((b) => `^refs/heads/${b}`)];

// Only the task's own branches move in the host's copy. Its base and the other tasks' branches were
// fixed when it was made. Keep the last count and log out of the record written for a restart.
const last = new WeakMap<Work, { refs: string; ahead: number; log: string[] }>();

/** Bring what the lead has committed into the host's repository, and say how far it has got. */
export async function collect(w: Work): Promise<Progress> {
  // A file address, so git speaks to `work` as it would to any other machine instead of reaching into its files.
  await git(w.hostGit, [
    "-c",
    "protocol.file.allow=always",
    "fetch",
    "--quiet",
    "--no-tags",
    "--prune",
    `file://${w.dir}`,
    ...mine(w.branch),
  ]);
  const heads: Record<string, string> = {};
  const refs = await git(w.hostGit, [
    "for-each-ref",
    "--format=%(refname:short) %(objectname)",
    `refs/heads/${w.branch}`,
    `refs/heads/${w.branch}.*`,
  ]);
  for (const l of refs.split("\n").filter(Boolean)) {
    const [n, sha] = l.split(" ");
    heads[n!] = sha!;
  }
  const previous = last.get(w);
  if (previous && previous.refs === refs) return { ahead: previous.ahead, heads, log: [...previous.log] };
  const ahead = Number(await git(w.hostGit, ["rev-list", "--count", ...own(w)]));
  const log = (await git(w.hostGit, ["log", "--format=%h %s", "-50", ...own(w)])).split("\n").filter(Boolean);
  last.set(w, { refs, ahead, log: [...log] });
  return { ahead, heads, log };
}

/**
 * Put the task's branches on the remote, so the work outlives this machine. Returns what is there afterwards.
 * A branch is replaced only if the remote still has what this host last put there: if another machine has
 * taken the task over and moved it on, git refuses, and this throws. `save` writes the work down.
 */
export async function share(w: Work, mayPush = () => true, save = () => {}): Promise<Progress> {
  const now = await collect(w);
  await arrived(w);
  for (let again = false; ; again = true) {
    const moved = Object.entries(now.heads).filter(([b, sha]) => w.shared[b] !== sha);
    if (!moved.length || !mayPush()) return now;
    w.sent ??= {};
    for (const [b, sha] of moved) w.sent[b] = [...(w.sent[b] ?? []).filter((x) => x !== sha), sha];
    save();
    try {
      await during(
        await tryGit(w.hostGit, ["remote", "get-url", "origin"]),
        git(
          w.hostGit,
          [
            "push",
            "--quiet",
            "origin",
            // What was written down, by its own name: the branch may have moved on since.
            ...moved.flatMap(([b, sha]) => [
              `--force-with-lease=refs/heads/${b}:${w.shared[b] ?? ""}`,
              `${sha}:refs/heads/${b}`,
            ]),
          ],
          600_000,
        ),
      );
    } catch (e) {
      // One of this host's own that was still on its way may have arrived just before this one: then this one goes on
      // top of it.
      const had = JSON.stringify(w.shared);
      if (!again && !(e as GitError).network) await arrived(w).catch(() => {});
      if (JSON.stringify(w.shared) === had) throw e;
      continue;
    }
    // Any sent before these can no longer arrive: the remote has not what they were to replace.
    for (const [b, sha] of moved) {
      w.shared[b] = sha;
      delete w.sent[b];
    }
    if (!Object.keys(w.sent).length) delete w.sent;
    return now;
  }
}

/**
 * Before anything goes on in a folder that a run was cut off in: a git that was ended with it may have left its locks,
 * on the index, a branch or HEAD, and git refuses to go past them for ever. Nothing else is at work there.
 */
export function unlock(w: Work): void {
  const free = (dir: string, but?: string) => {
    for (const x of readdirSync(dir, { withFileTypes: true }))
      if (x.isDirectory()) x.name === but || free(join(dir, x.name));
      else if (x.name.endsWith(".lock")) rmSync(join(dir, x.name), { force: true });
  };
  // Not through a link: what a lead put in its place is not this task's to clear up.
  for (const git of [join(w.dir, ".git"), w.hostGit])
    if (lstatSync(git, { throwIfNoEntry: false })?.isDirectory()) free(git, "objects");
}

/** Look on the remote for what this host has sent and never heard of. What is there is counted as shared. */
export async function arrived(w: Work): Promise<void> {
  if (!w.sent) return;
  const there = await during(
    await tryGit(w.hostGit, ["remote", "get-url", "origin"]),
    git(w.hostGit, ["ls-remote", "--heads", "origin", ...Object.keys(w.sent).map((b) => `refs/heads/${b}`)], 60_000),
  );
  for (const l of there.split("\n").filter(Boolean)) {
    const [sha, ref] = l.split("\t"),
      b = ref!.replace("refs/heads/", ""),
      at = (w.sent[b] ?? []).indexOf(sha!);
    if (at < 0) continue;
    w.shared[b] = sha!;
    // Those sent before it can no longer arrive. One sent after it still may.
    w.sent[b] = w.sent[b]!.slice(at + 1);
    if (!w.sent[b].length) delete w.sent[b];
  }
  if (!Object.keys(w.sent).length) delete w.sent;
}

/** Is a pull request open on the remote from where the task's branch is now? Only remotes that list them as refs can say. */
export async function pullRequest(w: Work): Promise<boolean> {
  const at = await tryGit(w.hostGit, ["rev-parse", `refs/heads/${w.branch}`]);
  if (!at) return false;
  // GitHub takes some seconds to show there what was pushed to a pull request's branch.
  for (let tries = 1; ; tries++) {
    const open = await git(w.hostGit, ["ls-remote", "origin", "refs/pull/*/head"], 60_000).catch(() => null);
    if (open?.split("\n").some((l) => l.startsWith(at))) return true;
    if (open === null || tries === 5) return false;
    await Bun.sleep(2_000);
  }
}

/** Give the person's own checkout the task's branch, to look at or merge. Their work tree is not touched. */
export async function handBack(p: Project, w: Work): Promise<boolean> {
  // Refused by git if they have that branch checked out; then it is left alone.
  return await git(p.path, [
    "fetch",
    "--quiet",
    "--no-tags",
    w.hostGit,
    `+refs/heads/${w.branch}:refs/heads/${w.branch}`,
  ]).then(
    () => true,
    () => false,
  );
}

/** A folder that may go, by its name alone: `T-n.<time>.old`. */
const OLD = /^T-\d+(?:\.before)?\.\d+\.old$/;

/**
 * Do away with a folder nobody needs any more. It gets a name that says so first, in one step, and is emptied then: a
 * host that stops in between leaves something that can go whoever finds it, and never a part of a folder that looks
 * like one still in use. A folder that some program is in cannot be moved on Windows, and a helper that a plugin of the
 * harness leaves running for some seconds is enough: then nothing of it is touched, and why is the answer.
 */
export function discard(root: string): string | null {
  if (!existsSync(root)) return null;
  let at = Date.now();
  while (existsSync(`${root}.${at}.old`)) at++;
  const old = `${root}.${at}.old`;
  try {
    renameSync(root, old);
  } catch (e) {
    return String((e as Error).message);
  }
  try {
    syncFolder(join(root, "..")); // The name first: a machine that loses its power must not find a part under the old one.
    remove(old);
  } catch {
    // Emptied at the next clearing up.
  }
  return null;
}

/** Remove what is left of the folders that were done away with. */
export function emptyOld(tasksDir: string): void {
  for (const n of existsSync(tasksDir) ? readdirSync(tasksDir) : [])
    if (OLD.test(n))
      try {
        syncFolder(tasksDir); // As above: it may be here because that could not be done then.
        remove(join(tasksDir, n));
      } catch {
        // Something in it is still held: tried again at the next look.
      }
}

// ---------- clearing up ----------

/** What this host put on a remote for one task: kept after the task's folder has gone, so it can be cleared up. */
interface Shared {
  task: string;
  project: string;
  remote: string;
  path: string;
  branches: Record<string, string>;
}

const note = (ledger: string, rec: Shared): void => {
  mkdirSync(ledger, { recursive: true, mode: 0o700 });
  const f = join(ledger, `${rec.task}.json`);
  writeFileSync(`${f}.tmp`, JSON.stringify(rec), { mode: 0o600 });
  renameSync(`${f}.tmp`, f);
};

/** Note what this host has put on the remote for a task. */
export function remember(ledger: string, p: Project, w: Work): void {
  if (!Object.keys(w.shared).length) return;
  note(ledger, { task: w.task, project: p.name, remote: p.remote, path: p.path, branches: w.shared });
}

/**
 * Note where this host has put a finished task's own branch since. It stays that task's to clear up: it goes when it is
 * merged, whatever becomes of the task that moved it and of that one's branch.
 */
export function rememberMoved(ledger: string, p: Project, task: string, at: string): void {
  const f = join(ledger, `${task}.json`),
    had = existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")) as Shared) : undefined;
  note(ledger, {
    task,
    project: p.name,
    remote: p.remote,
    path: p.path,
    branches: { ...had?.branches, [branchOf(task)]: at },
  });
}

export interface Swept {
  task: string;
  project: string;
  branches: string[];
  why: "merged" | "expired";
}

/**
 * Take off the remotes what this host put there and nobody needs any more:
 * a completed task's branches once everything on every branch is in the project's default branch (merged any way,
 * a squash included: merging it again would change nothing), and a failed or cancelled task's after `keepMs`, as is
 * work on a helper's branch that the lead never took.
 * A host clears only what it put there itself, and only while the remote still has exactly that: a branch
 * another machine moved on, or one of the same name from somewhere else, is never touched.
 */
export async function sweep(
  ledger: string,
  o: {
    stateOf(task: string): Promise<Pick<Task, "state" | "updatedAt" | "handoff"> | null>;
    running(task: string): boolean;
    keepMs: number;
    scratch: string;
    now?: number;
    log?(text: string): void;
  },
): Promise<Swept[]> {
  const out: Swept[] = [];
  if (!existsSync(ledger)) return out;
  for (const name of readdirSync(ledger).filter((n) => n.endsWith(".json"))) {
    const f = join(ledger, name);
    try {
      const rec = JSON.parse(readFileSync(f, "utf8")) as Shared,
        main = branchOf(rec.task);
      if (o.running(rec.task)) continue;
      const t = await o.stateOf(rec.task);
      if (!t || !isTerminal(t.state)) continue;
      // The handback card still points to these branches even after a run ends or fails.
      // The hub counts the task from there again.
      if (t.handoff === "open") continue;
      const old = (o.now ?? Date.now()) - t.updatedAt > o.keepMs;
      const there = new Map(
        (await git(null, ["ls-remote", "--heads", rec.remote, ...Object.keys(rec.branches)], 60_000))
          .split("\n")
          .filter(Boolean)
          .map((l) => {
            const [sha, ref] = l.split("\t");
            return [ref!.replace("refs/heads/", ""), sha!] as const;
          }),
      );
      const still = Object.entries(rec.branches).filter(([b, sha]) => there.get(b) === sha);
      if (!still.length) {
        rmSync(f);
        continue;
      }

      let go: [string, string][] = [],
        why: Swept["why"] = "merged";
      if (t.state === "completed") {
        const stands = there.has(main);
        if (stands && rec.branches[main] !== there.get(main)) continue;
        if (await merged(o.scratch, rec, still)) go = still;
        // What a lead left on a helper's branch is not rubbish at once, nor kept for ever once its own is done with.
        else if (old && (!stands || (await merged(o.scratch, rec, [[main, rec.branches[main]!]])))) {
          go = still;
          why = "expired";
        }
      } else if (old) {
        go = still;
        why = "expired";
      }
      if (!go.length) continue;

      // From a repository of the host's own: git pushes only from inside one, wherever the host was started.
      await git(
        await scratchFor(o.scratch, rec),
        [
          "push",
          "--quiet",
          rec.remote,
          ...go.flatMap(([b, sha]) => [`--force-with-lease=refs/heads/${b}:${sha}`, `:refs/heads/${b}`]),
        ],
        120_000,
      );
      out.push({ task: rec.task, project: rec.project, branches: go.map(([b]) => b), why });
      rmSync(f);
    } catch (e) {
      o.log?.(
        `${name.replace(".json", "")}: ${String((e as Error).message ?? e).slice(0, 200)}`,
      ); /* tried again next time */
    }
  }
  return out;
}

/** A repository of the host's own for looking at a project's remote. */
async function scratchFor(scratch: string, rec: Shared): Promise<string> {
  const repo = join(scratch, `${rec.project.replace(/[^A-Za-z0-9._-]/g, "__")}.git`);
  if (!existsSync(repo)) {
    mkdirSync(scratch, { recursive: true, mode: 0o700 });
    await git(null, ["init", "--quiet", "--bare", repo]);
    // Read what the owner's checkout already has, so little is downloaded. Nothing is written there.
    const objects = await tryGit(rec.path, ["rev-parse", "--path-format=absolute", "--git-path", "objects"]);
    if (objects) writeFileSync(join(repo, "objects", "info", "alternates"), objects + "\n");
  }
  return repo;
}

/** A helper may have the only copy of work the lead never merged, even if the lead's branch is gone. */
async function merged(scratch: string, rec: Shared, branches: [string, string][]): Promise<boolean> {
  const repo = await scratchFor(scratch, rec);
  const tips = [...new Map(branches.map(([branch, sha]) => [sha, branch]))];
  await git(
    repo,
    [
      "fetch",
      "--quiet",
      "--no-tags",
      rec.remote,
      "+HEAD:refs/sweep/base",
      ...tips.map(([, branch], i) => `+refs/heads/${branch}:refs/sweep/it-${i}`),
    ],
    600_000,
  );
  const base = await git(repo, ["rev-parse", "refs/sweep/base^{tree}"]);
  for (const [i, [sha]] of tips.entries()) {
    const ref = `refs/sweep/it-${i}`;
    if ((await git(repo, ["rev-parse", ref])) !== sha) return false;
    const result = await tryGit(repo, ["merge-tree", "--write-tree", "refs/sweep/base", ref]);
    if (result.split("\n")[0] !== base) return false;
  }
  return true;
}
