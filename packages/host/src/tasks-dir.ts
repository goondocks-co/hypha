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

/**
 * The folder for the tasks of this hub's workspace, made when there is none. It throws when a note cannot be read:
 * a guess could give one hub's work to another's task.
 */
export function tasksDirOf(stateDir: string, owner: Owner): string {
  // One written by hand in the settings may end in a slash, and is the same hub.
  const o = { hub: owner.hub.replace(/\/+$/, ""), workspace: owner.workspace };
  const same = (x: Owner) => x.hub === o.hub && x.workspace === o.workspace;
  const first = join(stateDir, "tasks"),
    whose = ownerOf(first);
  const name = createHash("sha256")
    .update(JSON.stringify([o.hub, o.workspace]))
    .digest("hex")
    .slice(0, 12);
  const dir = !whose || same(whose) ? first : join(stateDir, `tasks-${name}`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!ownerOf(dir)) {
    const f = join(dir, NOTE);
    writeFileSync(`${f}.tmp`, JSON.stringify({ hub: o.hub, workspace: o.workspace }), { mode: 0o600 });
    renameSync(`${f}.tmp`, f);
  }
  return dir;
}

/** The folders here that hold unfinished tasks of other hubs than the one `dir` is for. Only told: it never throws. */
export function leftElsewhere(stateDir: string, dir: string): string[] {
  const names = (d: string) => {
    try {
      return readdirSync(d);
    } catch {
      return []; // not a folder, or not to be read now
    }
  };
  return names(stateDir)
    .filter((n) => /^tasks(?:-[0-9a-f]{12})?$/.test(n))
    .map((n) => join(stateDir, n))
    .filter((d) => d !== dir && names(d).some((n) => /^T-\d+$/.test(n)));
}
