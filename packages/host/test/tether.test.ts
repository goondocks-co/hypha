// What holds an unconfined lead to its host (src/tether.ts): tried with real processes, on each system the
// checks run on, since what it relies on is the system's own doing (a pipe's end when its holder dies).
import { describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { endTethered, TETHER } from "../src/tether";

const windows = process.platform === "win32";
const bun = process.execPath;
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const until = async (what: () => boolean, ms = 15_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(50)) if (what()) return true;
  return what();
};
const fresh = () => realpathSync(mkdtempSync(join(tmpdir(), "hypha-tether-")));
const pidIn = (file: string) => Number(readFileSync(file, "utf8"));
/** Ends the processes these files name, and waits until they are gone. */
const endAll = async (files: string[]) => {
  const pids = files
    .filter((f) => existsSync(f))
    .map(pidIn)
    .filter((pid) => pid > 0 && alive(pid));
  for (const pid of pids)
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Gone since it was looked at.
    }
  await until(() => !pids.some(alive), 5_000);
};

/**
 * A stand-in for a lead: it says which process it is, starts one of its own that says the same, and another in
 * a group of its own (as some harnesses start the commands they run), and stays. Not that last one on
 * Windows, which has no such groups: a tree there is ended from its first process, as before.
 */
function lead(dir: string) {
  const file = join(dir, "lead.js");
  writeFileSync(
    file,
    `const { writeFileSync } = require("node:fs"), { join } = require("node:path");
writeFileSync(join(${JSON.stringify(dir)}, "cwd"), process.cwd());
if (process.argv[2]) writeFileSync(join(${JSON.stringify(dir)}, process.argv[2] + ".pid"), String(process.pid));
else {
  Bun.spawn([process.execPath, __filename, "helper"], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
  if (process.platform !== "win32") require("node:child_process").spawn(process.execPath, [__filename, "apart"], { detached: true, stdio: "ignore" }).unref();
  process.on("SIGINT", () => { writeFileSync(join(${JSON.stringify(dir)}, "interrupted"), "yes"); process.exit(0); });
  writeFileSync(join(${JSON.stringify(dir)}, "lead.pid"), String(process.pid));
  console.log("lead is here");
}
setInterval(() => {}, 1000);`,
  );
  return file;
}

describe("an unconfined lead is held to its host", () => {
  it("ends, with what it started, when the host that started it is killed outright", async () => {
    const dir = fresh(),
      work = fresh(),
      script = lead(dir);
    // A stand-in for the host: it starts the lead through the tether as the runner does, and is then killed.
    const host = join(dir, "host.js");
    writeFileSync(
      host,
      `Bun.spawn(${JSON.stringify([...TETHER, work, "--", bun, script])}, { cwd: ${JSON.stringify(dir)}, stdin: "pipe", stdout: "ignore", stderr: "ignore" });
setInterval(() => {}, 1000);`,
    );
    const h = Bun.spawn([bun, host], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
    try {
      const files = ["lead.pid", "helper.pid", ...(windows ? [] : ["apart.pid"])];
      expect(await until(() => files.every((f) => existsSync(join(dir, f))))).toBe(true);
      const pids = files.map((f) => pidIn(join(dir, f)));
      expect(pids.map(alive)).toEqual(pids.map(() => true));
      // It runs in the folder it was given, not the one the tether was started in.
      expect(realpathSync(readFileSync(join(dir, "cwd"), "utf8"))).toBe(work);
      h.kill("SIGKILL"); // nothing of the host's own runs after this
      await h.exited;
      // What the lead started in a group of its own goes too: the end of the lead's group does not reach it.
      expect(await until(() => !pids.some(alive))).toBe(true);
    } finally {
      h.kill("SIGKILL");
      for (const f of ["lead.pid", "helper.pid", "apart.pid"])
        if (existsSync(join(dir, f)) && alive(pidIn(join(dir, f)))) process.kill(pidIn(join(dir, f)), "SIGKILL");
    }
  }, 60_000);

  it("ends, with what it started, when its host ends it, and passes the lead's output and exit code on", async () => {
    const dir = fresh(),
      script = lead(dir);
    const t = Bun.spawn([...TETHER, dir, "--", bun, script], { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
    try {
      expect(await until(() => existsSync(join(dir, "lead.pid")) && existsSync(join(dir, "helper.pid")))).toBe(true);
      const [l, helper] = [pidIn(join(dir, "lead.pid")), pidIn(join(dir, "helper.pid"))];
      endTethered(t);
      await t.exited;
      expect(await until(() => !alive(l) && !alive(helper))).toBe(true);
      expect(await new Response(t.stdout).text()).toContain("lead is here");
    } finally {
      t.kill("SIGKILL");
    }
    const code = Bun.spawn([...TETHER, dir, "--", bun, "-e", "console.log('said'); process.exit(7)"], {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(await code.exited).toBe(7);
    expect(await new Response(code.stdout).text()).toBe("said\n");
    // A command that is not there is said, and is not a lead that ended well.
    const none = Bun.spawn([...TETHER, dir, "--", join(dir, "no-such-program")], {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(await none.exited).not.toBe(0);
  }, 60_000);

  it.skipIf(windows)(
    "leaves no lead running when it is interrupted as the lead starts",
    async () => {
      const dir = fresh();
      // Each lead interrupts what started it as the first thing it does, and stays unless that is passed on.
      const tries = Array.from({ length: 24 }, (_, i) => {
        const file = join(dir, `${i}.pid`);
        const command = ["/bin/sh", "-c", 'echo $$ > "$0"; kill -INT $PPID; exec sleep 40', file];
        return {
          file,
          t: Bun.spawn([...TETHER, dir, "--", ...command], { stdin: "pipe", stdout: "ignore", stderr: "ignore" }),
        };
      });
      try {
        // Well before a lead that nobody interrupted would end by itself.
        expect(await until(() => tries.every(({ t }) => t.exitCode !== null || t.signalCode !== null))).toBe(true);
        const left = () => tries.filter(({ file }) => alive(pidIn(file))).length;
        await until(() => !left(), 5_000);
        expect(left()).toBe(0);
      } finally {
        for (const { t } of tries) endTethered(t);
        await Promise.all(tries.map(({ t }) => t.exited));
        await endAll(tries.map(({ file }) => file));
      }
    },
    60_000,
  );

  it.skipIf(windows)(
    "passes an interruption on to the lead alone, which ends its own turn",
    async () => {
      const dir = fresh(),
        script = lead(dir);
      const t = Bun.spawn([...TETHER, dir, "--", bun, script], { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
      try {
        const files = ["lead.pid", "helper.pid", "apart.pid"];
        // A file is there before what is written to it.
        const said = (f: string) => existsSync(join(dir, f)) && pidIn(join(dir, f)) > 0;
        expect(await until(() => files.every(said))).toBe(true);
        t.kill("SIGINT");
        expect(await t.exited).toBe(0); // the lead's own answer to it
        expect(existsSync(join(dir, "interrupted"))).toBe(true);
      } finally {
        // Not killed outright, which would leave the lead running if it was not interrupted.
        endTethered(t);
        await t.exited;
        // As before there was a tether: what the lead started is the lead's to end on an interruption. This
        // stand-in does not, so the test ends both here.
        await endAll(["lead.pid", "helper.pid", "apart.pid"].map((f) => join(dir, f)));
      }
    },
    60_000,
  );
});
