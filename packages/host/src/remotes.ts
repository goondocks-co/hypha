// Can this machine read each project's remote with nobody at the keyboard? A task's first step is to ask the
// remote which branch the project starts from, and a host kept running by the system has no terminal, often
// no ssh agent, and nobody to unlock a key. Without this the owner learns it from the first task that fails.
// So each project's remote is asked once when the host starts, and one that does not answer is shown on the
// host's page with git's own last line.
import { reachable, type Project } from "./git";

export interface Unreached {
  project: string;
  why: string;
}

export interface Remotes {
  /**
   * Ask the remote of each project that has not been asked, a few at a time. Never throws.
   * `again`: also ask once more those that failed, for when the owner says they have changed something.
   */
  check(again?: boolean): Promise<void>;
  failing(): Unreached[];
}

export interface Want {
  /** The projects this host takes work for. */
  projects(): Promise<Project[]>;
  ask?: (p: Project) => Promise<string | null>;
  log?(text: string): void;
}

export function remotes(w: Want): Remotes {
  const ask = w.ask ?? ((p: Project) => reachable(p));
  /** By project name: the remote that was asked, and why it failed (null: it answered). */
  const asked = new Map<string, { remote: string; why: string | null }>();
  let turn: Promise<void> = Promise.resolve();

  async function all(again: boolean): Promise<void> {
    const here = await w.projects();
    for (const name of asked.keys()) if (!here.some((p) => p.name === name)) asked.delete(name);
    const due = here.filter((p) => {
      const before = asked.get(p.name);
      return !before || before.remote !== p.remote || (again && before.why);
    });
    const one = async () => {
      for (let p = due.shift(); p; p = due.shift()) {
        const why = await ask(p).catch((e) => String((e as Error)?.message ?? e).slice(0, 240)),
          before = asked.get(p.name);
        asked.set(p.name, { remote: p.remote, why });
        if (why && why !== before?.why)
          w.log?.(`${p.name}: this machine could not read its remote with nobody present: ${why}`);
        else if (!why && before?.why) w.log?.(`${p.name}: its remote can be read again`);
      }
    };
    await Promise.all([one(), one(), one(), one()]);
  }

  return {
    check: (again = false) => (turn = turn.then(() => all(again)).catch(() => {})),
    failing: () => [...asked].flatMap(([project, a]) => (a.why ? [{ project, why: a.why }] : [])),
  };
}
