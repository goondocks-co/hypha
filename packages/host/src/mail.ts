// What has arrived for a task's lead and no turn has dealt with yet, written down. The hub forgets an item once it
// is told that it was read, and a lead reads only between its turns, so in the meantime the item is nowhere but
// here. It is written before the hub is told, and goes once a turn that was given it has ended well: a host that
// stops anywhere between gives it again. Twice is better than not at all.
//
// One file for each task, beside the task's folder and not in it: the folder is made anew when a task is begun
// again, and what is kept in it of a wait or of work (waiting.ts, going.ts) comes and goes with the turns. Its
// name also says which hub and workspace the task is of: each counts its tasks from T-1, and a machine may be
// linked to another.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { InboxItem } from "@hypha/protocol";

const KEPT_MS = 30 * 24 * 60 * 60 * 1000;

/** Where the mail of one hub's workspace is kept. */
export interface Place {
  tasksDir: string;
  hubUrl: string;
  workspace: string;
}

const endOf = (p: Place) =>
  `.${createHash("sha256")
    .update(JSON.stringify([p.hubUrl, p.workspace]))
    .digest("hex")
    .slice(0, 12)}.mail.json`;
export const fileOf = (p: Place, task: string) => join(p.tasksDir, task + endOf(p));

/** Is this the name of a file of this hub's workspace? */
export const isOf = (p: Place, name: string): boolean => name.endsWith(endOf(p));

/** Write down all that is still to be dealt with, whole or not at all. It throws when it cannot be written. */
export function keep(p: Place, task: string, items: InboxItem[]): void {
  if (!items.length) return drop(p, task);
  const f = fileOf(p, task);
  mkdirSync(p.tasksDir, { recursive: true, mode: 0o700 });
  writeFileSync(`${f}.tmp`, JSON.stringify({ v: 1, items }), { mode: 0o600 });
  renameSync(`${f}.tmp`, f);
}

export const drop = (p: Place, task: string): void => rmSync(fileOf(p, task), { force: true });

/** Has it all that is read of an item here? One without would fail the run at each try. */
const whole = (x: InboxItem | null) =>
  Number.isInteger(x?.id) &&
  typeof x?.kind === "string" &&
  typeof x.taskId === "string" &&
  typeof x.body === "object" &&
  x.body !== null;

/**
 * What is written down for a task. It throws when there is a file and it cannot be read now. One that is read and
 * makes no sense to this program is put aside, never written over, and `odd` is told its new name.
 */
export function read(p: Place, task: string, odd: (file: string) => void = () => {}): InboxItem[] {
  const f = fileOf(p, task);
  let text: string;
  try {
    text = readFileSync(f, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
  try {
    const kept = JSON.parse(text) as { v: number; items: InboxItem[] } | null;
    if (kept?.v === 1 && Array.isArray(kept.items) && kept.items.every(whole)) return kept.items;
  } catch {
    // Put aside below, as one in another shape is.
  }
  const aside = `${f}.${Date.now()}.unread`;
  renameSync(f, aside);
  odd(aside);
  return [];
}

/** Write down one more, for a task that has no run here now. */
export function add(p: Place, task: string, item: InboxItem): void {
  const kept = read(p, task);
  if (!kept.some((x) => x.id === item.id)) keep(p, task, [...kept, item]);
}

/**
 * Take away what is kept for tasks of this hub that have ended since: it is for nobody now. That of a task the hub
 * does not know goes when nothing was written to it for a month.
 */
export async function clear(
  p: Place,
  o: { ended(task: string): Promise<boolean | null | "unknown">; here(task: string): boolean; log(text: string): void },
  now = Date.now(),
): Promise<void> {
  if (!existsSync(p.tasksDir)) return;
  const end = endOf(p);
  for (const name of readdirSync(p.tasksDir)) {
    if (!name.endsWith(end)) continue;
    const task = name.slice(0, -end.length);
    if (o.here(task)) continue;
    const ended = await o.ended(task).catch(() => null);
    if (!ended || o.here(task)) continue;
    try {
      // A hub forgets a task that ended long ago, and says the same of one it will not show this machine.
      if (ended === "unknown" && now - statSync(join(p.tasksDir, name)).mtimeMs < KEPT_MS) continue;
      drop(p, task);
    } catch (e) {
      // Tried again at the next look; the others go all the same.
      o.log(`${task} what had arrived for it could not be taken away: ${String(e).slice(0, 160)}`);
    }
  }
}
