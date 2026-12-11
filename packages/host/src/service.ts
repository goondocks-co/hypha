// Keeping a host going: started when its owner signs in to the machine, and started again if it stops.
// launchd on macOS, the owner's own systemd on Linux. Nothing here needs an administrator.
import { join } from "node:path";

export const LABEL = "hypha-host";

export interface Want {
  platform: string;
  /** The owner's home folder and number on this machine. */
  home: string;
  uid: number;
  /** The command that runs the host. */
  program: string[];
  /** What the host needs from the shell it was installed from: where its harnesses are, and where it keeps things. */
  env: Record<string, string>;
  /** The file the host's own lines go to. */
  log: string;
}

interface CommandResult {
  exitCode: number;
  stdout: Buffer;
  stderr: Buffer;
}

export interface Step {
  run: string[];
  ok?: true;
  tries?: number;
  absent?: { run: string[]; matches(result: CommandResult): boolean };
}

export function stepFailure(
  step: Step,
  result: CommandResult,
  invoke: (command: string[]) => CommandResult,
): string | null {
  if (result.exitCode === 0 || step.ok || step.absent?.matches(invoke(step.absent.run))) return null;
  return result.stderr.toString().trim() || result.stdout.toString().trim() || `exit ${result.exitCode}`;
}

export interface Unit {
  path: string;
  text: string;
  /**
   * Commands that put it in place and start it, and that stop and remove it. One that fails with `ok` set is no
   * failure. One with `tries` is run again, a second apart, until it works or that many have failed.
   */
  start: Step[];
  stop: Step[];
  /** Something the owner may want to do that this cannot do for them. */
  note?: string;
}

const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
// systemd reads % and $ in a unit as its own; a doubled one is the character itself.
const quoted = (s: string) =>
  `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/%/g, "%%").replace(/\$/g, "$$$$")}"`;

/** What to write and run on this kind of machine. Null: Hypha does not know how to keep a host going here. */
export function unit(w: Want): Unit | null {
  const env = { ...w.env, HYPHA_SERVICE: "1" };
  for (const v of [...w.program, ...Object.values(env), w.log])
    if (/[\n\r\0]/.test(v)) throw new Error("A path or setting has a line break in it.");

  if (w.platform === "darwin") {
    const path = join(w.home, "Library", "LaunchAgents", `${LABEL}.plist`),
      at = `gui/${w.uid}`;
    const text = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${w.program.map((a) => `    <string>${xml(a)}</string>`).join("\n")}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
${Object.entries(env)
  .map(([k, v]) => `    <key>${xml(k)}</key><string>${xml(v)}</string>`)
  .join("\n")}
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ExitTimeOut</key><integer>30</integer>
  <key>StandardOutPath</key><string>${xml(w.log)}</string>
  <key>StandardErrorPath</key><string>${xml(w.log)}</string>
</dict>
</plist>
`;
    // A host that was running is told to stop and is given its 30 seconds to end; until it is gone launchd
    // refuses to start it again, so the start is tried for a little longer than that.
    const target = `${at}/${LABEL}`,
      bootout = ["launchctl", "bootout", target];
    return {
      path,
      text,
      start: [
        { run: bootout, ok: true },
        { run: ["launchctl", "bootstrap", at, path], tries: 40 },
      ],
      stop: [
        {
          run: bootout,
          absent: {
            run: ["launchctl", "print", target],
            matches: (r) =>
              r.exitCode !== 0 &&
              r.stderr
                .toString()
                .split("\n")
                .some((line) => line === `Could not find service "${LABEL}" in domain for user gui: ${w.uid}`),
          },
        },
      ],
    };
  }

  if (w.platform === "linux") {
    const path = join(w.home, ".config", "systemd", "user", `${LABEL}.service`);
    const text = `[Unit]
Description=Hypha host: takes work for this machine's owner

[Service]
ExecStart=${w.program.map(quoted).join(" ")}
${Object.entries(env)
  .map(([k, v]) => `Environment=${quoted(`${k}=${v}`)}`)
  .join("\n")}
Restart=always
RestartSec=5
TimeoutStopSec=30
StandardOutput=append:${w.log}
StandardError=append:${w.log}

[Install]
WantedBy=default.target
`;
    const absent = {
      run: ["systemctl", "--user", "show", "--property=LoadState", "--value", `${LABEL}.service`],
      matches: (r: CommandResult) => r.stdout.toString().trim() === "not-found" && !r.stderr.toString().trim(),
    };
    return {
      path,
      text,
      start: [
        { run: ["systemctl", "--user", "daemon-reload"] },
        { run: ["systemctl", "--user", "enable", `${LABEL}.service`] },
        { run: ["systemctl", "--user", "restart", `${LABEL}.service`] },
      ],
      stop: [
        { run: ["systemctl", "--user", "stop", `${LABEL}.service`], absent },
        { run: ["systemctl", "--user", "disable", `${LABEL}.service`], absent },
        { run: ["systemctl", "--user", "daemon-reload"] },
      ],
      note: "It runs while you are signed in to this machine. To keep it running when you are not: loginctl enable-linger",
    };
  }
  return null;
}
