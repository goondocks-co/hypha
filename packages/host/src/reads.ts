// What a confined lead must be able to read to run at all: the programs on its PATH that live under the home
// folder, which is otherwise closed to it. System paths are open already.
import { existsSync, realpathSync } from "node:fs";
import { delimiter, dirname, join, sep } from "node:path";

/** Folders on PATH under `home`, and where the named programs really live when that is somewhere else under `home`. */
export function programs(path: string, home: string, bins: string[]): string[] {
  if (!home) return [];
  const under = (p: string) => p === home || p.startsWith(home + sep);
  const dirs = [...new Set(path.split(delimiter).filter((d) => d && under(d) && existsSync(d)))],
    out = new Set(dirs);
  for (const bin of bins) {
    const at = dirs.map((d) => join(d, bin)).find(existsSync);
    if (!at) continue;
    // A program's name is often a link into the folder it was installed to.
    const target = realpathSync(at),
      folder = dirname(target);
    if (under(target) && ![...out].some((d) => folder === d || folder.startsWith(d + sep))) out.add(folder);
  }
  // Never the home folder itself, however PATH was written.
  out.delete(home);
  return [...out];
}
