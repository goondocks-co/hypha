// What a sandboxed lead must be able to read to run at all: the programs on its PATH that live under the home
// folder, which is otherwise closed to it. System paths are open already.
import { existsSync, lstatSync, readlinkSync, realpathSync } from "node:fs";
import { delimiter, dirname, join, resolve, sep } from "node:path";

/**
 * The folder a program needs open to run from `target`. One installed with a package manager is rarely one
 * package: the name on PATH is a script in one, and what it starts is in another, inside it or beside it
 * (as Codex is installed by npm and by Bun). So for those it is the whole tree of installed packages.
 */
function installed(target: string, home: string): string {
  const parts = target.slice(home.length + 1).split(sep),
    tree = parts.indexOf("node_modules"),
    // A program inside a macOS application reads the rest of the application: its resources and its seal.
    app = parts.findIndex((part, i) => part.endsWith(".app") && parts[i + 1] === "Contents");
  if (tree >= 0) return join(home, ...parts.slice(0, tree + 1));
  return app >= 0 ? join(home, ...parts.slice(0, app + 1)) : dirname(target);
}

/**
 * The links between a name and its program, the name itself left out. A name on PATH may lead to its program
 * through a second link in another folder (as Claude Code's own installer leaves it: the name links to a
 * version, and the version links into the application it came in). Each must be readable to be followed.
 */
function between(name: string): string[] {
  const links: string[] = [];
  for (let at = name, n = 0; n < 40; n++) {
    let to: string;
    try {
      if (!lstatSync(at).isSymbolicLink()) break;
      to = resolve(dirname(at), readlinkSync(at));
    } catch {
      break;
    }
    if (at !== name) links.push(at);
    at = to;
  }
  return links;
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
    // A program's name is often a link into the folder it was installed to, sometimes by way of another link.
    const target = realpathSync(at),
      folders = [...between(at).map(dirname), ...(under(target) ? [installed(target, home)] : [])];
    for (const folder of folders)
      if (under(folder) && ![...out].some((d) => folder === d || folder.startsWith(d + sep))) out.add(folder);
  }
  return [...out];
}
