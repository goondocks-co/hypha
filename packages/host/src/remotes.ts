// What this machine cannot do now with nobody at the keyboard, found by trying it before a task does.
//
// A host kept running by the system has no terminal, often no ssh agent, and nobody to unlock a key or
// answer a credential manager's window. What a task needs of the machine is small, and each part is tried
// harmlessly ahead of time, so that its owner reads what is wrong on the host's page instead of learning it
// from the first task that fails or, worse, from one that ends well with its work on this machine only:
//
// - git runs at all. Without it the host finds no project and takes no work.
// - each project's remote can be read: a task's first step is to ask it which branch the project starts from.
// - each project's remote would take a push: a dry run, which signs in and sends nothing (see `pushable`).
// - `gh` is signed in, where a project is on GitHub: a lead working as its owner opens pull requests with it.
//
// Tried when the host starts, about every hour after, for a project when it is found, and for what failed
// when the owner saves the page. This is the one place that holds the answers: the page shows them, the log
// has each once per change, a host's card names the projects it cannot push, and a task taken for one of
// those says so at the start of its thread (runner.ts). A task's own push reports here too (`pushed`).
// Nothing is installed or put right by the host: these are its owner's programs and sign-ins.
import { hostOf, plain, reachable, runs, type Project } from "./git";

export interface Unreached {
  project: string;
  why: string;
}

export interface Remotes {
  /**
   * Try what has not been tried, and what was last tried an hour ago or more. Never throws.
   * `again`: also try once more what failed, for when the owner says they have changed something.
   */
  check(again?: boolean): Promise<void>;
  /** Why this machine cannot run git. Null when it can, and until it has been tried. */
  git(): string | null;
  /** Why `gh` cannot be used here as the owner. Null when it can, until it has been tried, and with no project on GitHub. */
  gh(): string | null;
  /** Projects whose remote could not be read. */
  failing(): Unreached[];
  /** Projects whose remote would not take a push, or refused the last one a task made. */
  unpushed(): Unreached[];
  /** Why a task's branch would not reach this project's remote now. Null when it would, and when nothing is known. */
  cannotPush(project: string): string | null;
  /** What a task's push of its branch came to: null when the remote took it, or what git said. */
  pushed(project: string, why: string | null): void;
  /**
   * Why a lead working as this machine's owner could not open a pull request for a project with this remote.
   * Null when it could, when nothing is known, and for a remote that is not on GitHub, which is left alone.
   */
  noPullRequest(remote: string): string | null;
}

export interface Want {
  /** The projects this host takes work for. */
  projects(): Promise<Project[]>;
  /** Can a project's remote be read, and would it take a push? Each answers null, or why not. */
  ask?: (p: Project) => Promise<string | null>;
  push?: (p: Project) => Promise<string | null>;
  /** Does git run, and is `gh` signed in? Each answers null, or why not. */
  git?: () => Promise<string | null>;
  gh?: () => Promise<string | null>;
  /** Told when what the page or the host's card says has changed. */
  changed?: () => void;
  now?: () => number;
  log?(text: string): void;
}

const HOUR = 3_600_000;
const GITHUB = "github.com";
const onGitHub = (remote: string) => hostOf(remote)?.toLowerCase() === GITHUB;

/**
 * Is `gh` installed and signed in to GitHub, as a lead working as the owner would find it? Its status
 * command's answer alone is read: nothing it prints is kept. Null when it is; otherwise why not.
 */
export async function ghSignedIn(env: Record<string, string | undefined>, ms = 20_000): Promise<string | null> {
  let p: ReturnType<typeof Bun.spawn>;
  try {
    p = Bun.spawn(["gh", "auth", "status", "--hostname", GITHUB], {
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
      env,
    });
  } catch {
    return "no `gh` program was found on this host's PATH";
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const code = await Promise.race([
    p.exited,
    new Promise<null>((late) => {
      timer = setTimeout(() => {
        p.kill();
        late(null);
      }, ms);
    }),
  ]);
  clearTimeout(timer);
  if (code === 0) return null;
  return code === null
    ? `\`gh auth status\` did not answer within ${Math.round(ms / 1000)} seconds`
    : `\`gh\` is not signed in to ${GITHUB} here (\`gh auth status --hostname ${GITHUB}\` ended with code ${code})`;
}

export function remotes(w: Want): Remotes {
  const ask = w.ask ?? ((p: Project) => reachable(p)),
    now = w.now ?? Date.now,
    short = (why: string) => plain(why).slice(0, 240),
    brief = (why: string | null) => (why ? short(why) : null);
  /** By project name: the remote that was asked and when, why it could not be read, and why it would not take a push. */
  const asked = new Map<string, { remote: string; at: number; why: string | null; push: string | null }>();
  // Each of the two programs: when it was tried, and why it failed (null: it did not).
  let git: { at: number; why: string | null } | undefined, gh: { at: number; why: string | null } | undefined;
  let turn: Promise<void> = Promise.resolve(),
    moved = false;
  /** Say a change once: `was` and `is` are why it failed before and now. */
  const say = (was: string | null | undefined, is: string | null, failed: (why: string) => string, back: string) => {
    if (is && is !== was) w.log?.(failed(is));
    else if (!is && was) w.log?.(back);
    if ((is ?? null) !== (was ?? null)) moved = true;
  };
  /** Tell whoever shows it, once for all that one look changed. */
  const tell = () => {
    if (moved) w.changed?.();
    moved = false;
  };
  const sayPush = (name: string, was: string | null | undefined, is: string | null) =>
    say(
      was,
      is,
      (why) =>
        `${name}: this machine could not push to its remote with nobody present, so a task's commits stay here: ${why}`,
      `${name}: its remote takes a push again`,
    );
  const failed = (e: unknown) => short(String((e as Error)?.message ?? e));
  /** One of the two programs, tried when it is time. */
  async function program(
    before: typeof git,
    again: boolean,
    often: boolean,
    how: () => Promise<string | null>,
  ): Promise<typeof git> {
    // One that failed is a moment's work to try again when it asks nothing of the network.
    if (before && !(again && before.why) && !(often && before.why) && now() - before.at < HOUR) return before;
    return { at: now(), why: await how().catch(failed) };
  }

  async function all(again: boolean): Promise<void> {
    if (w.git) {
      const before = git;
      git = await program(before, again, true, w.git);
      say(
        before?.why,
        git!.why,
        (why) => `this machine cannot run git, so it takes no work: ${why}`,
        "git runs again: this machine takes work",
      );
      // Nothing below can be asked without it, and what was known is kept for when it is back.
      if (git!.why) return;
    }
    const here = await w.projects();
    for (const [name, a] of asked)
      if (!here.some((p) => p.name === name)) {
        asked.delete(name);
        if (a.why || a.push) moved = true;
      }
    const due = here.filter((p) => {
      const before = asked.get(p.name);
      return (
        !before || before.remote !== p.remote || (again && (before.why || before.push)) || now() - before.at >= HOUR
      );
    });
    const one = async () => {
      for (let p = due.shift(); p; p = due.shift()) {
        const before = asked.get(p.name),
          why = brief(await ask(p).catch(failed));
        // One that cannot be read is not asked whether it would take a push: the same answer twice.
        const push = why || !w.push ? null : brief(await w.push(p).catch(failed));
        asked.set(p.name, { remote: p.remote, at: now(), why, push });
        say(
          before?.why,
          why,
          (x) => `${p.name}: this machine could not read its remote with nobody present: ${x}`,
          `${p.name}: its remote can be read again`,
        );
        sayPush(p.name, before?.push, push);
      }
    };
    await Promise.all([one(), one(), one(), one()]);
    // Asked only where it is used: a host with no project on GitHub is told nothing about `gh`.
    if (w.gh && here.some((p) => onGitHub(p.remote))) {
      const before = gh;
      gh = await program(before, again, false, w.gh);
      say(
        before?.why,
        gh!.why,
        (why) => `pull requests: a task of the owner's that runs unconfined opens none from here: ${why}`,
        "pull requests: `gh` is signed in again",
      );
    } else gh = undefined;
  }

  return {
    check: (again = false) =>
      (turn = turn
        .then(() => all(again))
        .catch(() => {})
        .then(tell)),
    git: () => git?.why ?? null,
    gh: () => gh?.why ?? null,
    failing: () => [...asked].flatMap(([project, a]) => (a.why ? [{ project, why: a.why }] : [])),
    unpushed: () => [...asked].flatMap(([project, a]) => (a.push ? [{ project, why: a.push }] : [])),
    cannotPush: (project) => asked.get(project)?.push ?? null,
    pushed(project, why) {
      const before = asked.get(project),
        push = brief(why);
      // One not asked yet has no remote written down, so the next look asks it as well.
      asked.set(project, { remote: "", at: 0, why: null, ...before, push });
      sayPush(project, before?.push, push);
      tell();
    },
    noPullRequest: (remote) => (onGitHub(remote) ? (gh?.why ?? null) : null),
  };
}
