import { afterEach, expect, it } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  apart,
  background,
  begin,
  due,
  end,
  files,
  holder,
  last,
  locked,
  mover,
  standing,
  take,
  wish,
} from "../src/auto";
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

it("looks when it has not within a day, and not because a clock was set back an hour", () => {
  const now = Date.UTC(2026, 0, 10);
  expect(due(null, now)).toBe(true);
  expect(due(now - 23 * HOUR, now)).toBe(false);
  expect(due(now - 25 * HOUR, now)).toBe(true);
  expect(due(now + HOUR, now)).toBe(false); // a clock set back a little: not yet
  expect(due(now + 25 * HOUR, now)).toBe(true); // a stamp from far in the future would otherwise hold it off for good
});

it("reads what the person set without ever failing: on and stable unless the file plainly says otherwise", () => {
  expect(wish(machine().dir)).toEqual({ on: true, channel: "stable" });
  expect(wish(machine("{ not json").dir)).toEqual({ on: true, channel: "stable" });
  expect(wish(machine({ channel: "nightly", autoUpdate: "no" }).dir)).toEqual({ on: true, channel: "stable" });
  expect(wish(machine({ channel: "beta", autoUpdate: false }).dir)).toEqual({ on: false, channel: "beta" });
});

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

it("never fails the command it is part of, whatever is wrong with its folder or its start", () => {
  const m = machine({});
  // The state folder is a file: nothing can be written in it.
  expect(begin({ built: true, self: m.self, dir: m.self, homeDir: m.dir, env: {}, start: () => {} })).toBe(false);
  expect(
    begin({
      built: true,
      self: m.self,
      dir: m.dir,
      homeDir: m.dir,
      env: {},
      start: () => {
        throw new Error("could not be started");
      },
    }),
  ).toBe(false);
  // It was tried: not again by every command that follows today.
  expect(begin({ built: true, self: m.self, dir: m.dir, homeDir: m.dir, env: {}, start: () => {} })).toBe(false);
});

it("starts what it starts as a process of its own, and does not wait for it", async () => {
  const m = machine(),
    done = join(m.dir, "done");
  const before = Date.now();
  apart(
    [
      process.execPath,
      "-e",
      `setTimeout(() => require("node:fs").writeFileSync(${JSON.stringify(done)}, process.cwd()), 3000)`,
    ],
    m.dir,
  );
  expect(Date.now() - before).toBeLessThan(2000);
  expect(existsSync(done)).toBe(false);
  for (let n = 0; n < 200 && !existsSync(done); n++) await Bun.sleep(100);
  expect(existsSync(done)).toBe(true);
  await Bun.sleep(300); // it ends, and lets go of the folder it was started in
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

it("moves to a newer release under the lock, and writes down what it did", async () => {
  const m = machine({}),
    hub = github(["v0.1.0", "v0.2.0"]);
  let lockedDuring = false;
  const r = await locked({
    channel: "stable",
    current: "0.1.0",
    self: m.self,
    built: true,
    dir: m.dir,
    run: (w) => {
      lockedDuring = holder(m.at.lock) === process.pid && w.owned!();
      return real(hub)(w);
    },
  });
  expect(r).toMatchObject({ ok: true, updated: true, latest: "0.2.0" });
  expect(lockedDuring).toBe(true);
  expect(readFileSync(m.self, "utf8")).toBe("new host");
  expect(last(m.dir)).toMatchObject({ ok: true, updated: true, latest: "0.2.0", channel: "stable", was: "0.1.0" });
  expect(last(m.dir)!.note).toContain("is now 0.2.0 (it was 0.1.0)");
  // The lock is given back, and nothing is left beside the program or the record.
  expect(readdirSync(m.dir).sort()).toEqual(["host.json", "hypha-host", "update.json", "update.stamp"]);
  if (process.platform !== "win32") expect(statSync(m.at.last).mode & 0o777).toBe(0o600);
  // One that was made is the day's look: the next is not started an hour on.
  const again = (after: number) =>
    begin({ built: true, self: m.self, dir: m.dir, homeDir: m.dir, env: {}, now: Date.now() + after, start: () => {} });
  expect(again(61 * 60_000)).toBe(false);
  expect(again(23 * 3_600_000)).toBe(false);
});

it("does nothing while another update holds the lock", async () => {
  const m = machine({}),
    held = take(m.at.lock)!;
  let ran = false;
  const r = await locked({
    channel: "stable",
    current: "0.1.0",
    self: m.self,
    built: true,
    dir: m.dir,
    run: async () => {
      ran = true;
      return { ok: true, updated: true, note: "" };
    },
  });
  expect(r).toBeNull();
  expect(ran).toBe(false);
  expect(last(m.dir)).toBeNull();
  expect(held.owned()).toBe(true);
  held.release();
});

it("clears a download that an ended run left beside the program, and nothing else there", async () => {
  const m = machine({}),
    ended = await gone();
  // One whose updater is still at work (a second host's, with a lock of its own) is left to it.
  const theirs = Bun.spawn([process.execPath, "-e", "setTimeout(() => {}, 60000)"], { stdout: "ignore" });
  for (const f of [
    `.hypha-host.${ended}.new`,
    `.hypha-host.${theirs.pid}.new`,
    ".hypha-host.new",
    ".hypha-host.x.new",
    "hypha-host.4242.new",
    "notes",
  ])
    writeFileSync(join(m.dir, f), "x");
  await locked({
    channel: "stable",
    current: "0.2.0",
    self: m.self,
    built: true,
    dir: m.dir,
    run: real(github(["v0.2.0"])),
  });
  theirs.kill();
  expect(readdirSync(m.dir).sort()).toEqual(
    [
      `.hypha-host.${theirs.pid}.new`,
      ".hypha-host.new",
      ".hypha-host.x.new",
      "host.json",
      "hypha-host",
      "hypha-host.4242.new",
      "notes",
      "update.json",
      "update.stamp",
    ].sort(),
  );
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
    [github(tags, { SHA256SUMS: `${sha("new host")}  ${name}\n` }), "HTTP 404"],
    [
      github(tags, { [name]: "tampered", SHA256SUMS: `${sha("new host")}  ${name}\n` }),
      "is not the file release 0.2.0 lists",
    ],
    [{ asked: [], fetchFn: async () => new Response("no", { status: 503 }) }, "GitHub answered 503"],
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
    // It is not tried again by every command, and it is not the day's look either: the next is started an
    // hour on, when the network that was not there yet may be.
    const again = (after: number) =>
      begin({
        built: true,
        self: failed.m.self,
        dir: failed.m.dir,
        homeDir: failed.m.dir,
        env: {},
        now: Date.now() + after,
        start: () => {},
      });
    expect(again(0)).toBe(false);
    expect(again(50 * 60_000)).toBe(false);
    expect(again(61 * 60_000)).toBe(true);
  }
});

it("does nothing at all as the updater of a checkout", async () => {
  const m = machine({}),
    hub = github(["v9.0.0"]);
  expect(
    await background({
      current: "0.1.0+checkout",
      self: m.self,
      built: false,
      dir: m.dir,
      homeDir: m.dir,
      run: real(hub),
    }),
  ).toBeNull();
  expect(hub.asked).toEqual([]);
  expect(readdirSync(m.dir).sort()).toEqual(["host.json", "hypha-host"]);
});

it("says how updating stands from its own files alone, and a failure in the words it failed with", async () => {
  const say = (m: ReturnType<typeof machine>, built = true, now = Date.now()) =>
    standing({ built, dir: m.dir, homeDir: m.dir, now });
  const fresh = machine({});
  expect(say(fresh, false)).toMatchObject({
    on: false,
    failed: null,
    line: "Updates: not automatic here: this program runs from a checkout, which is updated with git.",
  });
  expect(say(fresh).line).toBe(
    "Updates: automatic, on the stable channel, looked for at most once a day. Not looked for yet.",
  );
  const off = machine({ autoUpdate: false });
  expect(say(off)).toMatchObject({ on: false, failed: null });
  expect(say(off).line).toStartWith('Updates: turned off ("autoUpdate" is false in ');
  expect(say(off).line).toEndWith("To look for one: hypha-host update --check");

  const m = machine({ channel: "beta" });
  await background({
    current: "0.1.0",
    self: m.self,
    built: true,
    dir: m.dir,
    homeDir: m.dir,
    run: real(github(["v0.2.0"])),
  });
  expect(say(m)).toMatchObject({ on: true, channel: "beta", failed: null });
  expect(say(m).line).toBe(
    `Updates: automatic, on the beta channel, looked for at most once a day. Last looked a moment ago: ${m.self} is now 0.2.0 (it was 0.1.0).`,
  );
  expect(say(m, true, Date.now() + 5 * HOUR).line).toContain("Last looked 5 hours ago: ");
  // One at work now is said, whatever the last one did.
  const held = take(m.at.lock)!;
  expect(say(m).line).toEndWith("One is being looked for now.");
  held.release();

  const bad = machine({});
  await background({
    current: "0.1.0",
    self: bad.self,
    built: true,
    dir: bad.dir,
    homeDir: bad.dir,
    run: real(github(["v0.2.0"], {})),
  });
  const failed = say(bad);
  expect(failed.on).toBe(true);
  expect(failed.failed).toContain("HTTP 404. Nothing was changed.");
  expect(failed.line).toContain(
    "The last, a moment ago, could not be made, and is tried again an hour after: https://files.test/v0.2.0/SHA256SUMS: HTTP 404",
  );
  // A record that cannot be read is no record.
  writeFileSync(bad.at.last, "{ half");
  expect(say(bad).line).toEndWith("Not looked for yet.");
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
  expect(logs).toEqual([
    "a newer hypha-host is in place; this host moves to it once no task is running or waiting here",
  ]);
  expect(kept.waiting()).toContain("moves to it by itself once no task is running or waiting here");

  // The task ends: it goes, once.
  idle = true;
  for (let n = 0; n < 5; n++) kept.look();
  expect(gone).toBe(1);
  expect(logs.at(-1)).toContain("stopping, to be started again from it");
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
  expect(logs.at(-1)).toBe(
    "a newer hypha-host is in place; this host moves to it once the update at work here is done",
  );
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
  expect(logs.at(-1)).toBe("a newer hypha-host is in place; this host moves to it just before it is next started");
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
  expect(logs.filter((l) => l.includes("Stop this host and start it again"))).toHaveLength(1);
  expect(byHand.waiting()).toContain("started by hand");
});
