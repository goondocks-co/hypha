// Which folder a host keeps its tasks in. Every hub, and every workspace of one, counts its tasks from T-1, and
// what is kept here of a task (its folder, waiting.ts, going.ts, mail.ts, its lead's log) goes by that name. A
// machine that is linked to another hub therefore keeps the new one's tasks in a folder of their own, and finds the
// old one's as it left them when it is linked back.
//
// The first is `tasks`, as it was before there could be others. A note in it says whose it is; one with no note
// is of the hub the machine is linked to when it is first looked at. Nothing is ever moved: the work folders, the
// harnesses' sessions and what is written down of both hold their full paths.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const NOTE = "hub.json";

/** Whose tasks a folder holds. */
export interface Owner {
  hub: string;
  workspace: string;
}

function ownerOf(dir: string): Owner | null {
  let text: string;
  try {
    text = readFileSync(join(dir, NOTE), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
  try {
    const o = JSON.parse(text) as Partial<Owner> | null;
    if (typeof o?.hub === "string" && typeof o.workspace === "string") return { hub: o.hub, workspace: o.workspace };
  } catch {
    // Said below, as for one that says something else.
  }
  throw new Error(`${join(dir, NOTE)} does not say which hub and workspace the tasks beside it are of`);
}

/** Every folder here that tasks are kept in, the first one first. */
const all = (stateDir: string): string[] =>
  readdirSync(stateDir)
    .filter((n) => /^tasks(?:-[0-9a-f]{12})?$/.test(n))
    .sort()
    .map((n) => join(stateDir, n));

/**
 * The folder for the tasks of this hub's workspace, made when there is none. The note in a folder says whose it is,
 * never its name, and one that is there is never written over. It throws when none is this owner's and the folders
 * or a note cannot be read: that one may be, and a guess could give one hub's work to another's task.
 */
export function tasksDirOf(stateDir: string, owner: Owner): string {
  // One written by hand in the settings may end in a slash, and is the same hub.
  const o = { hub: owner.hub.replace(/\/+$/, ""), workspace: owner.workspace };
  let unread: unknown;
  const whose = new Map<string, Owner | null>();
  for (const dir of all(stateDir))
    try {
      const x = ownerOf(dir);
      if (x?.hub === o.hub && x.workspace === o.workspace) return dir;
      whose.set(dir, x);
    } catch (e) {
      unread ??= e;
    }
  if (unread) throw unread;
  const first = join(stateDir, "tasks"),
    name = createHash("sha256")
      .update(JSON.stringify([o.hub, o.workspace]))
      .digest("hex")
      .slice(0, 12);
  const dir = whose.get(first) ? join(stateDir, `tasks-${name}`) : first;
  // Read again here, whatever was found above: this is all that keeps another's note from being written over.
  if (ownerOf(dir)) throw new Error(`${dir} is where this hub's tasks go, and its note says that it is another's`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const f = join(dir, NOTE);
  writeFileSync(`${f}.tmp`, JSON.stringify(o), { mode: 0o600 });
  renameSync(`${f}.tmp`, f);
  return dir;
}

/**
 * The folders here that hold unfinished tasks of other hubs than the one `dir` is for, or what arrived for one. Only
 * told: it never throws.
 */
export function leftElsewhere(stateDir: string, dir: string): string[] {
  const holds = (d: string) => {
    try {
      return readdirSync(d).some((n) => /^T-\d+(?:\.mail\.json)?$/.test(n));
    } catch {
      return false; // not a folder, or not to be read now
    }
  };
  try {
    return all(stateDir).filter((d) => d !== dir && holds(d));
  } catch {
    return [];
  }
}
