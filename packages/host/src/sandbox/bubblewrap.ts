// Linux: bubblewrap. The task starts in an empty root and is handed the system's folders read-only and what
// it was given. It has its own process numbering and no network of its own. Ending the one outer process
// ends everything inside, however it detached: that is the unit a stop kills.
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
} from "node:fs";
import type { EventEmitter } from "node:events";
import { connect, createServer, type Socket } from "node:net";
import { join } from "node:path";
import type { Running, Sandbox, Spec } from "./index";
import { environment, paths, real, sleep, type Paths } from "./shared";
import { BUILT } from "../version";

// What starts the relay inside the sandbox. From a checkout it is bun and the relay's file; a release binary
// has no such file, and runs itself with its own `relay` command.
const RELAY = BUILT ? [] : [join(import.meta.dir, "relay.ts")];

// The system's own folders, each for a reason. Nothing else of the machine exists inside: no /home, /root,
// /var, /run, /mnt, /media, /srv or /sys, so a path there is simply not found.
const SYSTEM = [
  "/usr", // programs and libraries
  "/bin",
  "/sbin",
  "/lib",
  "/lib64",
  "/lib32",
  "/libx32", // links into /usr on most systems; real folders on some
  "/etc", // certificates, users and groups, the linker's cache, git's and the shell's system settings
  "/opt", // programs installed outside the package manager
];

/** bubblewrap's arguments for one task's limits. Later mounts lie over earlier ones, so a folder comes before what is inside it. */
function args(p: Paths, socketDir: string, bun: string): string[] {
  const a = [
    "--unshare-pid", // its own process numbering: the unit a stop ends
    "--unshare-net", // no network but its own loopback; the way out is the socket below
    "--unshare-ipc", // no shared memory with the rest of the machine
    "--die-with-parent", // the host gone means the task gone
    "--new-session", // it cannot type into the terminal the host was started from
    "--proc",
    "/proc",
    "--dev",
    "/dev", // its own processes only, and the basic devices with terminals of its own
    "--tmpfs",
    "/tmp", // an empty /tmp: other tasks' temp folders are not there
  ];
  for (const s of SYSTEM) {
    if (!existsSync(s)) continue;
    if (lstatSync(s).isSymbolicLink()) a.push("--symlink", readlinkSync(s), s);
    else a.push("--ro-bind", s, s);
  }
  const mounts = [
    ...[...p.read, bun, ...RELAY, socketDir].map((path) => ({ path, how: "--ro-bind-try" })), // -try: a named path that is not there is left out
    ...[...p.write, ...p.sockets].map((path) => ({ path, how: "--bind-try" })),
    { path: p.tmp, how: "--bind" },
    { path: p.work, how: "--bind" },
  ].sort((x, y) => x.path.length - y.path.length);
  for (const m of mounts) a.push(m.how, m.path, m.path);
  a.push("--chdir", p.work);
  return a;
}

const pidNs = (pid: number | "self"): string | null => {
  try {
    return readlinkSync(`/proc/${pid}/ns/pid`);
  } catch {
    return null;
  }
};
const pids = () =>
  readdirSync("/proc")
    .filter((n) => /^\d+$/.test(n))
    .map(Number);
const parentOf = (pid: number): number | null => {
  // "pid (name) state ppid …": the name may hold spaces and brackets, so read from the last bracket.
  try {
    const s = readFileSync(`/proc/${pid}/stat`, "utf8");
    return Number(s.slice(s.lastIndexOf(")") + 2).split(" ")[1]);
  } catch {
    return null;
  }
};

/** The process numbering made for the task: that of the first process below bubblewrap that is not in ours. */
async function numbering(outer: number, alive: () => boolean): Promise<string | null> {
  const ours = pidNs("self");
  for (let i = 0; i < 250 && alive(); i++) {
    const all = pids(),
      below = new Set([outer]);
    for (let grew = true; grew;) {
      grew = false;
      for (const pid of all)
        if (!below.has(pid) && below.has(parentOf(pid) ?? -1)) {
          below.add(pid);
          grew = true;
        }
    }
    for (const pid of below) {
      const ns = pidNs(pid);
      if (ns && ns !== ours) return ns;
    }
    await sleep(20);
  }
  return null;
}

/**
 * Ubuntu, since 24.04, lets a program make a user namespace with rights inside it only when AppArmor has a
 * profile that says it may, and bubblewrap as packaged there may have none: it is installed and cannot make a
 * sandbox. The kernel says whether that limit is on in this file. What to do about it is Ubuntu's own, from
 * its 24.04 release notes ("Unprivileged user namespace restrictions").
 */
const APPARMOR_LIMIT = "/proc/sys/kernel/apparmor_restrict_unprivileged_userns";
export function namespaceRemedy(limit = APPARMOR_LIMIT): string {
  let on = false;
  try {
    on = readFileSync(limit, "utf8").trim() === "1";
  } catch {
    // No such setting: not a system that has this limit.
  }
  return on
    ? ' This system (Ubuntu 24.04 or later, or one set up like it) lets only programs AppArmor has a profile for make the namespaces a sandbox needs. To lift that limit, put the line `kernel.apparmor_restrict_unprivileged_userns=0` in a new file /etc/sysctl.d/60-apparmor-namespace.conf (as an administrator) and restart the machine. The setup guide (docs/setup.md, "On macOS and Linux") gives a narrower way.'
    : "";
}

async function run(cmd: string[]): Promise<{ code: number; err: string }> {
  try {
    const p = Bun.spawn(cmd, { stdin: "ignore", stdout: "ignore", stderr: "pipe" });
    const [err, code] = await Promise.all([new Response(p.stderr).text(), p.exited]);
    return { code, err };
  } catch (e) {
    return { code: 127, err: String(e) };
  }
}

export function bubblewrap(_state: string): Sandbox {
  return {
    name: "bubblewrap",
    async missing() {
      if (process.platform !== "linux") return "bubblewrap is the Linux sandbox; this is not Linux.";
      const found = Bun.which("bwrap");
      if (!found)
        return "bubblewrap is not installed, so tasks cannot be confined. Install it with your system's package manager (the package is `bubblewrap`).";
      const r = await run([found, "--unshare-pid", "--unshare-net", "--ro-bind", "/", "/", "/bin/true"]);
      return r.code === 0
        ? null
        : `bubblewrap is installed but may not make a sandbox on this machine: ${r.err.trim().slice(0, 300)}.${namespaceRemedy()}`;
    },

    // Nothing to do: a task here dies with the host process that started it.
    async reap() {
      return 0;
    },

    async start(spec: Spec): Promise<Running> {
      const bwrap = Bun.which("bwrap");
      if (!bwrap) throw new Error("bubblewrap is not installed.");
      // Keeping part of a given folder from a task, and opening single files of a closed one, are built for
      // macOS only. Nothing gives a Linux task such a spec; one that did would be left wider or narrower
      // than it says, so it is refused.
      if (spec.hide?.length || spec.files?.length)
        throw new Error("This sandbox cannot keep part of a given folder from a task yet.");
      const p = paths(spec, "/tmp"),
        bun = real(process.execPath);

      // The outside end of the task's one way out: a socket in a folder of its own, carried to the proxy's port.
      const socketDir = mkdtempSync("/tmp/hypha-sock-");
      chmodSync(socketDir, 0o700);
      const open = new Set<Socket>();
      const server = createServer((inside) => {
        const out = connect(spec.proxyPort, "127.0.0.1");
        for (const s of [inside, out]) {
          open.add(s);
          s.on("close", () => open.delete(s));
        }
        inside.pipe(out).pipe(inside);
        inside.on("error", () => out.destroy());
        out.on("error", () => inside.destroy());
      });
      await new Promise<void>((done, fail) => {
        (server as unknown as EventEmitter).once("error", fail);
        server.listen(join(socketDir, "proxy"), done);
      });

      const proc = Bun.spawn(
        [
          bwrap,
          ...args(p, socketDir, bun),
          "--",
          bun,
          ...(BUILT ? ["relay"] : RELAY),
          String(spec.proxyPort),
          join(socketDir, "proxy"),
          "--",
          ...spec.command,
        ],
        { cwd: p.work, env: environment(spec, p.tmp), stdin: "ignore", stdout: "pipe", stderr: "pipe" },
      );
      let gone = false;
      void proc.exited.then(() => {
        gone = true;
      });
      const ns = await numbering(proc.pid, () => !gone);

      const members = async () => (ns ? pids().filter((pid) => pidNs(pid) === ns) : []);
      let ending: Promise<number> | undefined;
      return {
        process: proc,
        tmp: p.tmp,
        members,
        end: () =>
          (ending ??= (async () => {
            const killed = new Set(await members());
            proc.kill("SIGKILL"); // the kernel then kills everything in the task's numbering
            for (;;) {
              const left = await members();
              if (!left.length && gone) break;
              for (const pid of left) {
                killed.add(pid);
                try {
                  process.kill(pid, "SIGKILL");
                } catch {
                  /* already gone */
                }
              }
              await sleep(50);
            }
            for (const s of open) s.destroy();
            server.close();
            rmSync(socketDir, { recursive: true, force: true });
            rmSync(p.tmp, { recursive: true, force: true });
            return killed.size;
          })()),
      };
    },
  };
}
