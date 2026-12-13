// What the tests need of a machine that is not the same everywhere.
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

export const windows = process.platform === "win32";

/**
 * Git for Windows keeps its shell in `bin` at the top of its own folder. Where `git` itself is found under
 * that folder differs from one install to the next (`cmd`, or `mingw64\bin` and the like), so the search
 * goes up from it.
 */
function gitShell(): string {
  let dir = dirname(Bun.which("git") ?? "");
  for (let n = 0; n < 4 && dir !== dirname(dir); n++, dir = dirname(dir)) {
    const sh = join(dir, "bin", "sh.exe");
    if (existsSync(sh)) return sh;
  }
  return Bun.which("sh") ?? "sh.exe";
}

/** A POSIX shell for stand-in harnesses and hooks: the system's, or on Windows the one Git brings with it. */
export const SH = windows ? gitShell() : "/bin/sh";

/** A path as a shell script can hold it: to a POSIX shell a backslash is not part of a name. */
export const inSh = (path: string) => path.replaceAll("\\", "/");
