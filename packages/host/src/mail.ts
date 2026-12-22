// What has arrived for a task's lead and no turn has dealt with yet, written down. The hub forgets an item once it
// is told that it was read, and a lead reads only between its turns, so in the meantime the item is nowhere but
// here. It is written before the hub is told, and goes once a turn that was given it has ended well: a host that
// stops anywhere between gives it again. Twice is better than not at all.
//
// One file for each task, beside the task's folder and not in it: the folder is made anew when a task is begun
// again, and what is kept in it of a wait or of work (waiting.ts, going.ts) comes and goes with the turns.
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { InboxItem } from "@hypha/protocol";

const END = ".mail.json";
export const fileOf = (tasksDir: string, task: string) => join(tasksDir, task + END);

/** Write down all that is still to be dealt with, whole or not at all. It throws when it cannot be written. */
export function keep(tasksDir: string, task: string, items: InboxItem[]): void {
  if (!items.length) return drop(tasksDir, task);
  const f = fileOf(tasksDir, task);
  mkdirSync(tasksDir, { recursive: true, mode: 0o700 });
  writeFileSync(`${f}.tmp`, JSON.stringify({ v: 1, items }), { mode: 0o600 });
  renameSync(`${f}.tmp`, f);
}

export const drop = (tasksDir: string, task: string): void => rmSync(fileOf(tasksDir, task), { force: true });

/** What is written down for a task: nothing, when there is no file this program can read. */
export function read(tasksDir: string, task: string): InboxItem[] {
  try {
    const kept = JSON.parse(readFileSync(fileOf(tasksDir, task), "utf8")) as { v: number; items: InboxItem[] };
    return kept.v === 1 && Array.isArray(kept.items) ? kept.items : [];
  } catch {
    return [];
  }
}

/** The tasks something is written down for. */
export const all = (tasksDir: string): string[] =>
  existsSync(tasksDir)
    ? readdirSync(tasksDir)
        .filter((name) => name.endsWith(END))
        .map((name) => name.slice(0, -END.length))
    : [];
