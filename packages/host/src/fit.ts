// Can a harness start where a task would start it? The host finds a harness on its own PATH, outside any
// sandbox. A confined lead starts inside one, where only part of the home folder is open, and how a harness
// is installed decides whether all of it is in that part: a name on PATH may only start a program kept in a
// folder beside it. So each harness is started once, through the machine's real sandbox, with what a task of
// the owner's own would be given, and asked its version. One that cannot answer leads no confined task here,
// and the owner is told why before a task finds out.
import { mkdirSync, realpathSync, statSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import type { Config } from "./config";
import type { Driver } from "./drivers";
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
  /** Why a harness cannot lead a confined task here. Null when it can, or when it was never tried. */
  why(harness: string): string | null;
  unfit(): Unfit[];
}

export interface Want {
  /** Null on a machine that cannot confine: nothing is tried, and nothing is held against a harness. */
  sandbox: Sandbox | null;
  cfg: Config;
  /** What a lead is started with (see main.ts): PATH and HOME decide where a harness is found. */
  env: Record<string, string>;
  installed(): Driver[];
  /** A folder of the host's own to start them in. */
  dir: string;
  /** How long a harness has to answer. A few seconds: it only says its version. */
  ms?: number;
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

export function fitness(w: Want): Fit {
  const ms = w.ms ?? 10_000;
  /** For each harness tried: what it was tried as, and why it failed (null: it answered). */
  const tried = new Map<string, { as: string; why: string | null }>();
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
    return JSON.stringify([program, w.env.PATH, w.env.HOME, read, write, sockets, w.cfg.pool]);
  };

  async function attempt(sandbox: Sandbox, d: Driver): Promise<string | null> {
    const work = join(w.dir, d.name, "work"),
      home = w.cfg.pool ? join(w.dir, d.name, "home") : (w.env.HOME ?? "");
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

  async function all(again: boolean): Promise<void> {
    const { sandbox } = w;
    if (!sandbox) return;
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
      if (before?.as === now && !(again && before.why)) continue;
      const why = await attempt(sandbox, d).catch((e) => line(String(e)) || "it could not be tried");
      tried.set(d.name, { as: now, why });
      if (why !== (before?.why ?? null)) {
        moved = true;
        w.log?.(
          why
            ? `${d.name} cannot start inside this machine's sandbox, so it leads no confined task: ${why}`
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
  };
}
