// What a confined lead must be able to read to run at all: the programs on its PATH that live under the home
// folder, which is otherwise closed to it. System paths are open already.
import { existsSync, realpathSync } from "node:fs";
import { delimiter, dirname, join, sep } from "node:path";

/**
 * The folder a program needs open to run from `target`. One installed with a package manager is rarely one
 * package: the name on PATH is a script in one, and what it starts is in another, inside it or beside it
 * (as Codex is installed by npm and by Bun). So for those it is the whole tree of installed packages.
 */
function installed(target: string, home: string): string {
  const parts = target.slice(home.length + 1).split(sep),
    tree = parts.indexOf("node_modules");
  return tree < 0 ? dirname(target) : join(home, ...parts.slice(0, tree + 1));
}

/** Folders on PATH under `home`, and where the named programs really live when that is somewhere else under `home`. */
export function programs(path: string, home: string, bins: string[]): string[] {
  if (!home) return [];
  const under = (p: string) => p.startsWith(home + sep); // never the home folder itself, however PATH was written
  const dirs = [...new Set(path.split(delimiter).filter((d) => d && (d === home || under(d)) && existsSync(d)))],
    out = new Set(dirs.filter(under));
  for (const bin of bins) {
    const at = dirs.map((d) => join(d, bin)).find(existsSync);
    if (!at) continue;
    // A program's name is often a link into the folder it was installed to.
    const target = realpathSync(at),
      folder = under(target) ? installed(target, home) : "";
    if (folder && under(folder) && ![...out].some((d) => folder === d || folder.startsWith(d + sep))) out.add(folder);
  }
  return [...out];
}
