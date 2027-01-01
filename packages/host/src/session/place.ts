// What this machine knows that a session needs: its sign-in, which project a folder is, what that project's
// person chose, and a small record of each session that is listed. All of it is where 0.4.0 kept it, so nobody
// signs in or chooses again.
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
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
function earlier(name: string): string[] {
  const dir = join(home(), "codex");
  if (!existsSync(dir)) return [];
  const encoded = encodeURIComponent(name).toLowerCase();
  return readdirSync(dir)
    .filter((file) => file.toLowerCase() === encoded)
    .map((file) => join(dir, file));
}

/** A clone can spell the same remote differently. Keep the most private choice
 * across both stores until the person replaces it. An old "asked" chose nothing. */
export function chosen(name: string): Mode | null {
  const project = name.toLowerCase();
  const choices = new Set<string>();
  for (const line of read(projects()).split("\n")) {
    const [p, m] = line.split("\t");
    if (p?.toLowerCase() === project && m) choices.add(m.trim());
  }
  for (const file of earlier(name)) choices.add(read(file));
  return choices.has("off") ? "off" : choices.has("listed") ? "listed" : choices.has("reachable") ? "reachable" : null;
}

const every = () => join(home(), "session-default");
export function defaultMode(): Mode {
  const mode = read(every());
  return isMode(mode) ? mode : "reachable";
}

export function choose(name: string | null, mode: Mode): void {
  mkdirSync(home(), { recursive: true, mode: 0o700 });
  if (!name) return write(every(), mode + "\n");
  const others = read(projects())
    .split("\n")
    .filter((l) => l && l.split("\t")[0]?.toLowerCase() !== name.toLowerCase());
  write(projects(), [...others, `${name}\t${mode}`].join("\n") + "\n");
  for (const file of earlier(name)) rmSync(file, { force: true });
}

/** Two sessions may be the first on this machine at once. Only one can make the file. */
export function firstDefault(): boolean {
  try {
    writeFileSync(join(home(), "session-notice"), "", { flag: "wx", mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}

// ---------- who launched this session ----------

/** What an environment says of one session: who launched it, its name, its mode, the host's task it is. */
const OF_ONE = /^(BAGGAGE|ROUTR_WORKER|HYPHA_(AGENT|MODE|TASK_ID))$/i;
export const speaksOfOne = (env: NodeJS.ProcessEnv): boolean =>
  Object.entries(env).some(([name, value]) => value && OF_ONE.test(name));

/**
 * What counts of the environment of a harness that may run many sessions in one server, whose environment is
 * then that of the terminal it was started from. A mode there only limits what the project allows, whoever's it
 * is: so no mistake about that ever shows a session its project keeps private. The rest is left out where the
 * environment is `shared`. Where that is unknown, what can only hold a session back stays: a worker is only
 * listed, and a host's task takes no part of its own.
 */
export function trusted(
  env: NodeJS.ProcessEnv,
  shared: boolean | "unknown",
): { env: NodeJS.ProcessEnv; atMost?: Mode } {
  const mode = env.HYPHA_MODE,
    out = shared === true ? OF_ONE : shared ? /^HYPHA_(AGENT|MODE)$/i : /^HYPHA_MODE$/i;
  return {
    env: Object.fromEntries(Object.entries(env).filter(([name]) => !out.test(name))),
    ...(mode && { atMost: isMode(mode) ? mode : "off" }),
  };
}

/** W3C Baggage members can have properties after the value. Decode only the value, once. */
function baggage(env: NodeJS.ProcessEnv, key: string): string {
  for (const member of (env.BAGGAGE ?? "").split(",")) {
    const pair = member.split(";")[0]!,
      at = pair.indexOf("=");
    if (at < 0 || pair.slice(0, at).trim() !== key) continue;
    try {
      return decodeURIComponent(pair.slice(at + 1).trim());
    } catch {
      return "";
    }
  }
  return "";
}

/** The start of a session's id, as it stands in a mark: enough to tell a session's own mark from its launcher's. */
export const short = (session: string) =>
  session
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .slice(0, 4);

/**
 * Null means independent. A worker can have a launcher whose name this machine never learned: routr's mark says
 * only that an agent started this session, for when the baggage had no room for which one or it was not known.
 */
export function launcher(env: NodeJS.ProcessEnv, session: string, harnesses: string[]): string | null {
  return carried(env, session, harnesses) ?? (env.ROUTR_WORKER === "1" ? "" : null);
}

/** The launcher as the baggage tells it. */
function carried(env: NodeJS.ProcessEnv, session: string, harnesses: string[]): string | null {
  const agent = baggage(env, "hypha.agent");
  if (/^[a-z0-9][a-z0-9-]*$/.test(agent)) return session && baggage(env, "hypha.sid") === short(session) ? null : agent;
  const id = baggage(env, "gen_ai.conversation.id");
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,255}$/.test(id) || id === session) return null;
  for (const harness of harnesses) {
    const e = entry(key(harness, id));
    if (e && !e.off && !e.lost) return e.agent;
  }
  return "";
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
export type Entry = {
  /** False is positive evidence of an interactive session, even for a later
   * hook that was given no rollout to read. */
  headless?: boolean;
  /** A worker keeps its launcher even after the harness installs the worker's own baggage.
   * An empty name is a worker whose launcher was not known. */
  lead?: string;
} & (
  | { off: true; project: string; provisional?: true }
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
      /** The task's id in the environment of the server it runs in, which is not its own (index.ts, `whose`). */
      aside?: string;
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
      /** The same of the few lines every session is given with its first news. Absent: given by a program that kept none. */
      ways?: string;
      /** The last news given to this session. False means the hub is older and has none to give. */
      seen?: string | false;
      /** The hub did not answer for news. It is not asked again before this. */
      askAfter?: number;
      /** When work was last shown during a turn, across waiter changes. */
      newsAt?: number;
    }
);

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

/** Whose worker its record says a session is. A record from before the name was kept still says that it was one. */
export const origin = (e: Entry | null): string | null => e?.lead ?? (e && !e.off && e.kind === "worker" ? "" : null);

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

/** A resumed worker may have no baggage at all. Retain only its origin, never
 * a live registration, until the ordinary sweep or an uninstall. */
export function finish(k: string, e: Entry | null) {
  forget(k);
  if (e && (e.lead !== undefined || (!e.off && e.kind === "worker")))
    record(k, { off: true, project: e.project, lead: origin(e) ?? "" });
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
export const turn = (k: string, what: string, mine: string = crypto.randomUUID()) => {
  const path = join(folder(), `${k}.${what.replace(/[^A-Za-z0-9-]/g, "")}`);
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

/** A prompt begins a turn. Stop ends it, but an interruption can skip Stop, so this
 * alone never entitles a waiter to interrupt a session. */
export function active(k: string, id?: string) {
  const path = join(folder(), k + ".active");
  if (id === undefined) return read(path);
  if (id) write(path, id);
  else rmSync(path, { force: true });
  return id;
}

/** The last call the harness's own check refused. Read once, and only for the prompt it came from. */
export function blocked(k: string, prompt = "", call?: { call: string; why: string }) {
  const path = join(folder(), k + ".blocked");
  if (call) return void write(path, JSON.stringify({ prompt, ...call }));
  const text = read(path);
  if (!text) return;
  rmSync(path, { force: true });
  try {
    const kept = JSON.parse(text) as { prompt: string; call: string; why: string };
    return kept.prompt === prompt ? kept : undefined;
  } catch {
    return undefined;
  }
}

/** Only the shell needs the literal id. It has no way to hash it without starting a program. */
export function flag(event: "rearm" | "news", session: string, needed: boolean): boolean {
  if (!/^[\w-]{1,128}$/.test(session)) return false;
  const path = join(folder(), `${event}-${session}`);
  if (needed) write(path, "");
  else {
    try {
      unlinkSync(path);
    } catch {
      return false;
    }
  }
  return true;
}

/** Inbox ids increase at the hub. Keep the last one shown apart from the session record,
 * which a keeper or a prompt may rewrite, and never keep the words themselves. */
export function delivery(k: string, at: { hub: string; token: string }, agent: string) {
  // One hub numbers each workspace's items on its own, and only the sign-in says which workspace this is.
  const path = join(folder(), `${k}.${sha(JSON.stringify([at.hub, at.token, agent]))}`);
  return {
    lock: path + ".lock",
    shown: () => Number(read(path)) || 0,
    show: (id: number) => write(path, String(id)),
    last: () => Number(read(path + ".time")) || 0,
    interrupt: () => write(path + ".time", String(Date.now())),
    nudged: () => Number(read(path + ".nudge")) || 0,
    nudge: (id: number) => write(path + ".nudge", String(id)),
  };
}
