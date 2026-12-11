import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const commandOf = (pid: number): string => {
  const r = Bun.spawnSync(["ps", "-o", "command=", "-p", String(pid)]);
  return r.exitCode === 0 ? r.stdout.toString() : "";
};

/**
 * One host per state folder: a second would end the first one's running tasks as leftovers.
 * Returns the process already running as this folder's host, or null after writing this one down in its place.
 * A number left by a host that is gone may by now be some other program's, so the program is looked at too.
 */
export function other(dir: string, self = process.pid, command = commandOf): number | null {
  const file = join(dir, "host.pid");
  let pid = 0;
  try {
    pid = Number(readFileSync(file, "utf8").trim());
  } catch {
    // None was written down.
  }
  if (Number.isInteger(pid) && pid > 0 && pid !== self && /main\.ts|hypha-host/.test(command(pid))) return pid;
  writeFileSync(file, `${self}\n`, { mode: 0o600 });
  return null;
}
