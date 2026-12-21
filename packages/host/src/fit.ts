// Can a harness start where a sandboxed task would start it? Asked only on a host where some task would be
// run in the sandbox: the owner chose that for their own, the host is a pool's, or it keeps a key other people's work
// could run on. Elsewhere every task is the owner's own in the owner's own environment, and nothing is tried.
//
// The host finds a harness on its own PATH, outside any
// sandbox. A sandboxed lead starts inside one, where only part of the home folder is open, and how a harness
// is installed decides whether all of it is in that part: a name on PATH may only start a program kept in a
// folder beside it. So each harness is started once, through the machine's real sandbox, with what a task of
// the owner's own would be given, and asked its version. One that cannot answer leads no sandboxed task here,
// and the owner is told why before a task finds out.
//
// The same trial settles one more thing for a harness whose own folders a task can be held to part of (see
// Narrow in drivers/index.ts): where the harness keeps a session is its own rule, so it is started once more
// with the narrowed folders and no network, and a session's file is looked for where the rule says. When none
// appears there, this machine's tasks with that harness are given all of its folders, as before, and the owner
// is told. A task is never refused or failed over it. A harness with more than one account (accounts.ts) is
// tried so in each folder the owner's tasks may run on: the rule is the harness's, the folder is the account's.
import { existsSync, mkdirSync, readdirSync, realpathSync, rmdirSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import type { Config } from "./config";
import type { Driver, Narrow } from "./drivers";
import { programs } from "./reads";
import type { Running, Sandbox } from "./sandbox";

export interface Unfit {
  harness: string;
  /** One line: the harness's or the sandbox's own words. */
  why: string;
}

export interface Fit {
  /**
   * Try each harness that has not been tried as things are now, one at a time. Never throws.
   * `again`: also try once more those that failed, for when the owner says they have changed something.
   */
  check(again?: boolean): Promise<void>;
  /** Why a harness cannot lead a sandboxed task here. Null when it can, or when it was never tried. */
  why(harness: string): string | null;
  unfit(): Unfit[];
  /**
   * May a task with this harness be held to its own part of the harness's folders? Only once a trial here has
   * kept a session where the harness's rule says. `dir`: the folder of the account the task runs on, when that
   * is not the harness's default one.
   */
  narrow(harness: string, dir?: string | null): boolean;
  /** A run held to its own part found its session not kept: tasks with this harness on that account are given all of its folders until it is tried again. */
  widen(harness: string, why: string, dir?: string | null): void;
  /** Each harness whose tasks could be held to their own part of its folders and are not, and why. */
  wide(): Unfit[];
}

export interface Want {
  /** Null on a machine that cannot sandbox: nothing is tried, and nothing is held against a harness. */
  sandbox: Sandbox | null;
  cfg: Config;
  /** What a lead is started with (see main.ts): PATH and HOME decide where a harness is found. */
  env: Record<string, string>;
  installed(): Driver[];
  /** A folder of the host's own to start them in. */
  dir: string;
  /** How long a harness has to answer. A few seconds: it only says its version, or begins a session. */
  ms?: number;
  /** The folders of the accounts the owner's own tasks with a harness may run on; null is its default one. Left out: the default alone. */
  accounts?(harness: string): (string | null)[];
  /** Does this host keep a key that other people's work could run on? Such work always runs in the sandbox. Left out: no. */
  others?(): boolean;
  /** Called when what can lead here has changed. */
  changed?(): void;
  log?(text: string): void;
}

const line = (text: string) =>
  text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .pop()
    ?.slice(0, 240) ?? "";

/** A port on this machine that takes a connection and says nothing: the trial has no proxy, and needs no network. */
async function deaf(): Promise<{ port: number; close(): void }> {
  const server = createServer((s) => s.destroy());
  await new Promise<void>((done, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", done);
  });
  const at = server.address();
  return { port: typeof at === "object" && at ? at.port : 0, close: () => server.close() };
}

/** The one line an owner reads, in the host's log, when a harness's tasks are not held to their own part of its folders. */
const open = (harness: string, why: string) =>
  `a task with ${harness} can read and write all of ${harness}'s own folders here, as before: ${why}`;

export function fitness(w: Want): Fit {
  const ms = w.ms ?? 10_000;
  /** For each harness tried: what it was tried as, and why it failed (null: it answered). */
  /** `wide`, by account folder ("" is the default one): why its tasks are not held to their own part of its folders (null: they are; left out: they cannot be). */
  const tried = new Map<string, { as: string; why: string | null; wide: Map<string, string | null> }>();
  const dirs = (d: Driver): (string | null)[] => (d.home ? (w.accounts?.(d.name) ?? [null]) : [null]);
  /** An account's folder as the owner reads it, before the reason its tasks are not held to their own part. */
  const told = (dir: string, why: string) =>
    `${dir ? `with the account in ${dir.replace(`${w.env.HOME}/`, "~/")}, ` : ""}${why}`;
  let turn: Promise<void> = Promise.resolve();

  /** Everything a trial's answer depends on. A harness is tried again when any of it changes: its program (a harness updates itself), or what a task is given. */
  const as = (d: Driver): string => {
    const at = Bun.which(d.bin, { PATH: w.env.PATH ?? "" });
    let program = "";
    try {
      if (at) program = `${realpathSync(at)} ${statSync(at).mtimeMs}`;
    } catch {
      // Gone since it was found: tried as not there.
    }
    const { read, write, sockets } = w.cfg.confine;
    return JSON.stringify([
      program,
      w.env.PATH,
      w.env.HOME,
      read,
      write,
      sockets,
      w.cfg.pool,
      w.cfg.confine.on,
      dirs(d),
    ]);
  };

  /** The folder a trial starts a harness in, and the home folder it is given. */
  const place = (d: Driver) => ({
    work: join(w.dir, d.name, "work"),
    home: w.cfg.pool ? join(w.dir, d.name, "home") : (w.env.HOME ?? ""),
  });
  /** A task's own part of the harness's folders, for the trial's own work folder. Null where a task is given all of them: on a pool's host it has a home folder of its own, and most harnesses and systems are not narrowed yet. */
  const narrowed = (d: Driver, dir: string | null): Narrow | null =>
    w.cfg.pool || !w.cfg.confine.on || !d.probe
      ? null
      : (d.narrow?.(place(d).home, place(d).work, dir ?? undefined) ?? null);

  async function attempt(sandbox: Sandbox, d: Driver): Promise<string | null> {
    const { work, home } = place(d);
    for (const dir of [work, ...(w.cfg.pool ? [home] : [])]) mkdirSync(dir, { recursive: true, mode: 0o700 });
    // As the runner gives a task of the owner's own (see setUpLead): the harness's own folders on the owner's
    // sign-in, or on a pool's host a home folder of the task's own; the programs under the home folder; and
    // what the owner added.
    const own = w.cfg.pool ? { read: [], write: [home] } : d.folders(home);
    const port = await deaf();
    let running: Running | undefined, timer: ReturnType<typeof setTimeout> | undefined;
    // Whatever it started goes with it. A harness that never answers is ended, not waited for.
    const end = () => (running as Running | undefined)?.end().catch(() => {});
    let answer: Promise<string | null> | undefined;
    try {
      answer = (async () => {
        running = await sandbox.start({
          work,
          read: [...own.read, ...programs(w.env.PATH ?? "", w.env.HOME ?? "", [d.bin]), ...w.cfg.confine.read],
          write: [...own.write, ...w.cfg.confine.write],
          proxyPort: port.port,
          sockets: w.cfg.confine.sockets,
          env: { ...w.env, HOME: home },
          command: [d.bin, "--version"],
          tmpAs: d.tmpEnv,
        });
        const [out, err, code] = await Promise.all([
          new Response(running.process.stdout).text(),
          new Response(running.process.stderr).text(),
          running.process.exited,
        ]);
        return code === 0 ? null : line(err) || line(out) || `it ended with code ${code} and said nothing`;
      })();
      const late = new Promise<string>((r) => {
        timer = setTimeout(
          () => r(`it did not say its version within ${Math.round(ms / 1000)} seconds of being started`),
          ms,
        );
      });
      return await Promise.race([answer, late]);
    } catch (e) {
      return line(String((e as Error)?.message ?? e)) || "the sandbox could not start it";
    } finally {
      clearTimeout(timer);
      port.close();
      void answer?.catch(() => {});
      // A sandbox still starting when time ran out is ended when it has started.
      if (running) await end();
      else void answer?.then(end, end);
    }
  }

  /**
   * Does the harness keep a session where its rule says, when it is held to the narrowed folders? Null: it does.
   * Otherwise why not, in one line. What the trial left in that folder is removed again, and nothing else.
   */
  async function prove(sandbox: Sandbox, d: Driver, n: Narrow, dir: string | null): Promise<string | null> {
    const { work, home } = place(d);
    const list = () => {
      try {
        return readdirSync(n.sessions);
      } catch {
        return [];
      }
    };
    const there = existsSync(n.sessions),
      before = new Set(list());
    const kept = () => list().some((f) => f.endsWith(".jsonl") && !before.has(f));
    const port = await deaf();
    let running: Running | undefined;
    try {
      running = await sandbox.start({
        work,
        read: [...n.read, ...programs(w.env.PATH ?? "", w.env.HOME ?? "", [d.bin]), ...w.cfg.confine.read],
        write: [...n.write, ...w.cfg.confine.write],
        files: n.files,
        proxyPort: port.port,
        sockets: w.cfg.confine.sockets,
        env: { ...w.env, ...d.probe!.env, HOME: home, ...(dir && d.home && { [d.home.variable]: dir }) },
        command: d.probe!.command,
        tmpAs: d.tmpEnv,
      });
      // One that ends without keeping a session says why itself: not signed in, most often.
      let ended: string | undefined;
      const said = Promise.all([
        new Response(running.process.stdout).text(),
        new Response(running.process.stderr).text(),
        running.process.exited,
      ]).then(([out, err]) => (ended = line(err) || line(out) || "it said nothing"));
      void said.catch(() => {});
      for (const end = Date.now() + ms; !kept() && ended === undefined && Date.now() < end;) await Bun.sleep(100);
      if (kept()) return null;
      const where = n.sessions.replace(`${home}/`, "~/");
      return ended === undefined
        ? `it kept no session in ${where} within ${Math.round(ms / 1000)} seconds of being started there`
        : `it ended before it kept a session in ${where}: ${ended}`;
    } catch (e) {
      return line(String((e as Error)?.message ?? e)) || "the sandbox could not start it";
    } finally {
      port.close();
      await running?.end().catch(() => {});
      try {
        for (const f of list()) if (!before.has(f)) rmSync(join(n.sessions, f), { recursive: true, force: true });
        if (!there) rmdirSync(n.sessions);
      } catch {
        // Not there, or not empty: nothing of the trial's is left to remove.
      }
    }
  }

  async function all(again: boolean): Promise<void> {
    const { sandbox } = w;
    if (!sandbox) return;
    // Nothing here would run in the sandbox: nothing is tried, and what an earlier trial found is held against no harness.
    if (!(w.cfg.confine.on || w.cfg.pool || w.others?.())) {
      if (tried.size) {
        tried.clear();
        w.changed?.();
      }
      return;
    }
    let moved = false;
    const here = w.installed();
    for (const name of tried.keys())
      if (!here.some((d) => d.name === name)) {
        tried.delete(name);
        moved = true;
      }
    for (const d of here) {
      const now = as(d),
        before = tried.get(d.name);
      if (before?.as === now && !(again && (before.why || [...before.wide.values()].some(Boolean)))) continue;
      const why = await attempt(sandbox, d).catch((e) => line(String(e)) || "it could not be tried");
      const wide = new Map<string, string | null>();
      for (const dir of why ? [] : dirs(d)) {
        const n = narrowed(d, dir);
        if (!n) continue;
        const k = dir ?? "",
          was = before?.wide.get(k),
          is = await prove(sandbox, d, n, dir).catch((e) => line(String(e)) || "it could not be tried");
        wide.set(k, is);
        if (is !== (was ?? null)) {
          moved = true;
          if (is) w.log?.(open(d.name, told(k, is)));
          else if (was) w.log?.(`a task with ${d.name} is held to its own sessions again`);
        }
      }
      // An account no longer run on takes what was said of it away.
      for (const [k, was] of before?.wide ?? []) if (was && !wide.has(k)) moved = true;
      tried.set(d.name, { as: now, why, wide });
      if (why !== (before?.why ?? null)) {
        moved = true;
        w.log?.(
          why
            ? `${d.name} cannot start inside this machine's sandbox, so it leads no sandboxed task: ${why}`
            : `${d.name} starts inside this machine's sandbox again`,
        );
      }
    }
    if (moved) w.changed?.();
  }

  return {
    check: (again = false) => (turn = turn.then(() => all(again)).catch(() => {})),
    why: (harness) => tried.get(harness)?.why ?? null,
    unfit: () => [...tried].flatMap(([harness, t]) => (t.why ? [{ harness, why: t.why }] : [])),
    narrow: (harness, dir) => tried.get(harness)?.wide.get(dir ?? "") === null,
    widen(harness, why, dir) {
      const t = tried.get(harness),
        k = dir ?? "";
      if (!t || t.wide.get(k) !== null) return;
      t.wide.set(k, why);
      w.log?.(open(harness, told(k, why)));
      w.changed?.();
    },
    wide: () =>
      [...tried].flatMap(([harness, t]) =>
        [...t.wide].flatMap(([dir, why]) => (why ? [{ harness, why: told(dir, why) }] : [])),
      ),
  };
}
