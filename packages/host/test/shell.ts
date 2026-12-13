// What the tests need of a machine that is not the same everywhere.
import { dirname, join } from "node:path";

export const windows = process.platform === "win32";

/** A POSIX shell for stand-in harnesses and hooks: the system's, or on Windows the one Git brings with it. */
export const SH = windows ? join(dirname(dirname(Bun.which("git") ?? "")), "bin", "sh.exe") : "/bin/sh";

/** A path as a shell script can hold it: to a POSIX shell a backslash is not part of a name. */
export const inSh = (path: string) => path.replaceAll("\\", "/");
