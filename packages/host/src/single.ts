import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const commandOf = (pid: number): string => {
  const r = Bun.spawnSync(
    process.platform === "win32"
      ? [
          "powershell",
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`,
        ]
      : ["ps", "-o", "command=", "-p", String(pid)],
    { stderr: "ignore" },
  );
  return r.exitCode === 0 ? r.stdout.toString() : "";
};

/** Is this process the Hypha program? A number written down earlier may by now be some other program's. */
export const ours = (pid: number, command = commandOf): boolean => /main\.ts|hypha-host/.test(command(pid));

/** The process running as this folder's host, if there is one and it is not this process. */
export function holder(dir: string, self = process.pid, command = commandOf): number | null {
  let pid = 0;
  try {
    pid = Number(readFileSync(join(dir, "host.pid"), "utf8").trim());
  } catch {
    // None was written down.
  }
  return Number.isInteger(pid) && pid > 0 && pid !== self && ours(pid, command) ? pid : null;
}

/**
 * One host per state folder: a second would end the first one's running tasks as leftovers.
 * Returns the process already running as this folder's host, or null after writing this one down in its place.
 * A number left by a host that is gone may by now be some other program's, so the program is looked at too.
 */
export function other(dir: string, self = process.pid, command = commandOf): number | null {
  const pid = holder(dir, self, command);
  if (pid) return pid;
  writeFileSync(join(dir, "host.pid"), `${self}\n`, { mode: 0o600 });
  return null;
}
