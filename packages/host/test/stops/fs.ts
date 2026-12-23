// `node:fs` for the host's own modules in the stop test (../stops.test.ts): the same, but each change under the
// tasks folder is a step the host may be killed after. machine.ts puts it in place of theirs.
import * as real from "node:fs";
import { join, relative, sep } from "node:path";
import { room, step } from "./step";

export * from "node:fs";

/** A file of the tasks folder by a name that is the same in each run, or null when it is not one. */
const named = (path: unknown): string | null => {
  const at = relative(process.env.STOP_TASKS!, String(path)).split(sep);
  if (at[0] === "..") return null;
  // Below a task's folder only what the host keeps there itself is told apart: the rest is the copy of the project.
  return at
    .slice(0, 2)
    .join("/")
    .replace(/\d{10,}/g, "N");
};
const counted =
  <A extends unknown[], R>(what: string, change: (...a: A) => R, path = 0) =>
  (...a: A): R => {
    const name = named(a[path]);
    if (name && !what.startsWith("remove")) room(`${what} ${name}`);
    const r = change(...a);
    if (name) step(`${what} ${name}`);
    return r;
  };
export const writeFileSync = counted("write", real.writeFileSync);
export const renameSync = counted("rename to", real.renameSync, 1);
const gone = counted("remove", real.rmSync);
/** A folder goes one part after another, and a host may be killed between any two. */
export const rmSync = (path: real.PathLike, o?: real.RmOptions): void => {
  const name = named(path);
  if (name && !name.includes("/") && o?.recursive && real.statSync(path, { throwIfNoEntry: false })?.isDirectory())
    for (const part of real.readdirSync(path).slice(0, -1)) {
      real.rmSync(join(String(path), part), o);
      step(`remove part of ${name}`);
    }
  gone(path, o);
};
