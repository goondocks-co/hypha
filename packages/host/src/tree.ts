// Ending a command the host started for a task that is outside the sandbox, with what it started.
//
// A sandboxed task is ended by its sandbox, which knows everything inside it. A task outside the sandbox is a plain
// child of the host. On macOS and Linux it is sent the signal and nothing more, as it always was. On Windows
// a signal is not a thing: ending a process ends that one process and leaves what it started running, so the
// whole tree under it is ended by the system's own `taskkill`.
import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import type { Subprocess } from "bun";

export function endTree(proc: Subprocess, signal: "SIGINT" | "SIGKILL"): void {
  if (process.platform !== "win32") {
    proc.kill(signal);
    return;
  }
  const done = Bun.spawnSync(["taskkill", "/PID", String(proc.pid), "/T", "/F"], {
    stdout: "ignore",
    stderr: "ignore",
    windowsHide: true,
  });
  // Already gone, or taskkill itself is missing: end the one process the ordinary way, which is harmless on one that has ended.
  if (done.exitCode !== 0) proc.kill();
}

/**
 * Everything a process started that is still running, deepest first (macOS and Linux). A group is ended as
 * one, but a harness may start a command in a group of its own, which the end of the harness's group does not
 * reach: those are found here, before the harness is ended and they are nobody's. Empty where they cannot
 * be listed.
 */
export function descendants(pid: number): number[] {
  const kids = children(pid);
  return [...kids.flatMap(descendants), ...kids];
}

/** What a process started itself that is still running (macOS and Linux). Empty where they cannot be listed. */
function children(pid: number): number[] {
  try {
    const out = Bun.spawnSync(["pgrep", "-P", String(pid)], { stdout: "pipe", stderr: "ignore" });
    return out.stdout
      .toString()
      .split("\n")
      .map((l) => Number(l.trim()))
      .filter((n) => Number.isInteger(n) && n > 0);
  } catch {
    return [];
  }
}

/**
 * End a process by its number, with everything it started: one this program did not start (`hypha-host
 * uninstall` ends an updater so), or one given up on. On macOS and Linux each is stopped before what it
 * started is listed, so that none starts another in between and none is left with nobody when its parent
 * goes. Throws when the process has gone already.
 */
export function endFamily(pid: number): void {
  if (process.platform === "win32") {
    const done = Bun.spawnSync(["taskkill", "/PID", String(pid), "/T", "/F"], {
      stdout: "ignore",
      stderr: "ignore",
      windowsHide: true,
    });
    if (done.exitCode !== 0) process.kill(pid, "SIGKILL");
    return;
  }
  process.kill(pid, "SIGSTOP");
  const found = [pid];
  // The list grows as it is read: what each one found had started is looked for in its turn.
  for (const parent of found)
    for (const child of children(parent))
      try {
        process.kill(child, "SIGSTOP");
        found.push(child);
      } catch {
        // gone already
      }
  for (const one of found.reverse())
    try {
      process.kill(one, "SIGKILL");
    } catch {
      // gone already
    }
}

/**
 * How to start a command by its name: the full path of its program, as the first words of a command line.
 * Null: there is no such program.
 *
 * On Windows a name is looked up the way a shell would, and what is found may be a script (`codex.cmd`).
 * A script runs through `cmd.exe`, which reads a task's text (its prompt is an argument) as commands, so a
 * host never starts one. The one kind it can get past is npm's: the script npm writes for a tool installed
 * with it only starts Node on a file, or a program the tool brought with it (`opencode.exe`), so the host
 * starts that itself.
 */
export function program(name: string, path = process.env.PATH, platform = process.platform): string[] | null {
  const at = isAbsolute(name)
    ? existsSync(name)
      ? name
      : null
    : Bun.which(name, path === undefined ? {} : { PATH: path });
  if (!at) return null;
  if (platform !== "win32" || /\.(exe|com)$/i.test(at)) return [at];
  return /\.cmd$/i.test(at) ? npmScript(at, path) : null;
}

/** The file npm's script for a tool starts Node on, relative to the script's folder. Null: not a script npm wrote. */
export const npmTarget = (text: string): string | null =>
  // Its last line: "%_prog%"  "%dp0%\node_modules\<package>\<file>" %*
  /"%_prog%"\s+"%dp0%\\([^"%]+)"\s+%\*\s*$/.exec(text)?.[1] ?? null;

/**
 * The program npm's script starts for a tool that is a program of its own, as a path from the script's
 * folder. Null: it starts none. The path may go up a folder, as npm writes it for a tool installed in a
 * project (`%dp0%\..\<package>\...`): the script is its owner's, found on its owner's Path, and what is kept
 * out is a place the host cannot read from the line itself, a variable or a script.
 */
export const npmProgram = (text: string): string | null =>
  // Its last line, and all of it: "%dp0%\node_modules\<package>\bin\<name>.exe"   %*
  /(?:^|\n)[ \t]*"%dp0%\\([^"%]+\.exe)"\s+%\*\s*$/i.exec(text)?.[1] ?? null;

/**
 * What npm's script for a tool starts: Node and the tool's own file, or the tool's own program. Null: not a
 * script npm wrote.
 */
export function npmScript(script: string, path = process.env.PATH): string[] | null {
  let file: string | null, own: string | null;
  try {
    const text = readFileSync(script, "utf8");
    file = npmTarget(text);
    own = file ? null : npmProgram(text);
  } catch {
    return null;
  }
  const dir = dirname(script);
  if (own) return existsSync(join(dir, own)) ? [join(dir, own)] : null;
  if (!file) return null;
  // Node beside the script is the one the script itself would use; otherwise the one on PATH.
  const beside = join(dir, "node.exe"),
    node = existsSync(beside) ? beside : Bun.which("node", path === undefined ? {} : { PATH: path }),
    target = join(dir, file);
  return node && /\.exe$/i.test(node) && existsSync(target) ? [node, target] : null;
}

/**
 * Where Windows keeps the folders programs are looked for in: the machine's list, then the person's. An
 * installer adds its folder to one of them, and a program already running is not told. A host kept going by
 * Task Scheduler is started with the list of the day it was installed (service.ts), so a program installed
 * since (`gh`, a harness) is one its owner's terminal finds and the host does not. So a host on Windows reads
 * both lists each time it starts and looks in their folders too, after the ones it was given.
 */
export const STORED_PATHS = [
  "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment",
  "HKCU\\Environment",
];

/**
 * The folders in what `reg query <key> /v Path` prints. `%NAME%` in a stored list stands for a setting's
 * value; a name with no value here is left as written, which is no folder.
 */
export function storedFolders(printed: string, env: Record<string, string | undefined>): string[] {
  const value = /^[ \t]*Path[ \t]+REG_(?:EXPAND_)?SZ[ \t]+(.*)$/im.exec(printed)?.[1] ?? "";
  const named = (name: string) => Object.entries(env).find(([k]) => k.toLowerCase() === name.toLowerCase())?.[1];
  // Turned to values before the list is split: a setting may itself hold several folders.
  return value
    .replace(/%([^%;]+)%/g, (all, name) => named(name) ?? all)
    .split(";")
    .map((f) => f.trim())
    .filter(Boolean);
}

/** `path` with each of `more` that it does not name added after it. Windows reads a folder's name the same in either case, with or without a last backslash. */
export function withFolders(path: string, more: string[]): { path: string; added: string[] } {
  const key = (f: string) => f.toLowerCase().replace(/[\\/]+$/, "");
  const have = new Set(path.split(";").map(key));
  const added = more.filter((f) => {
    const k = key(f);
    if (!k || have.has(k)) return false;
    have.add(k);
    return true;
  });
  return { path: [path, ...added].filter(Boolean).join(";"), added };
}
