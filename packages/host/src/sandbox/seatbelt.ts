// macOS: a Seatbelt profile, applied by sandbox-exec. Everything the command starts inherits it and cannot
// shed it. Apple marks sandbox-exec deprecated; it works on macOS 27 and nothing replaces it for this.
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { Running, Sandbox, Spec } from "./index";
import { above, environment, paths, real, sleep, type Paths } from "./shared";
// The helper's source travels inside the host, so a release binary, which has no source folder, can build it too.
import source from "./unit.c" with { type: "text" };

const EXEC = "/usr/bin/sandbox-exec";

// Where people's own things are. Nothing under these is read unless it was given. What stays readable is
// the system: /System, /usr, /bin, /sbin, /Library, /Applications, /opt, /private/etc, /dev.
const KEPT_FROM = [
  "/Users", // every home folder, and /Users/Shared
  "/Volumes", // other disks and network shares
  "/private/tmp",
  "/private/var/tmp", // other tasks' temp folders, and anyone else's temp files
  "/private/var/folders", // the owner's per-user temp and cache folders
  "/opt/homebrew/var",
  "/usr/local/var", // data of services installed with Homebrew: local databases and the like
];

const q = (path: string) => `"${path}"`; // `real` has refused any path with a quote or a backslash in it
const sub = (list: string[]) => list.map((path) => `(subpath ${q(path)})`).join(" ");

/** The limits of one task, as Seatbelt reads them. A later rule wins over an earlier one. */
function profile(p: Paths, port: number, mark: string, home?: string): string {
  const given = [p.work, p.tmp, ...p.read, ...p.write];
  // Folders a tool asks about by name without reading them. Claude Code's own `find` leaves other apps' data
  // out by asking whether what it meets is one of these two, and stops when the question itself is refused.
  // Only that they exist is told; nothing in them is listed or read.
  const named = home ? [join(home, "Library/Containers"), join(home, "Library/Group Containers")] : [];
  return [
    "(version 1)",
    // Starting a process on macOS touches hundreds of services and settings. Listing each is brittle across
    // releases, so everything is allowed and then what matters is taken away.
    "(allow default)",

    // ---- reads
    `(deny file-read* ${sub(KEPT_FROM)})`,
    // Finding a given folder means looking at each folder above it (not into it): `pwd`, and any tool that
    // resolves a path, stops without this.
    `(allow file-read-metadata ${[...new Set([...given.flatMap(above), ...named])].map((d) => `(literal ${q(d)})`).join(" ")})`,
    `(allow file-read* ${sub(given)})`,
    // What is kept from it inside what was given, and then, inside that, what is its own again: the folders
    // above its own are found by name (not listed), and its own are read.
    ...(p.hide.length
      ? [
          `(deny file-read* ${sub(p.hide)})`,
          `(allow file-read-metadata ${[...new Set([p.work, p.tmp, ...p.write].flatMap(above))].map((d) => `(literal ${q(d)})`).join(" ")})`,
          `(allow file-read* ${sub([p.work, p.tmp, ...p.write])})`,
        ]
      : []),

    // ---- writes: nothing, then what was given
    '(deny file-write* (subpath "/"))',
    `(allow file-write* ${sub([p.work, p.tmp, ...p.write])})`,
    // And single files in a folder that stays closed, each with the names beside it that begin as it does.
    ...(p.files.length ? [`(allow file-write* ${p.files.map((f) => `(prefix ${q(f)})`).join(" ")})`] : []),
    // Nearly every program opens /dev/null for writing. The rest is a terminal of its own, which a harness
    // opens to run a shell command.
    '(allow file-write* (literal "/dev/null") (literal "/dev/tty") (literal "/dev/ptmx") (regex #"^/dev/ttys[0-9]+$"))',
    // The task's mark: the kernel is asked "may this process write here?" to tell whose task a process is in.
    // Data only, so the task cannot remove or rename it and so hide.
    `(allow file-write-data (literal ${q(mark)}))`,

    // ---- network: the task's own proxy, and local sockets in its own and the named folders
    "(deny network-outbound)", // this also stops name lookups, which go to a system socket
    `(allow network-outbound (remote ip "localhost:${port}"))`,
    `(allow network-outbound ${sub([p.tmp, ...p.sockets])})`,

    // ---- the rest of the machine
    "(deny signal)", // not the host, the proxy, or another task
    "(allow signal (target same-sandbox))",
    "(deny lsopen)", // `open` starts an app, or a script in Terminal, outside these limits
    "(deny appleevent-send)", // scripting another app is acting as the owner
    "(deny job-creation)", // a launchd job would outlive the task, outside these limits
    '(deny mach-lookup (global-name "com.apple.pasteboard.1"))', // the owner's clipboard
    "",
  ].join("\n");
}

async function run(cmd: string[]): Promise<{ code: number; out: string; err: string }> {
  try {
    const p = Bun.spawn(cmd, { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    const [out, err, code] = await Promise.all([
      new Response(p.stdout).text(),
      new Response(p.stderr).text(),
      p.exited,
    ]);
    return { code, out, err };
  } catch (e) {
    return { code: 127, out: "", err: String(e) };
  }
}

/** Apple's developer folder, when its tools are installed. Without them `cc` in /usr/bin only offers to install them. */
let developer: Promise<string | null> | undefined;
const developerDir = () =>
  (developer ??= run(["/usr/bin/xcode-select", "-p"]).then((r) =>
    r.code === 0 && existsSync(r.out.trim()) ? r.out.trim() : null,
  ));

/** The helper that lists a task's processes, built from its source when the built file is missing or was built from another source. */
async function helper(state: string): Promise<string> {
  const built = join(state, "bin", "unit"),
    from = join(state, "bin", "unit.c");
  if (existsSync(built) && existsSync(from) && readFileSync(from, "utf8") === source) return built;
  if (!(await developerDir()))
    throw new Error(
      "Apple's command line tools are not installed, so the part of Hypha that ends a task cannot be built. Install them with `xcode-select --install`.",
    );
  mkdirSync(join(state, "bin"), { recursive: true, mode: 0o700 });
  // The source is kept beside what was built from it, and written only once the build has worked: a helper
  // with no source beside it, or another one, is built again.
  const next = `${built}.${process.pid}`;
  writeFileSync(`${next}.c`, source);
  const cc = await run(["/usr/bin/cc", "-O2", "-o", next, `${next}.c`]);
  if (cc.code !== 0) {
    rmSync(`${next}.c`, { force: true });
    throw new Error(`The part of Hypha that ends a task did not build: ${cc.err.trim().slice(0, 500)}`);
  }
  renameSync(next, built);
  renameSync(`${next}.c`, from);
  return built;
}

export function seatbelt(state: string): Sandbox {
  return {
    name: "seatbelt",
    async missing() {
      if (process.platform !== "darwin") return "Seatbelt is the macOS sandbox; this is not macOS.";
      if (!existsSync(EXEC)) return `${EXEC} is not on this Mac, so tasks cannot be confined.`;
      try {
        await helper(state);
        return null;
      } catch (e) {
        return (e as Error).message;
      }
    },

    // A host that is killed outright leaves its tasks running. Their marks are still here, so they can be found.
    async reap() {
      const home = real(state),
        canary = join(home, "canary"),
        marks = join(home, "marks");
      if (!existsSync(marks) || !existsSync(canary)) return 0;
      const unit = await helper(state);
      let killed = 0;
      for (const name of readdirSync(marks)) {
        const mark = join(marks, name);
        for (let i = 0; i < 100; i++) {
          const r = await run([unit, "kill", canary, mark]);
          killed += Number(r.out.trim()) || 0;
          if (r.code !== 1) break;
          await sleep(100);
        }
        if (/^hypha-[A-Za-z0-9]+$/.test(name)) rmSync(join("/private/tmp", name), { recursive: true, force: true });
        rmSync(mark, { force: true });
      }
      return killed;
    },

    async start(spec: Spec): Promise<Running> {
      const unit = await helper(state);
      const home = real(state),
        canary = join(home, "canary"),
        marks = join(home, "marks");
      mkdirSync(marks, { recursive: true, mode: 0o700 });
      if (!existsSync(canary)) writeFileSync(canary, "");
      const p = paths(spec, "/private/tmp");
      // The canary and the marks only tell tasks apart while no task can write the host's own folder.
      const open = [p.work, ...p.write].find((w) => home === w || home.startsWith(`${w}/`));
      if (open) {
        rmSync(p.tmp, { recursive: true, force: true });
        throw new Error(`A task may not be given ${open}: Hypha's own folder is inside it.`);
      }
      const mark = join(marks, basename(p.tmp));
      writeFileSync(mark, "");

      const env = environment(spec, p.tmp);
      // /usr/bin/git and its neighbours are stand-ins that look the real tool up and keep the answer in the
      // owner's temp folder, which a task may not write: each call would complain. The real tools are put
      // just ahead of them, so whatever the owner's PATH prefers is still preferred.
      const dev = await developerDir();
      if (dev && existsSync(join(dev, "usr/bin"))) {
        const path = (env.PATH ?? "/usr/bin:/bin:/usr/sbin:/sbin").split(":"),
          at = path.indexOf("/usr/bin");
        path.splice(at < 0 ? path.length : at, 0, join(dev, "usr/bin"));
        env.PATH = path.join(":");
      }

      const proc = Bun.spawn(
        [EXEC, "-p", profile(p, spec.proxyPort, mark, spec.env.HOME && real(spec.env.HOME)), ...spec.command],
        { cwd: p.work, env, stdin: "ignore", stdout: "pipe", stderr: "pipe" },
      );

      let ending: Promise<number> | undefined;
      return {
        process: proc,
        tmp: p.tmp,
        async members() {
          if (!existsSync(mark)) return [];
          return (await run([unit, "list", canary, mark])).out.split("\n").filter(Boolean).map(Number);
        },
        end: () =>
          (ending ??= (async () => {
            let killed = 0;
            for (;;) {
              proc.kill("SIGKILL"); // it may not be inside its limits yet, and so not yet a member
              if (!existsSync(mark)) break; // already ended, by a host starting again
              const r = await run([unit, "kill", canary, mark]);
              killed += Number(r.out.trim()) || 0;
              if (r.code === 0) break;
              if (r.code !== 1) throw new Error(`Could not end the task's processes: ${r.err.trim()}`);
              await sleep(100);
            }
            await proc.exited;
            rmSync(p.tmp, { recursive: true, force: true });
            rmSync(mark, { force: true });
            return killed;
          })()),
      };
    },
  };
}
