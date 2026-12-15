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
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join } from "node:path";
import { isTerminal, type TaskState } from "@hypha/protocol";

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
  base: string;
  /** The commit of the base the work started from. */
  baseAt: string;
  /** True when the branch was already on the remote: someone began this task. */
  resumed: boolean;
  /** Where each of the task's branches was on the remote when this host last looked or pushed. */
  shared: Record<string, string>;
}

export class GitError extends Error {}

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

async function git(cwd: string | null, args: string[], ms = 120_000): Promise<string> {
  const p = Bun.spawn(["git", ...(cwd ? ["-C", cwd] : []), ...args], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
  const timer = setTimeout(() => p.kill(), ms);
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  clearTimeout(timer);
  if (code !== 0) throw new GitError(`git ${args[0]}: ${err.trim().split("\n").slice(-3).join(" ") || `exit ${code}`}`);
  return out.trim();
}
const tryGit = (cwd: string | null, args: string[], ms?: number) => git(cwd, args, ms).catch(() => "");

/** `owner/name` from a remote's address, whatever its form. */
export const nameOf = (remote: string) =>
  remote
    .trim()
    .replace(/\/+$/, "")
    .replace(/\.git$/, "")
    .split(/[/:\\]/) // a remote that is a folder on Windows is written with backslashes
    .slice(-2)
    .join("/");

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

/**
 * The checkouts under these folders (the folder itself, or one level down) that have a remote, and the folders
 * that could not be looked in. One folder that cannot be read never hides the projects in the others.
 */
export async function found(roots: string[]): Promise<{ projects: Project[]; unread: Unread[] }> {
  const projects: Project[] = [],
    unread: Unread[] = [];
  for (const root of roots) {
    // Read against whatever folder the host happened to be started in, a short path would name a different
    // folder from one start to the next.
    if (!isAbsolute(root)) {
      unread.push({ folder: root, why: "give the folder's full path, from the top" });
      continue;
    }
    let inside: string[];
    try {
      inside = readdirSync(root, { withFileTypes: true })
        .filter((d) => d.isDirectory() && !d.name.startsWith("."))
        .map((d) => join(root, d.name));
    } catch (e) {
      unread.push({ folder: root, why: unreadable(e) });
      continue;
    }
    for (const path of [root, ...inside]) {
      if (!existsSync(join(path, ".git"))) continue;
      const remote = await tryGit(path, ["remote", "get-url", "origin"]);
      const name = nameOf(remote);
      if (remote && !projects.some((p) => p.name.toLowerCase() === name.toLowerCase()))
        projects.push({ name, path, remote });
    }
  }
  return { projects, unread };
}

/** The checkouts under these folders. A folder that cannot be looked in is left out: `found` says which. */
export const projects = async (roots: string[]): Promise<Project[]> => (await found(roots)).projects;

export const branchOf = (task: string) => `hypha/${task.toLowerCase()}`;
/** The task's own branch and its workers'. */
const mine = (branch: string) => [
  `+refs/heads/${branch}:refs/heads/${branch}`,
  `+refs/heads/${branch}.*:refs/heads/${branch}.*`,
];

/** Make a task's copy under `root`. If the task's branch is already on the remote, the copy starts from it. */
export async function prepare(p: Project, task: string, root: string, base?: string): Promise<Work> {
  const hostGit = join(root, "host.git"),
    dir = join(root, "work"),
    branch = branchOf(task);
  // A copy left here by an earlier run of this task may hold commits that reached nowhere else. It is set
  // aside, and what it has is brought into the new copy below.
  const before = existsSync(join(root, "work")) ? `${root}.before` : null;
  if (before) {
    remove(before);
    renameSync(root, before);
  } else remove(root);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  // From the person's checkout, which is on this machine and is the owner's: quick, and nothing is downloaded twice.
  // Copied, not linked: nothing in a task's folder shares a file with the checkout.
  await git(null, ["clone", "--bare", "--no-hardlinks", "--quiet", p.path, hostGit], 600_000);
  await git(hostGit, ["remote", "set-url", "origin", p.remote]);
  if (!base)
    base = (await git(hostGit, ["ls-remote", "--symref", "origin", "HEAD"])).match(
      /^ref: refs\/heads\/(\S+)\s+HEAD/m,
    )?.[1];
  if (!base) throw new GitError(`could not tell which branch ${p.name} starts from`);
  await git(hostGit, ["fetch", "--quiet", "--no-tags", "origin", `+refs/heads/${base}:refs/heads/${base}`], 600_000);
  let resumed = (await git(hostGit, ["ls-remote", "--heads", "origin", branch, `${branch}.*`])) !== "";
  if (resumed) await git(hostGit, ["fetch", "--quiet", "--no-tags", "origin", ...mine(branch)], 600_000);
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
    remove(before);
    resumed ||= (await tryGit(hostGit, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`])) !== "";
  }
  if (!(await tryGit(hostGit, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`])))
    await git(hostGit, ["branch", branch, base]);
  const baseAt = await git(hostGit, ["rev-parse", `refs/heads/${base}`]);

  await git(null, ["clone", "--no-hardlinks", "--quiet", "--branch", branch, hostGit, dir], 600_000);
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
  // Commits are made in the owner's name, as in their own checkout. Nothing is signed: no key is inside a task.
  for (const key of ["user.name", "user.email"]) {
    const v = (await tryGit(p.path, ["config", key])) || (key === "user.name" ? "Hypha" : "hypha@localhost");
    await git(dir, ["config", key, v]);
  }
  await git(dir, ["config", "commit.gpgsign", "false"]);
  await git(dir, ["config", "tag.gpgsign", "false"]);
  return { task, root, dir, hostGit, branch, base, baseAt, resumed, shared };
}

export interface Progress {
  /** Commits on the task's branch that the base does not have. */
  ahead: number;
  /** The task's branches as they are now: name and commit. */
  heads: Record<string, string>;
  /** One line per commit on the task's branch since the base, newest first. */
  log: string[];
}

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
  for (const l of (
    await git(w.hostGit, [
      "for-each-ref",
      "--format=%(refname:short) %(objectname)",
      `refs/heads/${w.branch}`,
      `refs/heads/${w.branch}.*`,
    ])
  )
    .split("\n")
    .filter(Boolean)) {
    const [n, sha] = l.split(" ");
    heads[n!] = sha!;
  }
  const ahead = Number(await git(w.hostGit, ["rev-list", "--count", `${w.baseAt}..refs/heads/${w.branch}`]));
  const log = (await git(w.hostGit, ["log", "--format=%h %s", "-50", `${w.baseAt}..refs/heads/${w.branch}`]))
    .split("\n")
    .filter(Boolean);
  return { ahead, heads, log };
}

/**
 * Put the task's branches on the remote, so the work outlives this machine. Returns what is there afterwards.
 * A branch is replaced only if the remote still has what this host last put there: if another machine has
 * taken the task over and moved it on, git refuses, and this throws.
 */
export async function share(w: Work, mayPush = () => true): Promise<Progress> {
  const now = await collect(w),
    moved = Object.entries(now.heads).filter(([b, sha]) => w.shared[b] !== sha);
  if (moved.length && mayPush()) {
    await git(
      w.hostGit,
      [
        "push",
        "--quiet",
        "origin",
        ...moved.flatMap(([b]) => [
          `--force-with-lease=refs/heads/${b}:${w.shared[b] ?? ""}`,
          `refs/heads/${b}:refs/heads/${b}`,
        ]),
      ],
      600_000,
    );
    for (const [b, sha] of moved) w.shared[b] = sha;
  }
  return now;
}

/** Is a pull request open on the remote from where the task's branch is now? Only remotes that list them as refs can say. */
export async function pullRequest(w: Work): Promise<boolean> {
  const at = await tryGit(w.hostGit, ["rev-parse", `refs/heads/${w.branch}`]);
  return (
    at !== "" &&
    (await tryGit(w.hostGit, ["ls-remote", "origin", "refs/pull/*/head"], 60_000))
      .split("\n")
      .some((l) => l.startsWith(at))
  );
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

export const discard = (w: Work) => remove(w.root);

// ---------- clearing up ----------

/** What this host put on a remote for one task: kept after the task's folder has gone, so it can be cleared up. */
interface Shared {
  task: string;
  project: string;
  remote: string;
  path: string;
  branches: Record<string, string>;
}

/** Note what this host has put on the remote for a task. */
export function remember(ledger: string, p: Project, w: Work): void {
  if (!Object.keys(w.shared).length) return;
  mkdirSync(ledger, { recursive: true, mode: 0o700 });
  const f = join(ledger, `${w.task}.json`),
    rec: Shared = { task: w.task, project: p.name, remote: p.remote, path: p.path, branches: w.shared };
  writeFileSync(`${f}.tmp`, JSON.stringify(rec), { mode: 0o600 });
  renameSync(`${f}.tmp`, f);
}

export interface Swept {
  task: string;
  project: string;
  branches: string[];
  why: "merged" | "expired";
}

/**
 * Take off the remotes what this host put there and nobody needs any more:
 * a completed task's branches once everything on its branch is in the project's default branch (merged any way,
 * a squash included: merging it again would change nothing), and a failed or cancelled task's after `keepMs`.
 * A host clears only what it put there itself, and only while the remote still has exactly that: a branch
 * another machine moved on, or one of the same name from somewhere else, is never touched.
 */
export async function sweep(
  ledger: string,
  o: {
    stateOf(task: string): Promise<{ state: TaskState; updatedAt: number } | null>;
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
      if (t.state !== "completed") {
        if ((o.now ?? Date.now()) - t.updatedAt > o.keepMs) {
          go = still;
          why = "expired";
        }
      } else if (!there.has(main))
        go = still; // its workers' branches: the lead took from them what it wanted
      else if (rec.branches[main] === there.get(main) && (await merged(o.scratch, rec, main))) go = still;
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

/** Would merging the branch into the project's default branch change nothing? */
async function merged(scratch: string, rec: Shared, branch: string): Promise<boolean> {
  const repo = await scratchFor(scratch, rec);
  await git(
    repo,
    ["fetch", "--quiet", "--no-tags", rec.remote, "+HEAD:refs/sweep/base", `+refs/heads/${branch}:refs/sweep/it`],
    600_000,
  );
  if ((await git(repo, ["rev-parse", "refs/sweep/it"])) !== rec.branches[branch]) return false;
  const result = (await tryGit(repo, ["merge-tree", "--write-tree", "refs/sweep/base", "refs/sweep/it"])).split(
    "\n",
  )[0];
  return !!result && result === (await git(repo, ["rev-parse", "refs/sweep/base^{tree}"]));
}
