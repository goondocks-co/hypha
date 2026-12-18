// Whether a harness can start inside the machine's real sandbox, tried with stand-in harnesses: shell scripts
// under the home folder, laid out as a version manager lays out a real one.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { defaults, type Config } from "../src/config";
import type { Driver } from "../src/drivers";
import { fitness } from "../src/fit";
import { pick, type Sandbox } from "../src/sandbox";
import { namespaceRemedy } from "../src/sandbox/bubblewrap";

// Windows has no sandbox Hypha can use: there is nothing to try a harness in.
const none = process.platform === "win32";
const home = homedir();
let state: string, fixture: string, box: Sandbox;

const driver = (name: string) =>
  ({ name, bin: name, tmpEnv: [], folders: () => ({ read: [], write: [] }) }) as unknown as Driver;
/** Where a stand-in harness is expected to keep a task's sessions. */
const sessions = (name: string) => join(fixture, "sessions", name);
/** A stand-in whose tasks can be held to their own sessions: started with "begin", it begins one and waits. */
const narrowable = (name: string) =>
  ({
    ...driver(name),
    narrow: () => ({ read: [], write: [sessions(name)], files: [], sessions: sessions(name) }),
    probe: { command: [name, "begin"], env: { KEEP_IN: sessions(name) } },
  }) as unknown as Driver;
const script = (path: string, text: string) => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, `#!/bin/sh\n${text}\n`);
  chmodSync(path, 0o755);
};
const env = () => ({ PATH: `${join(fixture, "bin")}:/usr/bin:/bin`, HOME: home });
/** The owner chose to confine their own work: off unless chosen, and nothing is tried on a host that confines nothing. */
const confining = (): Config => ({ ...defaults(), confine: { ...defaults().confine, on: true } });
function setup(
  names: string[],
  cfg: Config = confining(),
  ms?: number,
  make = driver,
  others?: () => boolean,
  accounts?: (harness: string) => (string | null)[],
) {
  let changed = 0;
  const logs: string[] = [];
  const fit = fitness({
    sandbox: box,
    cfg,
    env: env(),
    installed: () => names.map(make),
    dir: join(state, "trial"),
    changed: () => changed++,
    log: (t) => logs.push(t),
    ...(ms && { ms }),
    ...(others && { others }),
    ...(accounts && { accounts }),
  });
  return { fit, cfg, logs, changed: () => changed };
}

beforeAll(async () => {
  if (none) return;
  state = mkdtempSync(join(tmpdir(), "hypha-fit-"));
  // Under the home folder, which is what a sandbox closes: a program there is found only where it was opened.
  fixture = mkdtempSync(join(home, ".hypha-fit-test-"));
  // Whole in the one folder that is on PATH.
  script(join(fixture, "bin/whole"), "echo whole 1.2.3");
  // As a version manager leaves one: the name on PATH only starts the real program, kept in a folder beside it.
  script(join(fixture, "bin/shimmed"), 'exec "$(dirname "$0")/../kept/real" "$@"');
  script(join(fixture, "kept/real"), "echo shimmed 1.2.3");
  script(join(fixture, "bin/silent"), "sleep 30");
  script(join(fixture, "bin/broken"), "echo starting; echo 'made-up reason it cannot run' >&2; exit 3");
  // Two that begin a session when asked to: one where it is expected, one under a name of its own.
  const begins = (to: string) =>
    `if [ "$1" = --version ]; then echo 1.2.3; exit 0; fi\nmkdir -p "${to}" 2>/dev/null && echo begun > "${to}/s-1.jsonl"\nsleep 30`;
  script(join(fixture, "bin/keeps"), begins("$KEEP_IN"));
  script(
    join(fixture, "bin/signedout"),
    'if [ "$1" = --version ]; then echo 1.2.3; exit 0; fi\necho "made-up: not signed in" >&2; exit 1',
  );
  script(join(fixture, "bin/renames"), begins("$KEEP_IN-as-a-newer-release-names-it"));
  // One with accounts: it keeps a session under the folder named in its variable, or where it does by default.
  script(join(fixture, "bin/accounted"), begins("${ACCOUNTED_HOME:-$KEEP_IN/..}/sessions"));
  box = pick(state);
  expect(await box.missing()).toBeNull();
}, 60_000);

afterAll(() => {
  if (none) return;
  rmSync(fixture, { recursive: true, force: true });
  rmSync(state, { recursive: true, force: true });
});

describe.skipIf(none)("whether a harness can start inside the sandbox", () => {
  it("holds nothing against a harness that answers there", async () => {
    const s = setup(["whole"]);
    await s.fit.check();
    expect(s.fit.why("whole")).toBeNull();
    expect(s.fit.unfit()).toEqual([]);
    expect([s.changed(), s.logs]).toEqual([0, []]);
  });

  it("finds the one that runs outside and not inside, says why in the sandbox's own words, and tries again when what a task may read changes", async () => {
    // Outside any sandbox it runs: this is how the host finds it installed.
    const outside = Bun.spawnSync(["shimmed", "--version"], { env: env() });
    expect([outside.exitCode, outside.stdout.toString().trim()]).toEqual([0, "shimmed 1.2.3"]);

    const s = setup(["whole", "shimmed"]);
    await s.fit.check();
    expect(s.fit.why("whole")).toBeNull();
    expect(s.fit.why("shimmed")).toMatch(/not permitted|No such file|not found/i);
    expect(s.fit.unfit().map((u) => u.harness)).toEqual(["shimmed"]);
    expect(s.changed()).toBe(1);
    expect(s.logs.join("\n")).toContain("shimmed cannot start inside this machine's sandbox");

    // Nothing has changed: it is not started again.
    await s.fit.check();
    expect(s.changed()).toBe(1);

    // The owner opens the folder the real program is in.
    s.cfg.confine.read = [join(fixture, "kept")];
    await s.fit.check();
    expect(s.fit.why("shimmed")).toBeNull();
    expect(s.fit.unfit()).toEqual([]);
    expect(s.changed()).toBe(2);
  }, 30_000);

  it("gives the harness's own last line when it starts and fails", async () => {
    const s = setup(["broken"]);
    await s.fit.check();
    expect(s.fit.why("broken")).toBe("made-up reason it cannot run");
  });

  it("does not wait for one that never answers, and leaves nothing of it running", async () => {
    const s = setup(["silent", "whole"], confining(), 1_000),
      began = Date.now();
    await s.fit.check();
    expect(Date.now() - began).toBeLessThan(15_000);
    expect(s.fit.why("silent")).toBe("it did not say its version within 1 seconds of being started");
    expect(s.fit.why("whole")).toBeNull(); // the next is still tried
  }, 30_000);

  it("holds a task to its own sessions once a trial session was kept where the harness's rule says, and leaves nothing of the trial", async () => {
    // Sessions of earlier work in that folder are not the trial's, and stay.
    mkdirSync(sessions("keeps"), { recursive: true });
    writeFileSync(join(sessions("keeps"), "earlier.jsonl"), "made-up earlier session");
    const s = setup(["keeps", "whole"], confining(), 5_000, (n) => (n === "keeps" ? narrowable(n) : driver(n)));
    await s.fit.check();
    expect([s.fit.why("keeps"), s.fit.narrow("keeps"), s.fit.wide()]).toEqual([null, true, []]);
    expect(readdirSync(sessions("keeps"))).toEqual(["earlier.jsonl"]);
    // One that cannot be narrowed is not, and nothing is said about it.
    expect(s.fit.narrow("whole")).toBe(false);
    expect([s.changed(), s.logs]).toEqual([0, []]);

    // A task held so finds its session not kept: from then on tasks are given all of the harness's folders.
    s.fit.widen("keeps", "made-up reason from a task");
    expect(s.fit.narrow("keeps")).toBe(false);
    expect(s.fit.wide()).toEqual([{ harness: "keeps", why: "made-up reason from a task" }]);
    expect(s.logs).toEqual([
      "a task with keeps can read and write all of keeps's own folders here, as before: made-up reason from a task",
    ]);
    // Until the owner has it tried again.
    await s.fit.check();
    expect(s.fit.narrow("keeps")).toBe(false);
    await s.fit.check(true);
    expect([s.fit.narrow("keeps"), s.fit.wide()]).toEqual([true, []]);
    expect(s.logs.at(-1)).toBe("a task with keeps is held to its own sessions again");
    expect(s.changed()).toBe(2);
    rmSync(sessions("keeps"), { recursive: true });
  }, 30_000);

  it("gives a task all of the harness's folders, and says so, when no session appears where the rule says; the harness still leads", async () => {
    const s = setup(["renames"], confining(), 1_500, narrowable),
      began = Date.now();
    await s.fit.check();
    expect(Date.now() - began).toBeLessThan(15_000);
    expect([s.fit.why("renames"), s.fit.unfit(), s.fit.narrow("renames")]).toEqual([null, [], false]);
    expect(s.fit.wide().map((x) => x.harness)).toEqual(["renames"]);
    expect(s.fit.wide()[0]!.why).toMatch(/^it kept no session in .*sessions\/renames within 2 seconds/);
    expect(s.logs).toHaveLength(1);
    expect(s.logs[0]).toStartWith(
      "a task with renames can read and write all of renames's own folders here, as before: it kept no session",
    );
    expect(s.changed()).toBe(1);
    // The folder the trial looked in was not there before and is not there after.
    expect(existsSync(sessions("renames"))).toBe(false);
  }, 30_000);

  it("says in the harness's own words why, when it ends without keeping a session", async () => {
    const s = setup(["signedout"], confining(), 5_000, narrowable);
    await s.fit.check();
    expect([s.fit.why("signedout"), s.fit.narrow("signedout")]).toEqual([null, false]);
    expect(s.fit.wide()[0]!.why).toMatch(
      /^it ended before it kept a session in .*sessions\/signedout: made-up: not signed in$/,
    );
  }, 30_000);

  it("tries the rule in the folder of each account the owner's tasks may run on, and holds a task to its own sessions only on those where it held", async () => {
    const one = join(fixture, "account-one"),
      two = join(fixture, "account-two");
    // The stand-in keeps its sessions in `sessions` under its folder. For the second account the rule says otherwise.
    const accounted = {
      ...driver("accounted"),
      home: { variable: "ACCOUNTED_HOME", folder: ".accounted", status: ["accounted", "status"] },
      narrow: (_home: string, _work: string, dir?: string) => {
        const at = dir === two ? join(two, "elsewhere") : join(dir ?? join(fixture, "accounted-default"), "sessions");
        return { read: [], write: [join(at, "..")], files: [], sessions: at };
      },
      probe: { command: ["accounted", "begin"], env: { KEEP_IN: join(fixture, "accounted-default", "sessions") } },
    } as unknown as Driver;
    for (const d of [one, two, join(fixture, "accounted-default")]) mkdirSync(d, { recursive: true });
    let on: (string | null)[] = [null, one, two];
    const s = setup(
      ["accounted"],
      confining(),
      3_000,
      () => accounted,
      undefined,
      () => on,
    );
    await s.fit.check();
    expect([s.fit.narrow("accounted"), s.fit.narrow("accounted", null), s.fit.narrow("accounted", one)]).toEqual([
      true,
      true,
      true,
    ]);
    expect(s.fit.narrow("accounted", two)).toBe(false);
    expect(s.fit.wide()).toHaveLength(1);
    expect(s.fit.wide()[0]!.why).toMatch(/^with the account in ~\/.*account-two, it kept no session in /);
    // What each trial left is gone, in each account's folder.
    expect([existsSync(join(one, "sessions")), existsSync(join(fixture, "accounted-default", "sessions"))]).toEqual([
      false,
      false,
    ]);
    // A task found its session not kept on one account: the others are held as before.
    s.fit.widen("accounted", "made-up reason", one);
    expect([s.fit.narrow("accounted"), s.fit.narrow("accounted", one)]).toEqual([true, false]);
    // An account no longer run on is no longer tried, and what was said of it goes.
    on = [null];
    await s.fit.check();
    expect([s.fit.narrow("accounted"), s.fit.narrow("accounted", one), s.fit.wide()]).toEqual([true, false, []]);
    for (const d of [one, two, join(fixture, "accounted-default")]) rmSync(d, { recursive: true, force: true });
  }, 60_000);

  it("narrows nothing on a pool's host, where a task has a home folder of its own", async () => {
    const s = setup(["keeps"], { ...defaults(), pool: true }, 5_000, narrowable);
    await s.fit.check();
    expect([s.fit.why("keeps"), s.fit.narrow("keeps"), s.fit.wide(), s.logs]).toEqual([null, false, [], []]);
    expect(existsSync(sessions("keeps"))).toBe(false);
  }, 30_000);

  // Confining the owner's own work is the owner's to choose, and off until chosen.
  it("tries nothing where nothing would be confined, and holds nothing an earlier trial found against a harness", async () => {
    const s = setup(["whole", "shimmed"], defaults());
    await s.fit.check();
    expect([s.fit.why("shimmed"), s.fit.unfit(), s.changed(), s.logs]).toEqual([null, [], 0, []]);

    // The owner ticks the box: it is tried, and found out.
    s.cfg.confine.on = true;
    await s.fit.check();
    expect(s.fit.unfit().map((u) => u.harness)).toEqual(["shimmed"]);
    expect(s.changed()).toBe(1);

    // And unticks it: the harness leads their own work again, and nothing is said against it.
    s.cfg.confine.on = false;
    await s.fit.check();
    expect([s.fit.why("shimmed"), s.fit.unfit(), s.changed()]).toEqual([null, [], 2]);
  }, 30_000);

  it("tries a harness where only other people's work would be confined, and narrows nothing there", async () => {
    let lent = false;
    const s = setup(["keeps", "shimmed"], defaults(), 5_000, narrowable, () => lent);
    await s.fit.check();
    expect(s.fit.unfit()).toEqual([]);
    lent = true; // a key for a harness is kept: someone else's task could run on it, confined
    await s.fit.check();
    expect(s.fit.unfit().map((u) => u.harness)).toEqual(["shimmed"]);
    // Other people's work has a home folder of its own, and the owner's own is not confined: no session is tried.
    expect([s.fit.why("keeps"), s.fit.narrow("keeps"), s.fit.wide()]).toEqual([null, false, []]);
    expect(existsSync(sessions("keeps"))).toBe(false);
  }, 30_000);

  it("tries nothing on a machine that cannot confine", async () => {
    const fit = fitness({
      sandbox: null,
      cfg: confining(),
      env: env(),
      installed: () => [driver("shimmed")],
      dir: state,
    });
    await fit.check();
    expect([fit.why("shimmed"), fit.unfit()]).toEqual([null, []]);
  });
});

describe("bubblewrap that is installed and may not make a sandbox", () => {
  it("is given Ubuntu's own way out only where the kernel says that limit is on", () => {
    const dir = mkdtempSync(join(tmpdir(), "hypha-limit-"));
    writeFileSync(join(dir, "on"), "1\n");
    writeFileSync(join(dir, "off"), "0\n");
    expect(namespaceRemedy(join(dir, "on"))).toContain("kernel.apparmor_restrict_unprivileged_userns=0");
    expect(namespaceRemedy(join(dir, "on"))).toContain("/etc/sysctl.d/60-apparmor-namespace.conf");
    expect(namespaceRemedy(join(dir, "off"))).toBe("");
    expect(namespaceRemedy(join(dir, "absent"))).toBe("");
  });
});
