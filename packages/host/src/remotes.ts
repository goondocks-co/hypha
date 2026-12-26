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
// Every project is tried when the host starts and when it is found, and what failed when the owner saves the
// page. After that the tries are light, because a sign-in belongs to a forge, not to a project, and a forge
// that sees sixty connections from one machine in a few seconds stops answering it, a task's own fetch
// included (that is how this was found):
// - One call at a time to any one forge. Different forges do not wait for each other.
// - About every hour, one project per forge that last worked is tried, the one tried longest ago. Only if
//   that one fails are the others that worked there tried again.
// - A project its forge said no to (no permission, archived, not found, no sign-in) says the same until its
//   owner changes something: it is tried again when the host starts and on Save, not every hour. One whose
//   forge was not reached is tried again once the forge answers.
// - A project a task is taken for is tried at that moment if its own answer is older than an hour (`sure`).
// - A try waits for a task's own fetch or push to the same forge (`idle` in git.ts).
// This is the one place that holds the answers: the page shows them, the log has each once per change, a
// host's card names the projects it cannot push, and a task taken for one of those says so at the start of
// its thread (runner.ts). A task's own push reports here too (`pushed`).
// Nothing is installed or put right by the host: these are its owner's programs and sign-ins.
import { away, hostOf, plain, reachable, runs, type Project } from "./git";

export interface Unreached {
  project: string;
  why: string;
}

export interface Remotes {
  /**
   * Try what has not been tried, and for each forge last looked at an hour ago or more, one project that
   * worked there. Never throws.
   * `again`: also try once more what failed, for when the owner says they have changed something.
   */
  check(again?: boolean): Promise<void>;
  /** A task is taken for this project: try it now if its own answer is older than an hour. Never throws. */
  sure(project: string): Promise<void>;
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
  type Answer = { remote: string; at: number; why: string | null; push: string | null };
  const asked = new Map<string, Answer>();
  /** By forge: when one of its projects that worked was last tried to see that the forge and the sign-in still do. */
  const looked = new Map<string, number>();
  const forge = (p: Project) => hostOf(p.remote)?.toLowerCase() ?? "",
    fine = (a: Answer | undefined) => !!a && !a.why && !a.push,
    unreached = (a: Answer | undefined) => !!a && !fine(a) && away(a.why ?? a.push ?? "");
  // Each of the two programs: when it was tried, and why it failed (null: it did not).
  let git: { at: number; why: string | null } | undefined, gh: { at: number; why: string | null } | undefined;
  let turn: Promise<void> = Promise.resolve(),
    moved = false;
  /** By forge: its calls, one after another. A task that is taken waits for the one under way, never for all the rest. */
  const lines = new Map<string, Promise<unknown>>();
  function inLine<T>(host: string, call: () => Promise<T>): Promise<T> {
    const mine = (lines.get(host) ?? Promise.resolve()).then(call, call);
    lines.set(host, mine);
    return mine;
  }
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

  /** Read one project's remote and ask whether it would take a push. `unless`: its answer is wanted no more when its turn comes. */
  const one = (p: Project, unless?: (now: Answer | undefined) => boolean): Promise<Answer> =>
    inLine(forge(p), async () => {
      const now = asked.get(p.name);
      return now && unless?.(now) ? now : await call(p);
    });
  async function call(p: Project): Promise<Answer> {
    const before = asked.get(p.name),
      why = brief(await ask(p).catch(failed));
    // One that cannot be read is not asked whether it would take a push: the same answer twice.
    const push = why || !w.push ? null : brief(await w.push(p).catch(failed)),
      is = { remote: p.remote, at: now(), why, push };
    asked.set(p.name, is);
    say(
      before?.why,
      why,
      (x) => `${p.name}: this machine could not read its remote with nobody present: ${x}`,
      `${p.name}: its remote can be read again`,
    );
    sayPush(p.name, before?.push, push);
    return is;
  }

  /** One forge's projects, one call at a time. */
  async function look(host: string, its: Project[], again: boolean): Promise<void> {
    // Never tried, or its remote is another now; and with `again`, what failed.
    const first = its.filter((p) => {
      const before = asked.get(p.name);
      return !before || before.remote !== p.remote || (again && !fine(before));
    });
    let worked = false,
      reached = false;
    const had = new Map(first.map((p) => [p, asked.get(p.name)]));
    for (const [i, p] of first.entries()) {
      // A task taken meanwhile may have asked it already.
      const is = await one(p, (x) => x !== had.get(p) && x?.remote === p.remote);
      worked ||= fine(is);
      reached ||= !unreached(is);
      if (reached) continue;
      // The forge itself did not answer. The others there are not each made to wait for the same silence:
      // they are given its answer, and asked when the forge is back.
      for (const q of first.slice(i + 1)) {
        const before = asked.get(q.name);
        asked.set(q.name, { remote: q.remote, at: now(), why: is.why, push: is.push });
        say(
          before?.why,
          is.why,
          (x) => `${q.name}: this machine could not read its remote with nobody present: ${x}`,
          `${q.name}: its remote can be read again`,
        );
        sayPush(q.name, before?.push, is.push);
      }
      break;
    }
    const last = looked.get(host);
    if (last === undefined || worked) looked.set(host, now());
    if (last === undefined || worked || now() - last < HOUR) return;
    looked.set(host, now());
    const rest = its.filter((p) => !first.includes(p)),
      good = rest.filter((p) => fine(asked.get(p.name))).sort((a, b) => asked.get(a.name)!.at - asked.get(b.name)!.at),
      lost = rest.filter((p) => unreached(asked.get(p.name)));
    // The one tried longest ago speaks for the forge and the sign-in. If it no longer works, the others
    // that did are asked too; if it does, so are those the forge did not answer for before.
    const [speaker, ...others] = good.length ? good : lost;
    if (!speaker) return;
    const is = await one(speaker);
    if (good.length) for (const p of fine(is) ? lost : others) await one(p);
    else if (!unreached(is)) for (const p of others) await one(p);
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
    const forges = new Map<string, Project[]>();
    for (const p of here) forges.set(forge(p), [...(forges.get(forge(p)) ?? []), p]);
    for (const host of looked.keys()) if (!forges.has(host)) looked.delete(host);
    await Promise.all([...forges].map(([host, its]) => look(host, its, again)));
    // Asked only where it is used: a host with no project on GitHub is told nothing about `gh`.
    if (w.gh && here.some((p) => onGitHub(p.remote))) {
      const before = gh;
      gh = await program(before, again, false, w.gh);
      say(
        before?.why,
        gh!.why,
        (why) => `pull requests: a task of the owner's that runs outside the sandbox opens none from here: ${why}`,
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
    // Not in turn behind a look at every project: that one takes a while when a host starts, and the task would wait.
    sure: async (project) => {
      try {
        if (git?.why) return;
        const p = (await w.projects()).find((x) => x.name === project),
          fresh = (a: Answer | undefined) => !!p && a?.remote === p.remote && now() - a.at < HOUR;
        if (p && !fresh(asked.get(p.name))) await one(p, fresh);
      } catch {
        // The next look asks it again.
      }
      tell();
    },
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
