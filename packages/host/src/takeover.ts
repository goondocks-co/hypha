// What programs before 0.20.2 kept of a task, in up to four files: `waiting.json`, `going.json` and `usage.json` in the
// task's folder and `T-n.mail.json` beside it. It is made the task's one record (record.ts) all of it or not at all. A
// file that cannot be read, or that makes no sense, is no reason to go on with the rest: nobody could say what is
// missing then. Everything is left as it is, and the task is not run here.
import { existsSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import type { InboxItem, UsageReport } from "@hypha/protocol";
import { discard, putBack } from "./git";
import type { Rec } from "./record";

/** What is written down can be read and makes no sense: trying again changes nothing. */
export class Unusable extends Error {}

const INSIDE = ["waiting.json", "going.json", "usage.json"];

/** The old files there are of a task. */
export const oldFiles = (tasksDir: string, task: string): string[] =>
  [join(tasksDir, `${task}.mail.json`), ...INSIDE.map((n) => join(tasksDir, task, n))].filter((f) => existsSync(f));

/** The task a name in the tasks folder is of, when it is one an old program may have left. */
export const oldTask = (name: string): string | undefined =>
  /^(T-\d+)(?:\.mail\.json|\.before|\.left)?$/.exec(name)?.[1];

/**
 * Put the folder right first, as nothing is written down of the task by this program yet. `T-n.left` is a folder that was
 * done with and could not be removed. `T-n.before` is the copy that another was to replace: the old files went aside
 * with it, and are in the folder itself again only once the new copy was whole.
 */
export function settleFolder(tasksDir: string, task: string): void {
  const root = join(tasksDir, task),
    before = `${root}.before`,
    left = `${root}.left`;
  const drop = (folder: string) => {
    const held = existsSync(folder) ? discard(folder) : null;
    if (held) throw new Error(held);
  };
  if (statSync(left, { throwIfNoEntry: false })?.isFile()) {
    drop(before);
    drop(root);
    rmSync(left, { force: true });
  }
  if (!existsSync(before)) return;
  if (existsSync(join(root, "going.json"))) return drop(before);
  // Which of the two is the whole one cannot be told once both hold work.
  if (existsSync(join(root, "work"))) throw new Unusable(`both ${root} and ${before} hold work`);
  putBack(root);
}

interface Old {
  v?: unknown;
  task?: any;
  epoch?: number;
  harness?: unknown;
  work?: { dir?: unknown; root?: unknown };
  items?: InboxItem[];
  [k: string]: any;
}

/** What the old files say, as one record. Null when there are none. */
export function readOld(tasksDir: string, task: string): Rec | null {
  if (!oldFiles(tasksDir, task).length) return null;
  const [wait, going, usage] = INSIDE.map((n) => join(tasksDir, task, n)) as [string, string, string];
  const read = (f: string, sense: (x: Old) => boolean): Old | null => {
    let text: string;
    try {
      text = readFileSync(f, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw e;
    }
    let x: Old | null = null;
    try {
      x = JSON.parse(text);
    } catch {
      // Said below, as one in another shape is.
    }
    // A run that had counted nothing yet may have written that down.
    if (x === null && text.trim() === "null" && f === usage) return null;
    if (!x || typeof x !== "object" || !sense(x)) throw new Unusable(`${f} makes no sense`);
    return x;
  };
  const led = (x: Old) =>
      x.v === 1 && typeof x.harness === "string" && typeof x.work?.dir === "string" && typeof x.work.root === "string",
    counts = (x: Old) => Number.isInteger(x.run) && Array.isArray(x.counted);
  const w = read(
      wait,
      (x) =>
        led(x) &&
        x.task?.id === task &&
        typeof x.epoch === "number" &&
        typeof x.summary === "string" &&
        Array.isArray(x.told) &&
        (x.usage == null || counts(x.usage)) &&
        (x.arrived === undefined || Array.isArray(x.arrived)),
    ),
    g = read(going, (x) => led(x) && x.task === task && (x.epoch === undefined || typeof x.epoch === "number")),
    left = read(usage, counts) as UsageReport | null,
    mail = read(join(tasksDir, `${task}.mail.json`), (x) => x.v === 1 && Array.isArray(x.items)),
    at = w ?? g,
    used = left ?? (w?.usage as UsageReport | null | undefined);
  return {
    v: 1,
    task,
    ...(at && {
      stands: w ? "wait" : "work",
      // A program before the epoch was kept left none: no run of the hub's has that one.
      epoch: at.epoch ?? 0,
      harness: at.harness as string,
      ...(at.session && { session: at.session }),
      ...(at.account && { account: at.account }),
      work: at.work as unknown as Rec["work"],
      ...(g?.counted && { counted: g.counted }),
      ...(w && {
        wait: {
          task: w.task as never,
          for: w.for,
          ...(w.question && { question: w.question }),
          summary: w.summary,
          told: w.told,
        },
      }),
    }),
    ...(used && { usage: { ...used, reported: used.reported ?? null } }),
    ...(left && { unsaid: true as const }),
    mail: [
      ...new Map([...((w?.arrived as InboxItem[]) ?? []), ...(mail?.items ?? [])].map((x) => [x?.id, x])).values(),
    ],
  } as Rec;
}
