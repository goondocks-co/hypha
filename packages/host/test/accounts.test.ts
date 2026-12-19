// The accounts a harness has on a machine: where they are looked for, which are offered, and which a task of
// the owner's may run on. The home folder, the folders in it and the harnesses' answers are all made up.
import { describe, expect, it } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { accounts, asks, candidates, DEFAULT, keyOf, routrAccounts, shown, ticked, type Where } from "../src/accounts";
import type { Driver } from "../src/drivers";
import { claude } from "../src/drivers/claude";
import { codex } from "../src/drivers/codex";

const windows = process.platform === "win32";
function machine(folders: string[] = []) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "hypha-accounts-")));
  for (const f of folders) mkdirSync(join(home, f), { recursive: true });
  const where = (more: Partial<Where> = {}): Where => ({ home, env: {}, routr: join(home, "routr.json"), ...more });
  return { home, where };
}
const dirs = (found: { name: string; dir: string | null }[]) => found.map((a) => [a.name, a.dir]);

describe("where a harness's accounts are looked for", () => {
  it("says of each harness the variable that names its folder, the folder it uses unnamed, and how it is asked", () => {
    expect(claude.home).toEqual({
      variable: "CLAUDE_CONFIG_DIR",
      folder: ".claude",
      status: ["claude", "auth", "status"],
    });
    expect(codex.home).toEqual({ variable: "CODEX_HOME", folder: ".codex", status: ["codex", "login", "status"] });
  });

  it("finds the default account alone on a machine with no other folder, and for a harness with one account", () => {
    const m = machine([".claude"]);
    expect(dirs(candidates(claude, m.where()))).toEqual([[DEFAULT, null]]);
    const single = { name: "one", bin: "one" } as Driver;
    expect(dirs(candidates(single, m.where({ env: { CLAUDE_CONFIG_DIR: m.home } })))).toEqual([[DEFAULT, null]]);
  });

  it("finds the folders beside the default one that are named as it is, each harness its own", () => {
    const m = machine([".claude", ".claude-work", ".claude-personal2", ".codex-work", ".claudette", ".claude-"]);
    writeFileSync(join(m.home, ".claude-notes"), "a file, not a folder");
    expect(dirs(candidates(claude, m.where()))).toEqual([
      [DEFAULT, null],
      ["personal2", join(m.home, ".claude-personal2")],
      ["work", join(m.home, ".claude-work")],
    ]);
    expect(dirs(candidates(codex, m.where()))).toEqual([
      [DEFAULT, null],
      ["work", join(m.home, ".codex-work")],
    ]);
  });

  it("finds the folder the host's own environment names, and never lists the default folder a second time", () => {
    const m = machine([".claude", "elsewhere/claude-two"]);
    const two = join(m.home, "elsewhere", "claude-two");
    expect(dirs(candidates(claude, m.where({ env: { CLAUDE_CONFIG_DIR: two } })))).toEqual([
      [DEFAULT, null],
      ["claude-two", two],
    ]);
    // Named in the variable, the default folder is still the default account: it is run with the variable unset.
    expect(dirs(candidates(claude, m.where({ env: { CLAUDE_CONFIG_DIR: join(m.home, ".claude") } })))).toEqual([
      [DEFAULT, null],
    ]);
    // A folder that is not there is no account.
    expect(dirs(candidates(claude, m.where({ env: { CLAUDE_CONFIG_DIR: join(m.home, "gone") } })))).toEqual([
      [DEFAULT, null],
    ]);
  });

  it("finds the accounts routr's owner listed, by routr's names, and a folder ticked here before", () => {
    const m = machine([".claude", ".claude-work", "accounts/max", "kept/one"]);
    writeFileSync(
      m.where().routr,
      JSON.stringify({
        subscriptions: {
          claude: {
            accounts: { max2: join(m.home, "accounts", "max"), office: { folder: "~/.claude-work", use: "fallback" } },
          },
          codex: { accounts: null },
          grok: {},
        },
      }),
    );
    expect(routrAccounts(m.where().routr, m.home)).toEqual({
      claude: [
        { name: "max2", dir: join(m.home, "accounts", "max") },
        { name: "office", dir: join(m.home, ".claude-work") },
      ],
    });
    // One folder is listed once, under the first name found for it: routr's, not the folder's.
    expect(dirs(candidates(claude, m.where({ kept: { claude: [DEFAULT, join(m.home, "kept", "one")] } })))).toEqual([
      [DEFAULT, null],
      ["max2", join(m.home, "accounts", "max")],
      ["office", join(m.home, ".claude-work")],
      ["one", join(m.home, "kept", "one")],
    ]);
    expect(dirs(candidates(codex, m.where()))).toEqual([[DEFAULT, null]]);
  });

  it("reads a routr file that is missing, or is not what routr writes, as holding no accounts", () => {
    const m = machine();
    expect(routrAccounts(join(m.home, "none.json"), m.home)).toEqual({});
    for (const text of ["not json", "[]", '{"subscriptions":[1]}', '{"subscriptions":{"claude":{"accounts":["x"]}}}']) {
      writeFileSync(m.where().routr, text);
      expect(routrAccounts(m.where().routr, m.home)).toEqual({});
    }
  });

  it.skipIf(windows)("lists one folder once however it is reached, and gives two folders of one name two names", () => {
    const m = machine([".claude", ".claude-real", ".claude-work", "other/.claude-work"]);
    symlinkSync(join(m.home, ".claude-real"), join(m.home, ".claude-alias"));
    const found = candidates(claude, m.where({ env: { CLAUDE_CONFIG_DIR: join(m.home, "other", ".claude-work") } }));
    expect(dirs(found)).toEqual([
      [DEFAULT, null],
      ["work", join(m.home, "other", ".claude-work")],
      ["alias", join(m.home, ".claude-alias")],
      ["work-2", join(m.home, ".claude-work")],
    ]);
  });

  it("shows a folder under the home folder with ~, and keeps an account by its folder", () => {
    expect(shown("/Users/pat/.claude-work", "/Users/pat")).toBe("~/.claude-work");
    expect(shown("/srv/claude", "/Users/pat")).toBe("/srv/claude");
    expect(keyOf({ dir: null })).toBe("default");
    expect(keyOf({ dir: "/Users/pat/.claude-work" })).toBe("/Users/pat/.claude-work");
  });
});

describe("which accounts the owner's tasks run on", () => {
  const work = (home: string) => join(home, ".claude-work");
  function setup(
    cfgAccounts: Record<string, string[]>,
    said: Record<string, boolean | null>,
    folders = [".claude", ".claude-work"],
  ) {
    const m = machine(folders),
      cfg = { accounts: cfgAccounts },
      asked: (string | null)[] = [],
      logs: string[] = [];
    let changed = 0;
    const a = accounts({
      cfg,
      installed: () => [claude],
      home: m.home,
      env: {},
      leadEnv: {},
      routr: m.where().routr,
      freshMs: 60_000,
      ask: async (_d, dir) => {
        asked.push(dir);
        return said[dir ? "work" : "default"] ?? null;
      },
      changed: () => void changed++,
      log: (t) => void logs.push(t),
    });
    return { ...m, cfg, a, asked, said, logs, changes: () => changed };
  }
  const names = (l: { name: string }[]) => l.map((a) => a.name);

  it("runs them on the default account alone until another is ticked: an old settings file says nothing of accounts", async () => {
    const s = setup({}, { default: true, work: true });
    // Before anything was asked: the default account, as a host always ran.
    expect(names(s.a.usable("claude"))).toEqual(["default"]);
    await s.a.look();
    expect(names(s.a.listed())).toEqual(["default", "work"]);
    expect(names(s.a.usable("claude"))).toEqual(["default"]);
    expect(ticked(s.cfg, { harness: "claude", dir: null })).toBe(true);
    expect(ticked(s.cfg, { harness: "claude", dir: work(s.home) })).toBe(false);
    expect(s.changes()).toBe(1);
  });

  it("runs them on each ticked account that its harness says is signed in", async () => {
    const s = setup({}, { default: true, work: true });
    s.cfg.accounts.claude = ["default", work(s.home)];
    await s.a.look();
    expect(s.a.usable("claude").map((a) => [a.name, a.dir])).toEqual([
      ["default", null],
      ["work", work(s.home)],
    ]);
    // The default one unticked: the other alone.
    s.cfg.accounts.claude = [work(s.home)];
    expect(names(s.a.usable("claude"))).toEqual(["work"]);
    // None ticked: none.
    s.cfg.accounts.claude = [];
    expect(s.a.usable("claude")).toEqual([]);
  });

  it("offers another account only once its harness says its folder is signed in, and runs nothing on one that is not", async () => {
    const s = setup({}, { default: true, work: false });
    await s.a.look();
    expect(names(s.a.listed())).toEqual(["default"]);
    // Ticked before and signed out since: still listed, so it can be unticked, and no task runs on it.
    s.cfg.accounts.claude = ["default", work(s.home)];
    expect(s.a.listed().map((a) => [a.name, a.signedIn])).toEqual([
      ["default", true],
      ["work", false],
    ]);
    expect(names(s.a.usable("claude"))).toEqual(["default"]);
    // A harness that could not be asked about a folder has not said it is signed in.
    const unknown = setup({}, { default: null, work: null });
    unknown.cfg.accounts.claude = ["default", work(unknown.home)];
    await unknown.a.look();
    expect(names(unknown.a.usable("claude"))).toEqual(["default"]);
  });

  it("passes over a default account known to be signed out while another can run, and runs on it as before when it is all there is", async () => {
    const s = setup({}, { default: false, work: true });
    s.cfg.accounts.claude = ["default", work(s.home)];
    await s.a.look();
    expect(names(s.a.usable("claude"))).toEqual(["work"]);
    const alone = setup({}, { default: false }, [".claude"]);
    await alone.a.look();
    // The harness says why itself, in the task, as it did before there were accounts.
    expect(names(alone.a.usable("claude"))).toEqual(["default"]);
  });

  it("asks a harness about a folder once an hour, and at once when the owner says to look again", async () => {
    const s = setup({}, { default: true, work: true });
    await s.a.look();
    await s.a.look();
    expect(s.asked).toEqual([null, work(s.home)]);
    s.said.work = false;
    await s.a.look(true);
    expect(s.asked).toHaveLength(4);
    expect(names(s.a.listed())).toEqual(["default"]);
    expect(s.logs).toEqual(["claude's work account is not signed in any more, so no task runs on it"]);
    expect(s.changes()).toBe(2);
    // A folder made since is found at the next look, and asked about.
    mkdirSync(join(s.home, ".claude-new"));
    await s.a.look();
    expect(s.asked.at(-1)).toBe(join(s.home, ".claude-new"));
  });
});

describe.skipIf(windows)("asking a harness whether a folder is signed in", () => {
  // A stand-in for a harness's status command: signed in only where its folder holds a file called `signed-in`.
  function standIn() {
    const m = machine(["bin", ".standin", ".standin-work"]);
    writeFileSync(
      join(m.home, "bin", "standin"),
      '#!/bin/sh\necho "pat@example.test of Example Org"\n[ -f "${STANDIN_HOME:-$HOME/.standin}/signed-in" ]\n',
    );
    chmodSync(join(m.home, "bin", "standin"), 0o755);
    const d = {
      name: "standin",
      bin: "standin",
      home: { variable: "STANDIN_HOME", folder: ".standin", status: ["standin", "status"] },
    } as Driver;
    return { ...m, d, env: { PATH: `${join(m.home, "bin")}:/usr/bin:/bin`, HOME: m.home } };
  }

  it("starts its status command with the folder named in its variable, and the default folder with the variable unset", async () => {
    const s = standIn();
    writeFileSync(join(s.home, ".standin-work", "signed-in"), "");
    expect(await asks(s.d, join(s.home, ".standin-work"), s.env)).toBe(true);
    expect(await asks(s.d, null, s.env)).toBe(false);
    // The variable in what a lead is started with is not passed on for the default folder.
    expect(await asks(s.d, null, { ...s.env, STANDIN_HOME: join(s.home, ".standin-work") })).toBe(false);
    writeFileSync(join(s.home, ".standin", "signed-in"), "");
    expect(await asks(s.d, null, s.env)).toBe(true);
  });

  it("has no answer from a harness that is not installed, has no status command, or does not answer in time", async () => {
    const s = standIn();
    expect(await asks(s.d, null, { PATH: "/usr/bin:/bin", HOME: s.home })).toBeNull();
    expect(await asks({ name: "one", bin: "one" } as Driver, null, s.env)).toBeNull();
    writeFileSync(join(s.home, "bin", "standin"), "#!/bin/sh\nsleep 30\n");
    expect(await asks(s.d, null, s.env, 300)).toBeNull();
  });

  it("asks a harness with one sign-in and no folder of its own about that sign-in, and runs nothing on it while it says it is signed out", async () => {
    const m = machine();
    const one = { name: "kiro", bin: "kiro-cli", signedIn: ["kiro-cli", "whoami"] } as Driver,
      // One that works with no sign-in is not asked, and is there whenever it is installed.
      free = { name: "opencode", bin: "opencode" } as Driver;
    let signedIn: boolean | null = true;
    const asked: string[] = [];
    const a = accounts({
      cfg: { accounts: {} },
      installed: () => [one, free],
      home: m.home,
      env: {},
      leadEnv: {},
      routr: m.where().routr,
      freshMs: 0,
      ask: async (d) => (asked.push(d.name), signedIn),
    });
    await a.look();
    expect(asked).toEqual(["kiro"]);
    expect(a.usable("kiro").map((x) => x.name)).toEqual(["default"]);
    signedIn = false;
    await a.look();
    expect(a.usable("kiro")).toEqual([]);
    expect(a.usable("opencode").map((x) => [x.name, x.signedIn])).toEqual([["default", null]]);
    // It could not be asked: taken as it was before anything was known.
    signedIn = null;
    await a.look();
    expect(a.usable("kiro").map((x) => x.name)).toEqual(["default"]);
  });

  it("asks such a harness with its own status command, which ends with 0 only when it is signed in", async () => {
    if (windows) return; // the stand-in for a status command here is a shell's own
    const yes = { name: "one", bin: "true", signedIn: ["true"] } as Driver,
      no = { name: "two", bin: "false", signedIn: ["false"] } as Driver,
      env = { PATH: process.env.PATH ?? "" };
    expect(await asks(yes, null, env)).toBe(true);
    expect(await asks(no, null, env)).toBe(false);
    expect(await asks({ name: "three", bin: "none" } as Driver, null, env)).toBe(null);
  });

  it("reads what the status command printed for a harness whose command ends with 0 either way", async () => {
    // The test's own runtime as the command: a program on every system.
    const prints = (what: string, code = 0) =>
      ({
        name: "prints",
        bin: process.execPath,
        signedIn: [process.execPath, "-e", `console.log(${what}); process.exit(${code})`],
        ready: (printed: string) => printed.startsWith("a model"),
      }) as Driver;
    const env = { PATH: process.env.PATH ?? "" };
    expect(await asks(prints('"a model"'), null, env)).toBe(true);
    expect(await asks(prints('"none"'), null, env)).toBe(false);
    // One that ends otherwise is not ready, whatever it printed.
    expect(await asks(prints('"a model"', 1), null, env)).toBe(false);
    // Much printed is read as it comes, and does not hold the command up.
    expect(await asks(prints('"a model " + "x".repeat(300_000)'), null, env)).toBe(true);
  });
});
