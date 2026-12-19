// Ending a command the host started for a task that is not confined, with what it started.
//
// A confined task is ended by its sandbox, which knows everything inside it. An unconfined one is a plain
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
  try {
    const out = Bun.spawnSync(["pgrep", "-P", String(pid)], { stdout: "pipe", stderr: "ignore" });
    const kids = out.stdout
      .toString()
      .split("\n")
      .map((l) => Number(l.trim()))
      .filter((n) => Number.isInteger(n) && n > 0);
    return [...kids.flatMap(descendants), ...kids];
  } catch {
    return [];
  }
}

/**
 * How to start a command by its name: the full path of its program, as the first words of a command line.
 * Null: there is no such program.
 *
 * On Windows a name is looked up the way a shell would, and what is found may be a script (`codex.cmd`).
 * A script runs through `cmd.exe`, which reads a task's text (its prompt is an argument) as commands, so a
 * host never starts one. The one kind it can get past is npm's: the script npm writes for a tool installed
 * with it only starts Node on a file, so the host starts Node on that file itself.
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

/** What npm's script for a tool starts: Node, and the tool's own file. Null: not a script npm wrote. */
export function npmScript(script: string, path = process.env.PATH): string[] | null {
  let file: string | null;
  try {
    file = npmTarget(readFileSync(script, "utf8"));
  } catch {
    return null;
  }
  if (!file) return null;
  // Node beside the script is the one the script itself would use; otherwise the one on PATH.
  const dir = dirname(script),
    beside = join(dir, "node.exe"),
    node = existsSync(beside) ? beside : Bun.which("node", path === undefined ? {} : { PATH: path }),
    target = join(dir, file);
  return node && /\.exe$/i.test(node) && existsSync(target) ? [node, target] : null;
}
