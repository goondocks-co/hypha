// The version each harness's own program says it is, for the host's card.
//
// Whoever chooses where work goes reads it there, and so does a driver that must know what a harness can do.
// A harness is asked once, with its own `--version`, and again only when its program is another file than
// it was (a harness that updates itself replaces it): nothing is asked on a timer. What it prints is read
// for the first thing written like a version and nothing else is kept.
import { realpathSync, statSync } from "node:fs";
import type { Driver } from "./drivers";
import { endTree, program } from "./tree";

type Env = Record<string, string | undefined>;
const WRITTEN = /\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]{1,24})?/;

/** The first thing written like a version in what a program printed. Null: there is none. */
export const read = (printed: string): string | null => WRITTEN.exec(printed)?.[0] ?? null;

/** Which file a harness's program is now and when it was last written. It changes when the harness is updated. */
export function stamp(d: Pick<Driver, "bin">, env: Env): string | null {
  const argv = program(d.bin, env.PATH);
  if (!argv) return null;
  return argv
    .map((file) => {
      try {
        const real = realpathSync(file);
        return `${real}@${statSync(real).mtimeMs}`;
      } catch {
        return file;
      }
    })
    .join(" ");
}

/** What the harness's program says its version is. Null: it could not be started, said none, or took too long. */
export async function asks(d: Pick<Driver, "bin">, env: Env, ms = 10_000): Promise<string | null> {
  const argv = program(d.bin, env.PATH);
  if (!argv) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const p = Bun.spawn([...argv, "--version"], { env, stdin: "ignore", stdout: "pipe", stderr: "ignore" });
    const late = new Promise<null>((r) => {
      timer = setTimeout(() => {
        endTree(p, "SIGKILL");
        r(null);
      }, ms);
    });
    const said = await Promise.race([new Response(p.stdout).text(), late]);
    return said === null ? null : read(said.slice(0, 2_000));
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export interface Want {
  installed(): Pick<Driver, "name" | "bin">[];
  env: Env;
  /** Told when a version is known that was not, or is another than it was. */
  changed?(): void;
  ask?: typeof asks;
  stamp?: typeof stamp;
}

export interface Versions {
  /** The version last read for a harness. Null until it has answered, and when it says none. */
  of(harness: string): string | null;
  /** Ask what has not been asked, and what is another file than it was when asked. Never throws. */
  look(): Promise<void>;
}

export function versions(w: Want): Versions {
  const ask = w.ask ?? asks,
    at = w.stamp ?? stamp;
  const known = new Map<string, { stamp: string | null; version: string | null }>();
  let looking: Promise<void> | undefined;
  async function all(): Promise<void> {
    let moved = false;
    for (const d of w.installed()) {
      const now = at(d, w.env),
        before = known.get(d.name);
      if (before && before.stamp === now) continue;
      const version = now === null ? null : await ask(d, w.env).catch(() => null);
      known.set(d.name, { stamp: now, version });
      if (version !== (before?.version ?? null)) moved = true;
    }
    if (moved) w.changed?.();
  }
  const look = () => (looking ??= all().finally(() => (looking = undefined)));
  return { of: (harness) => known.get(harness)?.version ?? null, look };
}
