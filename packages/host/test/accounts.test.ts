// The accounts a harness has on a machine: where they are looked for, which are offered, and which a task of
// the owner's may run on. The home folder, the folders in it and the harnesses' answers are all made up.
import { describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { accounts, ticked, type Where } from "../src/accounts";
import { claude } from "../src/drivers/claude";

function machine(folders: string[] = []) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "hypha-accounts-")));
  for (const f of folders) mkdirSync(join(home, f), { recursive: true });
  const where = (more: Partial<Where> = {}): Where => ({ home, env: {}, routr: join(home, "routr.json"), ...more });
  return { home, where };
}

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
});
