import { afterEach, expect, it } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { background, begin, end, files, holder, last, mover, take } from "../src/auto";
import { asset, update, type Outcome, type Want } from "../src/update";

const HOUR = 3_600_000;
const made: string[] = [];
/** A folder that is both of Hypha's on a made-up machine, with a program beside it. */
function machine(settings?: object | string) {
  const dir = mkdtempSync(join(tmpdir(), "hypha-auto-")),
    self = join(dir, "hypha-host");
  made.push(dir);
  writeFileSync(self, "old host");
  if (settings !== undefined)
    writeFileSync(join(dir, "host.json"), typeof settings === "string" ? settings : JSON.stringify(settings));
  return { dir, self, at: files(dir) };
}
afterEach(() => {
  for (const dir of made.splice(0))
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Windows keeps a folder while a process that was started in it is still going
    }
});
/** The number of a process that has gone. */
async function gone(): Promise<number> {
  const p = Bun.spawn([process.execPath, "-e", ""], { stdout: "ignore", stderr: "ignore" });
  await p.exited;
  return p.pid;
}

const sha = (text: string) => new Bun.CryptoHasher("sha256").update(text).digest("hex");
/** GitHub with these releases, each holding this one file; `files` may leave it out or list another checksum. */
function github(tags: string[], files?: Record<string, string>) {
  const name = asset("linux")!,
    asked: string[] = [];
  const has = files ?? { [name]: "new host", SHA256SUMS: `${sha("new host")}  ${name}\n` };
  return {
    asked,
    fetchFn: async (url: string) => {
      asked.push(url);
      if (url.startsWith("https://api.github.com/"))
        return Response.json(tags.map((tag_name) => ({ tag_name, prerelease: tag_name.includes("-") })));
      const file = url.split("/").pop()!;
      return file in has ? new Response(has[file]) : new Response("not found", { status: 404 });
    },
  };
}
/** The real update, asking a made-up GitHub; the file it downloads says it is whatever release it came from. */
const real =
  (hub: ReturnType<typeof github>) =>
  (w: Want): Promise<Outcome> => {
    let from = "";
    return update({
      ...w,
      fetchFn: hub.fetchFn,
      // Put in place the way it is where a program that is not running may be replaced: Windows' own way,
      // with the old file moved aside, is update.test.ts's.
      platform: "linux",
      base: (v) => `https://files.test/v${(from = v)}`,
      runs: () => from,
    });
  };

it("starts an updater at most once a day, apart from the command, and says nothing of it", () => {
  const m = machine({}),
    started: { command: string[]; cwd: string }[] = [],
    start = (command: string[], cwd: string) => void started.push({ command, cwd }),
    now = Date.UTC(2026, 0, 10),
    go = (at: number) => begin({ built: true, self: m.self, dir: m.dir, homeDir: m.dir, env: {}, now: at, start });

  expect(go(now)).toBe(true);
  expect(started).toEqual([{ command: [m.self, "update", "--background"], cwd: m.dir }]);
  expect(existsSync(m.at.stamp)).toBe(true);
  // Every command for the rest of the day: one look at the stamp, and nothing started.
  utimesSync(m.at.stamp, now / 1000, now / 1000);
  for (const later of [now + 1000, now + 12 * HOUR, now + 23 * HOUR]) expect(go(later)).toBe(false);
  expect(started).toHaveLength(1);
  expect(go(now + 25 * HOUR)).toBe(true);
  expect(started).toHaveLength(2);
});

it("starts none from a checkout, inside a task, or once the person has turned it off", () => {
  const start = () => {
    throw new Error("nothing is to be started");
  };
  const on = machine({});
  expect(begin({ built: false, self: on.self, dir: on.dir, homeDir: on.dir, env: {}, start })).toBe(false);
  expect(
    begin({ built: true, self: on.self, dir: on.dir, homeDir: on.dir, env: { HYPHA_TASK_ID: "T-1" }, start }),
  ).toBe(false);
  const off = machine({ autoUpdate: false });
  expect(begin({ built: true, self: off.self, dir: off.dir, homeDir: off.dir, env: {}, start })).toBe(false);
  // Nothing was written for any of them: no stamp, no lock, no record.
  for (const m of [on, off]) expect(readdirSync(m.dir).sort()).toEqual(["host.json", "hypha-host"]);
});

it("lets one update run at a time, and takes over a lock nobody holds any more", () => {
  const m = machine(),
    first = take(m.at.lock);
  expect(first).not.toBeNull();
  expect(holder(m.at.lock)).toBe(process.pid);
  expect(take(m.at.lock)).toBeNull();
  expect(first!.owned()).toBe(true);
  first!.release();
  expect(existsSync(m.at.lock)).toBe(false);

  // Left by a run that was ended: its process is gone.
  writeFileSync(m.at.lock, "4242 left-behind\n");
  expect(holder(m.at.lock, Date.now(), () => false)).toBeNull();
  const second = take(m.at.lock, Date.now(), () => false);
  expect(second).not.toBeNull();
  // Held for longer than any update takes: its number may be another program's by now.
  const third = take(m.at.lock, Date.now() + 2 * HOUR);
  expect(third).not.toBeNull();
  // The one that was taken over learns so before it puts a file in place, and removes nothing of the other's.
  expect(second!.owned()).toBe(false);
  second!.release();
  expect(third!.owned()).toBe(true);
  third!.release();
  expect(readdirSync(m.dir)).toEqual(["hypha-host"]);
});

it("as the updater a command started: follows the settings, never goes back, and leaves the program as it was when it fails", async () => {
  const name = asset("linux")!;
  const go = async (settings: object, current: string, hub: ReturnType<typeof github>) => {
    const m = machine(settings);
    const r = await background({ current, self: m.self, built: true, dir: m.dir, homeDir: m.dir, run: real(hub) });
    return { r, m, file: readFileSync(m.self, "utf8"), kept: last(m.dir) };
  };
  const tags = ["v0.1.0", "v0.2.0", "v0.3.0-beta.1", "v0.4.0-alpha.1"];

  // The channel is the person's: stable takes the release, beta the beta, and neither the alpha.
  const stable = await go({}, "0.1.0", github(tags));
  expect(stable.kept).toMatchObject({ ok: true, updated: true, latest: "0.2.0", channel: "stable" });
  const beta = await go({ channel: "beta" }, "0.1.0", github(tags));
  expect(beta.kept).toMatchObject({ ok: true, updated: true, latest: "0.3.0-beta.1", channel: "beta" });

  // Never back to an older one: on a beta, with the channel set back to stable, it stays.
  const ahead = await go({}, "0.3.0-beta.1", github(tags));
  expect(ahead.kept).toMatchObject({ ok: true, updated: false, latest: "0.2.0" });
  expect(ahead.file).toBe("old host");
  // Already the newest: nothing is downloaded at all.
  const same = github(tags),
    current = await go({}, "0.2.0", same);
  expect(current.kept).toMatchObject({ ok: true, updated: false });
  expect(same.asked).toHaveLength(1);

  // Turned off since it was started: nothing is asked, and nothing written.
  const quiet = github(tags),
    off = await go({ autoUpdate: false }, "0.1.0", quiet);
  expect(off.r).toBeNull();
  expect(quiet.asked).toEqual([]);
  expect(readdirSync(off.m.dir).sort()).toEqual(["host.json", "hypha-host"]);

  // A download that fails, a file that is not the release's, GitHub not answering: the old program stays,
  // whole, and what went wrong is kept for the person.
  const cases: [ReturnType<typeof github>, string][] = [
    [
      github(tags, { [name]: "tampered", SHA256SUMS: `${sha("new host")}  ${name}\n` }),
      "is not the file release 0.2.0 lists",
    ],
    [
      {
        asked: [],
        fetchFn: async () => {
          throw new Error("the network is down");
        },
      },
      "the network is down",
    ],
  ];
  for (const [hub, said] of cases) {
    const failed = await go({}, "0.1.0", hub);
    expect(failed.kept).toMatchObject({ ok: false, updated: false });
    expect(failed.kept!.note).toContain(said);
    expect(failed.kept!.note).toContain("Nothing was changed.");
    expect(failed.file).toBe("old host");
    expect(readdirSync(failed.m.dir).sort()).toEqual(["host.json", "hypha-host", "update.json", "update.stamp"]);
  }
});

it("ends an updater that is at work when Hypha is taken off the machine, and only one that is this program", async () => {
  const m = machine({});
  const sleeper = () =>
    Bun.spawn([process.execPath, "-e", "setTimeout(() => {}, 60000)"], { stdout: "ignore", stderr: "ignore" });
  const mine = sleeper(),
    theirs = sleeper(),
    staged = join(m.dir, `.hypha-host.${mine.pid}.new`);
  try {
    // A number that is by now some other program's: it is left alone, and so is its lock.
    writeFileSync(m.at.lock, `${theirs.pid} x\n`);
    expect(end({ dir: m.dir, self: m.self, is: () => false })).toBe(false);
    expect(holder(m.at.lock)).toBe(theirs.pid);
    expect(theirs.exitCode).toBeNull();

    writeFileSync(m.at.lock, `${mine.pid} x\n`);
    writeFileSync(staged, "half a download");
    expect(end({ dir: m.dir, self: m.self, is: (pid) => pid === mine.pid })).toBe(true);
    await mine.exited;
    expect(existsSync(m.at.lock)).toBe(false);
    expect(existsSync(staged)).toBe(false);
    expect(readFileSync(m.self, "utf8")).toBe("old host");
    expect(theirs.exitCode).toBeNull();
    // None at work: nothing to end, and a lock nobody holds goes.
    writeFileSync(m.at.lock, `${await gone()} x\n`);
    expect(end({ dir: m.dir, is: () => true })).toBe(false);
    expect(existsSync(m.at.lock)).toBe(false);
  } finally {
    mine.kill();
    theirs.kill();
  }
});

it("has a running host move to a new program only when nothing is in hand, once, and only if it will be started again", () => {
  const logs: string[] = [];
  let same = true,
    idle = false,
    gone = 0;
  const kept = mover({ same: () => same, idle: () => idle, kept: true, go: () => gone++, log: (t) => logs.push(t) });

  // The program it was started from is still the one there: nothing to do, busy or not.
  kept.look();
  idle = true;
  kept.look();
  expect([gone, logs, kept.waiting()]).toEqual([0, [], null]);

  // A new one is in place while a task runs: it stays, and says so once however often it looks.
  same = false;
  idle = false;
  for (let n = 0; n < 5; n++) kept.look();
  expect(gone).toBe(0);
  expect(logs).toHaveLength(1);

  // The task ends: it goes, once.
  idle = true;
  for (let n = 0; n < 5; n++) kept.look();
  expect(gone).toBe(1);
  expect(kept.waiting()).toBeNull();

  // While the update that put it there is still at work (it has the plugin to see to), it stays: where the
  // system ends what a host started, going now would end it.
  let working = true,
    went = 0;
  const after = mover({
    same: () => false,
    idle: () => true,
    updating: () => working,
    kept: true,
    go: () => went++,
    log: (t) => logs.push(t),
  });
  for (let n = 0; n < 3; n++) after.look();
  expect(went).toBe(0);
  working = false;
  after.look();
  expect(went).toBe(1);

  // Where what starts it again does so only at set times (Windows), it stops just before one, and not sooner.
  let soon = false,
    left = 0;
  const timed = mover({
    same: () => false,
    idle: () => idle,
    kept: true,
    when: () => soon,
    go: () => left++,
    log: (t) => logs.push(t),
  });
  for (let n = 0; n < 4; n++) timed.look();
  expect(left).toBe(0);
  // A task that arrives in that wait is waited for too, however near the moment is.
  idle = false;
  soon = true;
  timed.look();
  expect(left).toBe(0);
  idle = true;
  timed.look();
  timed.look();
  expect(left).toBe(1);

  // A host started by hand would not come back: it stays up, and tells its owner.
  const byHand = mover({
    same: () => false,
    idle: () => true,
    kept: false,
    go: () => gone++,
    log: (t) => logs.push(t),
  });
  for (let n = 0; n < 3; n++) byHand.look();
  expect(gone).toBe(1);
  expect(byHand.waiting()).toContain("started by hand");
});
