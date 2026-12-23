// All that this host knows of a task and has to know again after a stop, in one file: `T-n.json` beside the task's
// folder. A host stops at any moment (a new version of itself, a crash, a restart, a laptop closed for days), and the
// next one goes by this file alone, so whatever happens to a task here is one change of it, whole or not at all:
//
//   copying  The hub is asked for the task, or has given it, and its copy of the project is being made.
//   work     Its lead is at work in the folder, in the session named here.
//   wait     Nothing runs: its lead asked a person, or waits for tasks it opened. Its claim is kept meanwhile.
//   over     The hub has its result. What is left here is only to be cleared up.
//   gone     Its folder may go, whatever it holds: that has been looked into. It stays written down until it has.
//
// It is written before the hub is asked for the task and goes last of all, after the folder, so nothing of a task is
// ever here without it. What arrived for the lead is in it from before the hub is told that it was read until a
// turn that was given it has ended well: the hub forgets an item then, and a lead reads only between its turns.
// Given twice is better than not at all.
//
// While a task runs here only its run changes its record (runner.ts). Otherwise the host does (host.ts).
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { InboxItem, Task, UsageReport } from "@hypha/protocol";
import type { Work } from "./git";

/** What a harness whose figures are totals for a session had counted for one. */
export interface Counted {
  session: string;
  input: number;
  cached: number;
  written: number;
  output: number;
  costUsd?: number;
}

/** What a task that waits needs to go on, beside where its work is. */
export interface Wait {
  /** The task as the hub gave it when it was claimed. */
  task: Task;
  /** A person's answer, or tasks its lead opened. */
  for: "answer" | "tasks";
  /** What the lead asked, and what it had said. A session that was not kept is begun again from these. */
  question?: string;
  summary: string;
  /** The tasks the lead has been told the end of. */
  told: string[];
}

export interface Rec {
  v: 1;
  task: string;
  /** Left out: only what arrived for it is here. */
  stands?: "copying" | "work" | "wait" | "over" | "gone";
  /** The epoch its last run here held it by. */
  epoch?: number;
  /** The harness that leads it, and that harness's own id for the session, once a turn has said it. */
  harness?: string;
  session?: string;
  /**
   * The account of the harness it runs on, when that is its owner's sign-in (accounts.ts): a session is continued
   * only from the folder it was begun in. Left out: it runs on a key lent to it, or the host has no accounts.
   */
  account?: { name: string; dir: string | null };
  /** Its copy of the project, with what of it this host has put on the remote. While `copying`, the one before. */
  work?: Work;
  /** While `copying`: there was a folder here that nothing is known of. */
  unknown?: true;
  wait?: Wait;
  /**
   * What the harness had counted for the session when its last whole turn ended, and when this run began: a run
   * reports what was used since, not all of it again.
   */
  counted?: Counted;
  base?: Counted;
  /** What its last run here has used in all. `unsaid`: the hub has not taken that yet. */
  usage?: UsageReport;
  unsaid?: true;
  /** What arrived for its lead and no turn has dealt with. */
  mail: InboxItem[];
}

/** What to change: a field given as undefined goes. */
export type Change = { [K in keyof Omit<Rec, "v" | "task" | "mail">]?: Rec[K] | undefined } & { mail?: InboxItem[] };

const KEPT_MS = 30 * 24 * 60 * 60 * 1000,
  NAME = /^(T-\d+)\.json$/;
export const fileOf = (tasksDir: string, task: string) => join(tasksDir, `${task}.json`);

/** Has it all that is read of an item here? One without would fail the run at each try. */
const whole = (x: InboxItem | null) =>
  Number.isInteger(x?.id) &&
  typeof x?.kind === "string" &&
  typeof x.taskId === "string" &&
  typeof x.body === "object" &&
  x.body !== null;

function sense(r: Rec | null, task: string): r is Rec {
  if (r?.v !== 1 || r.task !== task || !Array.isArray(r.mail) || !r.mail.every(whole)) return false;
  if (r.work && (typeof r.work.dir !== "string" || typeof r.work.root !== "string")) return false;
  if (r.stands === "work" || r.stands === "wait")
    if (!r.work || typeof r.harness !== "string" || typeof r.epoch !== "number") return false;
  if (r.stands === "wait")
    return (
      r.wait?.task?.id === task &&
      ["answer", "tasks"].includes(r.wait.for) &&
      typeof r.wait.summary === "string" &&
      Array.isArray(r.wait.told)
    );
  return r.stands === undefined || ["copying", "work", "over", "gone"].includes(r.stands);
}

const write = (f: string, text: string) => {
  mkdirSync(join(f, ".."), { recursive: true, mode: 0o700 });
  writeFileSync(`${f}.tmp`, text, { mode: 0o600 });
  // On the disk before it takes the name, so that a machine that loses its power has the one or the other.
  const fd = openSync(`${f}.tmp`, "r+");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(`${f}.tmp`, f);
  // And the name with it. Windows has no such thing to ask for: it writes a name through its own journal.
  if (process.platform === "win32") return;
  const dir = openSync(join(f, ".."), "r");
  try {
    fsyncSync(dir);
  } finally {
    closeSync(dir);
  }
};

/** One task's record, held by whoever may change it. */
export class Kept {
  private gone = false;
  private closed = false;
  constructor(
    private readonly tasksDir: string,
    readonly task: string,
    private rec: Rec,
    private readonly log: (text: string) => void,
  ) {}
  /** As it stands. A change makes another: one that was read before stays as it was. */
  get now(): Readonly<Rec> {
    return this.rec;
  }
  private with(change: Change): Rec {
    const next = { ...this.rec, ...change } as Rec;
    for (const k of Object.keys(next) as (keyof Rec)[]) if (next[k] === undefined) delete next[k];
    return next;
  }
  /**
   * Change it. It throws when that cannot be written, and nothing has changed then. Whatever is done next that a host
   * which stops could not find out by itself (a claim, a push, a copy replaced, a lead begun, the hub told that
   * something was read) is done only after this.
   */
  must(change: Change): void {
    if (this.gone) return;
    if (this.closed) throw new Error("the run that held it has ended");
    const next = this.with(change);
    write(fileOf(this.tasksDir, this.task), JSON.stringify(next));
    this.rec = next;
  }
  /**
   * Change it if that can be written now. When it cannot, nothing has changed, here either: what this says is always
   * what is on the disk. Only for what has already happened, where a host that stops now finds the step before and does
   * it again. Was it written?
   */
  note(change: Change): boolean {
    if (this.closed) return false;
    try {
      this.must(change);
      return true;
    } catch (e) {
      this.log(`${this.task} could not write down how it stands: ${String(e).slice(0, 160)}`);
      return false;
    }
  }
  /**
   * The run that held this has ended, and the next one has it now: what is still under way of this one notes nothing
   * more, and what must be written is refused, not taken as written.
   */
  close(): void {
    this.closed = true;
  }
  /** Nothing of the task is left here. */
  end(): void {
    this.gone = true;
    const f = fileOf(this.tasksDir, this.task);
    rmSync(`${f}.tmp`, { force: true });
    rmSync(f, { force: true });
  }
}

/** What is written down can be read and makes no sense to this program: trying again changes nothing. */
export class Unusable extends Error {}

/** Files a version before 0.20.2 kept of a task, in its folder and beside it. This one does not read them. */
const BEFORE = (tasksDir: string, task: string) => [
  join(tasksDir, `${task}.mail.json`),
  ...["waiting.json", "going.json", "usage.json"].map((n) => join(tasksDir, task, n)),
];

/**
 * A task's record, to change it: an empty one when there is none. It throws when there is a file that cannot be read
 * now, and `Unusable` when it makes no sense to this program, or a version before 0.20.2 was at work on the task here.
 * So nothing is ever begun, or written, over what says more: it is left as it is, and the task is not run here (host.ts).
 */
export function open(tasksDir: string, task: string, log: (text: string) => void): Kept {
  const f = fileOf(tasksDir, task);
  const before = BEFORE(tasksDir, task).find((x) => statSync(x, { throwIfNoEntry: false }));
  if (before) throw new Unusable(`${before} is from a version of Hypha before 0.20.2`);
  let text: string;
  try {
    text = readFileSync(f, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    return new Kept(tasksDir, task, { v: 1, task, mail: [] }, log);
  }
  let r: Rec | null = null;
  try {
    r = JSON.parse(text);
  } catch {
    // Said below, as one in another shape is.
  }
  if (!sense(r, task)) throw new Unusable(`${f} makes no sense`);
  return new Kept(tasksDir, task, r, log);
}

/** A look at a task's record. Null when there is none that this program can read. */
export function look(tasksDir: string, task: string): Rec | null {
  try {
    const r = JSON.parse(readFileSync(fileOf(tasksDir, task), "utf8")) as Rec | null;
    return sense(r, task) ? r : null;
  } catch {
    return null;
  }
}

/** Every task written down here, oldest first. */
export const all = (tasksDir: string): Rec[] =>
  (existsSync(tasksDir) ? readdirSync(tasksDir) : [])
    .flatMap((n) => NAME.exec(n)?.[1] ?? [])
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    .flatMap((task) => look(tasksDir, task) ?? []);

type Placed = Rec & Required<Pick<Rec, "epoch" | "harness" | "work">>;
/** Does it wait here for a person, or for other tasks? */
export const waits = (r: Rec | null): r is Placed & { wait: Wait } => r?.stands === "wait";
/** Was it cut off at work here, with its folder as it was left? */
export const atWork = (r: Rec | null): r is Placed => r?.stands === "work" && existsSync(r.work!.dir);
/** Has nothing been written of it for a month? */
export const old = (tasksDir: string, task: string, now = Date.now()): boolean =>
  now - statSync(fileOf(tasksDir, task)).mtimeMs >= KEPT_MS;

/**
 * Look at all that is written down here, as a host that starts does. A change that a stop left half written goes. The
 * answer is the tasks whose record cannot be used, with why.
 */
export function unusable(tasksDir: string, log: (text: string) => void): { task: string; why: string }[] {
  if (!existsSync(tasksDir)) return [];
  const names = readdirSync(tasksDir),
    found: { task: string; why: string }[] = [];
  for (const n of names)
    if (/^T-\d+\.json\.tmp$/.test(n))
      try {
        rmSync(join(tasksDir, n), { recursive: true, force: true });
      } catch {
        // Written over by the next change, or taken away at the next look.
      }
  for (const task of new Set(names.flatMap((n) => /^(T-\d+)(?:\.json|\.mail\.json)?$/.exec(n)?.[1] ?? [])))
    try {
      open(tasksDir, task, log);
    } catch (e) {
      const why = String((e as Error).message).slice(0, 300);
      if (e instanceof Unusable) found.push({ task, why });
      else log(`${task} is not run here yet: what is written down of it could not be read (${why})`);
    }
  return found;
}
