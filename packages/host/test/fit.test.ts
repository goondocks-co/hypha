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

  it("holds a task to its own sessions once a trial session was kept where the harness's rule says, and leaves nothing of the trial", async () => {
    // Sessions of earlier work in that folder are not the trial's, and stay.
    mkdirSync(sessions("keeps"), { recursive: true });
    writeFileSync(join(sessions("keeps"), "earlier.jsonl"), "made-up earlier session");
    const s = setup(["keeps", "whole"], confining(), 5_000, (n) => (n === "keeps" ? narrowable(n) : driver(n)));
    await s.fit.check();
    expect([s.fit.why("keeps"), s.fit.narrow("keeps"), s.fit.wide()]).toEqual([null, true, []]);
    expect(readdirSync(sessions("keeps"))).toEqual(["earlier.jsonl"]);
    // A task held so finds its session not kept: from then on tasks are given all of the harness's folders.
    s.fit.widen("keeps", "made-up reason from a task");
    expect(s.fit.narrow("keeps")).toBe(false);
    expect(s.fit.wide()).toEqual([{ harness: "keeps", why: "made-up reason from a task" }]);
    // Until the owner has it tried again.
    await s.fit.check();
    expect(s.fit.narrow("keeps")).toBe(false);
    await s.fit.check(true);
    expect([s.fit.narrow("keeps"), s.fit.wide()]).toEqual([true, []]);
    rmSync(sessions("keeps"), { recursive: true });
  }, 30_000);

  it("gives a task all of the harness's folders, and says so, when no session appears where the rule says; the harness still leads", async () => {
    const s = setup(["renames"], confining(), 1_500, narrowable),
      began = Date.now();
    await s.fit.check();
    expect(Date.now() - began).toBeLessThan(15_000);
    expect([s.fit.why("renames"), s.fit.unfit(), s.fit.narrow("renames")]).toEqual([null, [], false]);
    expect(s.fit.wide().map((x) => x.harness)).toEqual(["renames"]);
    // The folder the trial looked in was not there before and is not there after.
    expect(existsSync(sessions("renames"))).toBe(false);
  }, 30_000);
});
