// Whether a harness can start inside the machine's real sandbox, tried with stand-in harnesses: shell scripts
// under the home folder, laid out as a version manager lays out a real one.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
const script = (path: string, text: string) => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, `#!/bin/sh\n${text}\n`);
  chmodSync(path, 0o755);
};
const env = () => ({ PATH: `${join(fixture, "bin")}:/usr/bin:/bin`, HOME: home });
function setup(names: string[], cfg: Config = defaults(), ms?: number) {
  let changed = 0;
  const logs: string[] = [];
  const fit = fitness({
    sandbox: box,
    cfg,
    env: env(),
    installed: () => names.map(driver),
    dir: join(state, "trial"),
    changed: () => changed++,
    log: (t) => logs.push(t),
    ...(ms && { ms }),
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
    const s = setup(["silent", "whole"], defaults(), 1_000),
      began = Date.now();
    await s.fit.check();
    expect(Date.now() - began).toBeLessThan(15_000);
    expect(s.fit.why("silent")).toBe("it did not say its version within 1 seconds of being started");
    expect(s.fit.why("whole")).toBeNull(); // the next is still tried
  }, 30_000);

  it("tries nothing on a machine that cannot confine", async () => {
    const fit = fitness({
      sandbox: null,
      cfg: defaults(),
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
