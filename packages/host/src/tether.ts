// The owner's own lead, when it is outside the sandbox, held to the host that started it. A sandboxed lead is inside
// a sandbox that ends with everything in it. One that is not is a plain program on the owner's machine, and a
// plain program goes on when what started it is killed: a host that was killed outright left its leads
// working, on the owner's sign-in, with nobody to hear them.
//
// So such a lead is started through this: a small program between the host and the lead that holds one end of
// a pipe whose other end only the host holds. However the host goes (ended, killed, the machine's own
// clean-up), the system closes the host's end, this reads the end of the pipe, ends the lead with everything
// the lead started, and goes too. Nothing has to run in the host for that, which is the point: a killed
// program runs nothing. The same on macOS, Linux and Windows.
//   bun tether.ts <folder> -- <command...>          from a checkout
//   hypha-host tether <folder> -- <command...>     in a release binary, which has no file to hand to bun
// The lead's output goes straight to the host, as it did: this passes its own on. It ends with the lead's code.
import { spawn } from "node:child_process";
import { join } from "node:path";
import type { Subprocess } from "bun";
import { descendants, endTree } from "./tree";
import { BUILT } from "./version";

const windows = process.platform === "win32";

/** How the host starts a command through this, before the folder to run it in. */
export const TETHER = BUILT ? [process.execPath, "tether"] : [process.execPath, join(import.meta.dir, "tether.ts")];

export function tether([cwd, , ...command]: string[]): void {
  if (!cwd || !command.length) {
    console.error("hypha: tether <folder> -- <command...>");
    process.exit(125);
  }
  // Signals are listened for before the lead is started: one that came between the two would end this alone and
  // leave the lead running with nothing holding it. They are answered once this function has returned, when the
  // lead is there.
  //
  // The host asks a turn to end by interrupting it, which the harness itself answers: passed to the lead alone,
  // as the host sent it before there was anything between them.
  process.on("SIGINT", () => void (ended || child.kill("SIGINT")));
  // And it ends a lead outright by ending this: the lead and all it started go first.
  for (const signal of ["SIGTERM", "SIGHUP"] as const)
    process.on(signal, () => {
      all("SIGKILL");
      process.exit(137);
    });
  // On macOS and Linux the lead leads a group of its own, so that it and what it started can be ended as one.
  // Windows ends a tree by its first process (`taskkill /T`), and there a group of its own would be a window.
  const child = spawn(command[0]!, command.slice(1), {
    cwd,
    stdio: ["ignore", "inherit", "inherit"],
    detached: !windows,
    windowsHide: true,
  });
  let ended = false;
  const all = (signal: NodeJS.Signals) => {
    if (ended || child.pid === undefined) return;
    if (windows) {
      const done = Bun.spawnSync(["taskkill", "/PID", String(child.pid), "/T", "/F"], {
        stdout: "ignore",
        stderr: "ignore",
      });
      if (done.exitCode !== 0) child.kill();
      return;
    }
    // What the lead started in groups of its own is found first: once the lead is gone it is nobody's.
    const apart = descendants(child.pid);
    try {
      process.kill(-child.pid, signal);
    } catch {
      child.kill(signal);
    }
    for (const pid of apart)
      try {
        process.kill(pid, signal);
      } catch {
        // Gone with the group.
      }
  };
  child.on("error", (e) => {
    console.error(`hypha: ${command[0]}: ${e.message}`);
    process.exit(127);
  });
  child.on("exit", (code, signal) => {
    ended = true;
    process.exit(code ?? (signal === "SIGINT" ? 130 : 137));
  });
  // The pipe from the host. Nothing is ever written to it: its end is the host's end.
  void (async () => {
    try {
      for await (const _ of Bun.stdin.stream()) {
        // Nothing is said this way.
      }
    } catch {
      // A pipe that broke is a pipe that ended.
    }
    all("SIGKILL");
    process.exit(137);
  })();
}

/**
 * End a lead that was started through the tether, with everything it started. On Windows the tree is ended
 * from its first process, as any other is. Elsewhere the tether is told, by the end of its pipe and by a
 * signal it answers, and ends the lead's whole group before it goes: killing the tether outright would leave
 * the lead running with nothing holding it.
 */
export function endTethered(proc: Subprocess): void {
  if (windows) return endTree(proc, "SIGKILL");
  try {
    const stdin = proc.stdin;
    if (stdin && typeof stdin !== "number") void stdin.end();
  } catch {
    // Already closed.
  }
  proc.kill("SIGTERM");
}

if (import.meta.main) tether(process.argv.slice(2));
