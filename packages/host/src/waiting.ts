// A task that waits, written down. A run whose lead has asked a person a question, or waits for tasks it
// opened, has nothing running: what it needs to go on is a few facts. They are kept in the task's own folder,
// so that the wait outlives the host program: it may stop for a new version of itself, the machine may be
// restarted, a laptop may be closed for days. A host that starts finds what waits here and takes it up again.
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { InboxItem, Task, UsageReport } from "@hypha/protocol";
import type { Work } from "./git";

export interface Waiting {
  /** The shape of this record. One a later program wrote in another shape is left alone. */
  v: 1;
  /** The task as the hub gave it when it was claimed. */
  task: Task;
  /** The epoch this host holds it by: it goes on by the same one, with nothing claimed again. */
  epoch: number;
  /** The harness that leads it, and that harness's own id for the session: what a turn continues. */
  harness: string;
  session?: string;
  /**
   * The account of the harness the task runs on, when it runs on its owner's sign-in (accounts.ts): its name
   * and the folder it is signed in from, null for the harness's default one. A session is continued only
   * from the folder it was begun in, so a task taken up again goes on with this one.
   */
  account?: { name: string; dir: string | null };
  /** The task's copy of the project, as `prepare` made it: the folder is kept as it is while the task waits. */
  work: Work;
  /** What it waits for: a person's answer, or tasks its lead opened. */
  for: "answer" | "tasks";
  /** What the lead asked, and what it had said. A session that was not kept is begun again from these. */
  question?: string;
  summary: string;
  /** The tasks the lead has been told the end of. */
  told: string[];
  /** What the run had used when it began to wait: its reports are totals, and go on from here. */
  usage: UsageReport | null;
  /** What has arrived for it since: written here before the hub is told it was read. */
  arrived: InboxItem[];
}

const NAME = "waiting.json";
export const fileOf = (tasksDir: string, task: string) => join(tasksDir, task, NAME);

/** Write a task's wait, whole or not at all. */
export function keep(tasksDir: string, w: Waiting): void {
  const f = fileOf(tasksDir, w.task.id);
  mkdirSync(join(tasksDir, w.task.id), { recursive: true, mode: 0o700 });
  writeFileSync(`${f}.tmp`, JSON.stringify(w), { mode: 0o600 });
  renameSync(`${f}.tmp`, f);
}

export const drop = (tasksDir: string, task: string): void => rmSync(fileOf(tasksDir, task), { force: true });

export const waits = (tasksDir: string, task: string): boolean => existsSync(fileOf(tasksDir, task));

/** One task's wait, or null when there is none this program can read. */
export function one(tasksDir: string, task: string): Waiting | null {
  try {
    const w = JSON.parse(readFileSync(fileOf(tasksDir, task), "utf8")) as Waiting;
    return w?.v === 1 && w.task?.id === task && typeof w.epoch === "number" && !!w.work?.dir ? w : null;
  } catch {
    return null;
  }
}

/** Every wait kept here, oldest task first. */
export function all(tasksDir: string): Waiting[] {
  if (!existsSync(tasksDir)) return [];
  return readdirSync(tasksDir)
    .filter((name) => waits(tasksDir, name))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    .flatMap((name) => one(tasksDir, name) ?? []);
}
