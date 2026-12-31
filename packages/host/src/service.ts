// Keeping a host going: started when its owner signs in to the machine, and started again if it stops.
// launchd on macOS, the owner's own systemd on Linux, a task of the owner's own in Task Scheduler on Windows.
// Nothing here needs an administrator.
import { existsSync } from "node:fs";
import { posix, win32 } from "node:path";

// A macOS or Linux unit is written the same whatever machine writes it.
const { join } = posix;

export const LABEL = "hypha-host";
/**
 * Windows has no signal that asks a program to stop, and ending a task in Task Scheduler leaves the host it
 * started running. So a host there is asked with a file of this name in its state folder: it ends its tasks
 * and goes when the file appears, as it does for a signal elsewhere. `install` and `uninstall` ask this way
 * before they touch the task (see main.ts).
 */
export const STOP = "host.stop";

/**
 * What a host kept running by the system is given from the shell `hypha-host install` ran in. The system
 * starts it with almost nothing, so whatever the host needs to do unattended what its owner does at a
 * terminal is written into its unit: where its harnesses are and where it keeps things; the way out of a
 * network that has only a proxy, and the certificates that proxy answers with (the hub connection and git
 * both read these); the owner's own choice of ssh for git; and on Linux the owner's ssh agent. macOS gives
 * every program it starts for a signed-in person its own agent's address, and Windows' agent has no address
 * to pass.
 */
export function kept(platform: string, env: Record<string, string | undefined>): Record<string, string> {
  const names = [
    ...["PATH", "LANG", "HYPHA_HOME", "HYPHA_STATE"],
    ...["HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "https_proxy", "http_proxy", "no_proxy"],
    ...["SSL_CERT_FILE", "NODE_EXTRA_CA_CERTS", "GIT_SSH_COMMAND"],
    ...(platform === "linux" ? ["SSH_AUTH_SOCK"] : []),
  ];
  const out: Record<string, string> = {};
  for (const name of names) {
    // Windows reads a name the same in either case: one line for each, not two.
    const twice = platform === "win32" && Object.keys(out).some((k) => k.toLowerCase() === name.toLowerCase());
    if (env[name] && !twice) out[name] = env[name]!;
  }
  return out;
}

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
  /** Windows: who the owner is to Task Scheduler (their security identifier, or DOMAIN\\name). */
  user?: string;
}

interface CommandResult {
  /** Null when the command was ended before it finished. */
  exitCode: number | null;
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
  return (
    result.stderr.toString().trim() ||
    result.stdout.toString().trim() ||
    (result.exitCode === null ? "ended before it finished" : `exit ${result.exitCode}`)
  );
}

export interface Unit {
  path: string;
  text: string;
  /** Windows: Task Scheduler reads its definitions as UTF-16. */
  encoding?: "utf16le";
  /** Another file the unit needs beside it. */
  also?: { path: string; text: string };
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

/**
 * Is Task Scheduler about to start a stopped host? Its task (below) starts one on every fifth minute of the
 * clock, and that is all that starts a host again on Windows. A host that stops by itself to move to a newer
 * program (auto.ts) does so in the seconds before one, and is then away for seconds, not for up to five
 * minutes. Should it still be stopping when the minute comes, that start is passed over and the next one,
 * five minutes on, starts it: as for a host that stopped at any other moment.
 */
export const startsSoon = (now: number = Date.now()): boolean => {
  const left = 300_000 - (now % 300_000);
  return left >= 3_000 && left <= 11_000;
};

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
      note: "It runs while you are signed in to this computer. To keep it running when you are not: loginctl enable-linger",
    };
  }

  if (w.platform === "win32") {
    if (!w.user) throw new Error("Windows did not say who is signed in, so no task could be written for them.");
    // Task Scheduler starts one program and gives it no settings and no file for its lines, so it starts a
    // small script that has them and runs the host.
    const dir = win32.dirname(w.log),
      script = win32.join(dir, `${LABEL}.cmd`),
      path = win32.join(dir, `${LABEL}.xml`);
    const values = [...w.program, ...Object.values(env), w.log, script];
    if (values.some((v) => v.includes('"'))) throw new Error("A path or setting has a quotation mark in it.");
    // In a script a percent sign starts a variable; a doubled one is the character itself.
    const lit = (s: string) => s.replace(/%/g, "%%");
    const also = {
      path: script,
      text: [
        "@echo off",
        "chcp 65001 >nul",
        ...Object.entries(env).map(([k, v]) => `set "${k}=${lit(v)}"`),
        `${w.program.map((a) => `"${lit(a)}"`).join(" ")} >> "${lit(w.log)}" 2>&1`,
        "",
      ].join("\r\n"),
    };
    // The owner's own task, with their ordinary rights (never an administrator's) and no window:
    // `conhost --headless` is Windows' own way to run a console program without one. It is started when they
    // sign in, and every five minutes after; a start while the host is running does nothing, so the second is
    // what starts a host again that has stopped. Task Scheduler has nothing nearer to "keep this running".
    const text = `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>Hypha host: takes work for this machine's owner</Description>
  </RegistrationInfo>
  <Triggers>
    <LogonTrigger>
      <Enabled>true</Enabled>
      <UserId>${xml(w.user)}</UserId>
    </LogonTrigger>
    <TimeTrigger>
      <Enabled>true</Enabled>
      <StartBoundary>2020-01-01T00:00:00</StartBoundary>
      <Repetition>
        <Interval>PT5M</Interval>
        <StopAtDurationEnd>false</StopAtDurationEnd>
      </Repetition>
    </TimeTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      <UserId>${xml(w.user)}</UserId>
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <StartWhenAvailable>true</StartWhenAvailable>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>conhost.exe</Command>
      <Arguments>${xml(`--headless cmd.exe /d /s /c ""${script}""`)}</Arguments>
    </Exec>
  </Actions>
</Task>
`;
    // Task Scheduler says in the reader's own language that a task is not there, so only the failure is read.
    const absent = {
      run: ["schtasks", "/Query", "/TN", LABEL],
      matches: (r: CommandResult) => r.exitCode !== null && r.exitCode !== 0,
    };
    return {
      path,
      text,
      encoding: "utf16le",
      also,
      start: [
        { run: ["schtasks", "/End", "/TN", LABEL], ok: true },
        { run: ["schtasks", "/Create", "/TN", LABEL, "/XML", path, "/F"] },
        { run: ["schtasks", "/Run", "/TN", LABEL] },
      ],
      stop: [
        { run: ["schtasks", "/End", "/TN", LABEL], absent },
        { run: ["schtasks", "/Delete", "/TN", LABEL, "/F"], absent },
      ],
      note: "It runs while you are signed in to Windows.\nWindows has no sandbox Hypha can use. Tasks run as you, with access to what you can reach. This host takes only your own work.",
    };
  }
  return null;
}

/** Does Linux keep this person's programs running while they are not signed in? */
export const lingers = (user: string) => existsSync(join("/var/lib/systemd/linger", user));

/** This port, or the first free one after it. */
export async function openPort(from: number): Promise<number> {
  for (let port = from; port < from + 20; port++) {
    try {
      await Bun.listen({ hostname: "127.0.0.1", port, socket: { data() {} } }).stop(true);
      return port;
    } catch {}
  }
  return from;
}
