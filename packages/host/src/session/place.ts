// What this machine knows that a session needs: its sign-in, which project a folder is, what that project's
// person chose, and a small record of each session that is listed. All of it is where 0.4.0 kept it, so nobody
// signs in or chooses again.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { basename, join } from "node:path";
import { home, isToken, state } from "../config";

export const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const read = (path: string): string => {
  try {
    return readFileSync(path, "utf8").trim();
  } catch {
    return "";
  }
};
/** Written whole or not at all: beside the file, then moved over it. Only its person may read it. */
function write(path: string, text: string): void {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, text, { mode: 0o600 });
  renameSync(tmp, path);
}

// ---------- the sign-in ----------

/**
 * This machine's sign-in and the hub it was made at, as `hypha-host link` left them. The address is never
 * taken from anywhere else: a sign-in is sent only to the hub that issued it.
 */
export function signIn(): { hub: string; token: string } | null {
  const token = read(join(home(), "token")),
    hub = read(join(home(), "url")).replace(/\/+$/, "");
  return isToken(token) && /^https?:\/\//.test(hub) ? { hub, token } : null;
}

// ---------- the project, and what was chosen for it ----------

export interface Project {
  /** `owner/name` from the remote named origin, whatever its form; a folder without one goes by its own name. */
  name: string;
  remote: boolean;
}

export function project(cwd: string): Project {
  let remote = "";
  try {
    const git = Bun.spawnSync(["git", "remote", "get-url", "origin"], { cwd, stderr: "ignore", timeout: 5000 });
    if (git.success) remote = git.stdout.toString().trim();
  } catch {
    // no git, or no such folder: it goes by its own name
  }
  const parts = remote
    .replace(/\/+$/, "")
    .replace(/\.git$/, "")
    .split(/[/:\\]/)
    .slice(-2);
  if (parts.length === 2 && parts.every((p) => /^[\w.-]+$/.test(p))) return { name: parts.join("/"), remote: true };
  return { name: basename(cwd).replace(/[^\w.-]+/g, "-") || "project", remote: false };
}

/** reachable: listed, and may be written to and offered work. listed: listed, nothing delivered. off: nothing leaves the machine. */
export const MODES = ["reachable", "listed", "off"] as const;
export type Mode = (typeof MODES)[number];
export const isMode = (s: unknown): s is Mode => (MODES as readonly unknown[]).includes(s);

const projects = () => join(home(), "projects");
/** Where the Codex plugin of 0.4.0 kept a choice of its own. Still read, so that nobody chooses again. */
const earlier = (name: string) => join(home(), "codex", encodeURIComponent(name));

/**
 * What was chosen for a project on this machine, for every harness: one line of `<home>/projects`
 * ("<project><TAB><mode>"). `asked`: nothing was chosen, and a session has said so once. Null: nothing yet.
 */
export function chosen(name: string): Mode | "asked" | null {
  let found: string | null = null;
  for (const line of read(projects()).split("\n")) {
    const [p, m] = line.split("\t");
    if (p === name && m) found = m.trim();
  }
  if (isMode(found)) return found;
  const before = read(earlier(name));
  return isMode(before) ? before : found === "asked" ? "asked" : null;
}

export function choose(name: string, mode: Mode | "asked"): void {
  mkdirSync(home(), { recursive: true, mode: 0o700 });
  const others = read(projects())
    .split("\n")
    .filter((l) => l && l.split("\t")[0] !== name);
  write(projects(), [...others, `${name}\t${mode}`].join("\n") + "\n");
  // The one choice is the one above from now on.
  if (mode !== "asked") rmSync(earlier(name), { force: true });
}

// ---------- who launched this session ----------

/** W3C Baggage, as a session that takes part leaves it for what it launches: `hypha.agent` and `hypha.sid`. */
const baggage = (env: NodeJS.ProcessEnv, key: string) =>
  (env.BAGGAGE ?? "")
    .split(",")
    .map((s) => /^\s*hypha\.(\w+)=([a-z0-9-]*)/.exec(s))
    .find((m) => m?.[1] === key)?.[2] ?? "";

/** The start of a session's id, as it stands in a mark: enough to tell a session's own mark from its launcher's. */
export const short = (session: string) =>
  session
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .slice(0, 4);

/** The agent that launched this session. Empty when none did, or when the mark is this session's own. */
export function launcher(env: NodeJS.ProcessEnv, session: string): string {
  const agent = baggage(env, "agent");
  return agent && baggage(env, "sid") !== short(session) ? agent : "";
}

/** What the person is called on this machine: what its shells say, and failing that what the system says. */
export function login(env: NodeJS.ProcessEnv): string {
  if (env.USER || env.USERNAME) return (env.USER || env.USERNAME)!;
  try {
    return userInfo().username;
  } catch {
    return "";
  }
}

// ---------- the record of a session ----------

/**
 * What a session's first hook leaves for its later ones, so that the hook of every prompt reads one small file
 * and asks nothing else. `off`: the session does not take part, and its hooks do nothing.
 */
export type Entry =
  | { off: true; project: string }
  | {
      off?: never;
      /** The name the hub gave. */
      agent: string;
      kind: "session" | "worker";
      project: string;
      mode: "reachable" | "listed";
      hub: string;
      /** What it was listed as: the hub, the sign-in and the choice, hashed. When any changes, this no longer holds. */
      as: string;
      /** The batch an idle session was last nudged about, where waking carries no words. */
      nudged?: string;
      /** The harness it runs in, as `--harness` names it. */
      harness?: string;
      /**
       * The number of the session's own process, once a hook has learned it: so that a later session's first
       * hook can say this one ended when its process has gone and it never said so.
       */
      pid?: number;
      /**
       * The hub said this name is another session's now. The session is listed again at its next prompt, and
       * told the name it is given then.
       */
      lost?: true;
      /**
       * A mark of the guidance this session was last given, or was last told had changed. Absent until it is
       * given any.
       */
      guide?: string;
    };

/** A session as the hub is told of it and as its record is filed: nothing of the harness's own id leaves the machine. */
export const key = (harness: string, session: string) => sha(`${harness}\n${session}`).slice(0, 32);
export const listedAs = (at: { hub: string; token: string }, project: string, mode: string) =>
  sha(JSON.stringify([at.hub, at.token, project, mode]));

const folder = () => join(state(), "sessions");
const file = (k: string) => join(folder(), `${k}.json`);

export function entry(k: string): Entry | null {
  try {
    return JSON.parse(readFileSync(file(k), "utf8")) as Entry;
  } catch {
    return null;
  }
}

export function record(k: string, e: Entry): void {
  mkdirSync(folder(), { recursive: true, mode: 0o700 });
  write(file(k), JSON.stringify(e));
}

/** Every session this machine has a record of. */
export function entries(): { k: string; entry: Entry }[] {
  try {
    return readdirSync(folder()).flatMap((f) => {
      const k = /^([0-9a-f]{32})\.json$/.exec(f)?.[1],
        e = k ? entry(k) : null;
      return k && e ? [{ k, entry: e }] : [];
    });
  } catch {
    return [];
  }
}

export function forget(k: string): void {
  for (const f of existsSync(folder()) ? readdirSync(folder()) : [])
    if (f.startsWith(`${k}.`)) rmSync(join(folder(), f), { force: true });
}

/** Records of sessions that never said they ended (a crash, a closed terminal) leave after a week. */
export function sweep(now = Date.now()): void {
  try {
    for (const f of readdirSync(folder())) {
      const path = join(folder(), f);
      if (now - statSync(path).mtimeMs > 7 * 24 * 3600_000) rmSync(path, { force: true });
    }
  } catch {
    // nothing kept yet
  }
}

/**
 * Whose turn it is. A session has one waiter, and each task it holds one keeper: the newest to start takes
 * the turn, and one that finds the turn is no longer its own ends. Nothing is locked and no process is ended
 * by another, so a turn left by a process that died holds nobody up.
 */
export const turn = (k: string, what: string) => {
  const path = join(folder(), `${k}.${what.replace(/[^A-Za-z0-9-]/g, "")}`),
    mine = crypto.randomUUID();
  return {
    take: () => {
      mkdirSync(folder(), { recursive: true, mode: 0o700 });
      write(path, mine);
    },
    mine: () => read(path) === mine,
    leave: () => {
      if (read(path) === mine) rmSync(path, { force: true });
    },
  };
};
