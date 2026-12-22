// A task at work, written down. A run whose lead is in the middle of a turn can be cut off: the host is
// stopped or killed, the machine is restarted, a laptop is closed until its lease has run out, the hub
// cannot be reached and gives the task to be claimed again. The work is not lost by that: the folder is on
// this machine, and so is the harness's session. What the next run of the task needs to go on in both is a
// few facts, kept in the task's own folder from the moment the work begins and taken away when the run ends
// with a result. A host that is offered the task again, and is still the one the hub has its session on,
// finds them here and goes on, in place of beginning again (runner.ts). And a host that starts and finds one
// here that the hub still has as its own asks for it at once, without waiting for an offer (host.ts).
//
// Beside `waiting.json` (waiting.ts), which is for a run that has nothing running and still holds its claim.
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { InboxItem } from "@hypha/protocol";
import type { Work } from "./git";

export interface Going {
  /** The shape of this record. One a later program wrote in another shape is left alone. */
  v: 1;
  task: string;
  /**
   * The epoch the run held the task by. A host that starts again and still holds the task by it asks the hub
   * for the task by this, and has it at once. Left out by a program before that could be asked.
   */
  epoch?: number;
  /** The harness that leads it, and that harness's own id for the session, once a turn has said it. */
  harness: string;
  session?: string;
  /**
   * The account of the harness the task runs on, when it runs on its owner's sign-in (accounts.ts). A session
   * is continued only from the folder it was begun in. Left out: it runs on a key lent to it.
   */
  account?: { name: string; dir: string | null };
  /** The task's copy of the project, with what of it this host has put on the remote. */
  work: Work;
  /**
   * What the harness had counted for that session when its last whole turn ended, for a harness whose figures
   * are totals for the session: a run that goes on in it reports what was used since, not all of it again.
   */
  counted?: { session: string; input: number; cached: number; written: number; output: number; costUsd?: number };
  /**
   * What arrived for the lead and no whole turn has dealt with yet. The hub was told that it was read, so it is
   * nowhere else. It may have been part of the turn that was cut off: twice is better than not at all.
   */
  arrived?: InboxItem[];
}

const NAME = "going.json";
export const fileOf = (tasksDir: string, task: string) => join(tasksDir, task, NAME);

/** Write it down, whole or not at all. Nothing is written for a folder that is not there. */
export function keep(tasksDir: string, g: Going): void {
  if (!existsSync(join(tasksDir, g.task))) return;
  const f = fileOf(tasksDir, g.task);
  mkdirSync(join(tasksDir, g.task), { recursive: true, mode: 0o700 });
  writeFileSync(`${f}.tmp`, JSON.stringify(g), { mode: 0o600 });
  renameSync(`${f}.tmp`, f);
}

export const drop = (tasksDir: string, task: string): void => rmSync(fileOf(tasksDir, task), { force: true });

/** What is written down of one task, or null when there is nothing this program can read, or its folder has gone. */
export function one(tasksDir: string, task: string): Going | null {
  try {
    const g = JSON.parse(readFileSync(fileOf(tasksDir, task), "utf8")) as Going;
    return g?.v === 1 && g.task === task && typeof g.harness === "string" && !!g.work?.dir && existsSync(g.work.dir)
      ? g
      : null;
  } catch {
    return null;
  }
}

/** Every task written down here, oldest first. */
export function all(tasksDir: string): Going[] {
  if (!existsSync(tasksDir)) return [];
  return readdirSync(tasksDir)
    .filter((name) => existsSync(fileOf(tasksDir, name)))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    .flatMap((name) => one(tasksDir, name) ?? []);
}
