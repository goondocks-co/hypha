// Keeping the Claude Code plugin current (claude-plugin.ts), against a stand-in `claude` that answers the
// four commands the program gives it and writes down every one. No test here reaches a real Claude Code:
// each names a PATH and a home of its own.
import { afterEach, expect, it } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { background, begin, files, holder, last, locked, standing } from "../src/auto";
import { claudePlugin, type Look, type Plugin } from "../src/claude-plugin";
import type { Outcome, Want } from "../src/update";
import { windows } from "./shell";

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0))
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Windows keeps a folder while a process that was started in it is still going
    }
});

const LIST = "plugin list --json";
const MARKETS = "plugin marketplace list --json";
const REFRESH = "plugin marketplace update hypha";
const UPDATE = "plugin update hypha@hypha --scope user";

interface Entry {
  id: string;
  version: string;
  scope: string;
  enabled: boolean;
}
interface Setup {
  plugins: Entry[];
  /** `claude plugin marketplace list --json`, but for where the marketplace's files are. */
  marketplaces: { name: string; source: string }[];
  /** The tag the marketplace names once it is refreshed. */
  offers: string | null;
  /** What a command does in place of working: stop with these words, or never end. */
  fails: Record<string, string>;
  hangs: string[];
}

const plugin = (version: string, more: Partial<Entry> = {}): Entry => ({
  id: "hypha@hypha",
  version,
  scope: "user",
  enabled: true,
  ...more,
});

/** The stand-in's own source, for Bun or Node: what it has is in `standin.json` beside its record of calls. */
const source = (dir: string) => `
const fs = require("node:fs"), path = require("node:path"), child = require("node:child_process");
const dir = ${JSON.stringify(dir)};
const file = path.join(dir, "standin.json"), at = path.join(dir, "marketplace", ".claude-plugin");
const is = JSON.parse(fs.readFileSync(file, "utf8"));
const said = process.argv.slice(2).join(" ");
fs.appendFileSync(path.join(dir, "calls"), JSON.stringify({ said, cwd: process.cwd(), prompt: process.env.GIT_TERMINAL_PROMPT }) + "\\n");
if (is.hangs.includes(said)) {
  // With something of its own that holds its output open, as a clone would.
  child.spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: "inherit" });
  setTimeout(() => {}, 30000);
} else if (is.fails[said] !== undefined) {
  console.log("Checking…");
  console.error(is.fails[said]);
  process.exit(1);
} else if (said === ${JSON.stringify(LIST)}) console.log(JSON.stringify(is.plugins, null, 2));
else if (said === ${JSON.stringify(MARKETS)})
  console.log(JSON.stringify(is.marketplaces.map((m) => ({ ...m, installLocation: path.join(dir, "marketplace") }))));
else if (said === ${JSON.stringify(REFRESH)}) {
  fs.mkdirSync(at, { recursive: true });
  fs.writeFileSync(path.join(at, "marketplace.json"), JSON.stringify({ name: "hypha", plugins: [{ name: "hypha", source: { source: "git-subdir", ...(is.offers && { ref: is.offers }) } }] }));
  console.log("Successfully updated marketplace: hypha");
} else if (said === ${JSON.stringify(UPDATE)}) {
  const offered = JSON.parse(fs.readFileSync(path.join(at, "marketplace.json"), "utf8")).plugins[0].source.ref;
  for (const p of is.plugins) if (p.id === "hypha@hypha" && p.scope === "user") p.version = offered.slice(1);
  fs.writeFileSync(file, JSON.stringify(is));
} else {
  console.error("the stand-in was not expected to be asked: " + said);
  process.exit(9);
}
`;

/** A made-up machine: a home, Hypha's folder, and a `claude` on its PATH unless it has none. */
function machine(setup: Partial<Setup> = {}, o: { claude?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "hypha-plugin-")),
    bin = join(dir, "bin"),
    home = join(dir, "home"),
    state = join(dir, "state"),
    self = join(dir, "hypha-host");
  made.push(dir);
  for (const d of [bin, home, state]) mkdirSync(d);
  writeFileSync(self, "old host");
  writeFileSync(
    join(dir, "standin.json"),
    JSON.stringify({
      plugins: [plugin("0.17.1")],
      marketplaces: [{ name: "hypha", source: "github" }],
      offers: "v0.18.0",
      fails: {},
      hangs: [],
      ...setup,
    } satisfies Setup),
  );
  const path = [bin];
  if (o.claude !== false) {
    if (windows) {
      // The shape of the script npm writes, which is what the program starts Node from (tree.ts).
      const cli = join(bin, "node_modules", "claude", "cli.js");
      mkdirSync(dirname(cli), { recursive: true });
      writeFileSync(cli, source(dir));
      writeFileSync(join(bin, "claude.cmd"), '@ECHO off\r\n"%_prog%"  "%dp0%\\node_modules\\claude\\cli.js" %*\r\n');
      path.push(dirname(Bun.which("node")!));
    } else {
      writeFileSync(join(dir, "standin.cjs"), source(dir));
      writeFileSync(join(bin, "claude"), `#!/bin/sh\nexec '${process.execPath}' '${join(dir, "standin.cjs")}' "$@"\n`);
      chmodSync(join(bin, "claude"), 0o755);
    }
  }
  const env: Record<string, string | undefined> = {
    PATH: path.join(delimiter),
    HOME: home,
    USERPROFILE: home,
    SystemRoot: process.env.SystemRoot,
  };
  const calls = () =>
    existsSync(join(dir, "calls"))
      ? readFileSync(join(dir, "calls"), "utf8")
          .trim()
          .split("\n")
          .map((l) => JSON.parse(l) as { said: string; cwd: string; prompt?: string })
      : [];
  return {
    dir,
    self,
    state,
    env,
    calls,
    said: () => calls().map((c) => c.said),
    versions: () =>
      (JSON.parse(readFileSync(join(dir, "standin.json"), "utf8")) as Setup).plugins.map(
        (p) => `${p.scope} ${p.version}`,
      ),
    look: (more: Partial<Look> = {}) => claudePlugin({ program: "0.18.0", env, cwd: state, ...more }),
  };
}

const line = (text: string) => `Claude Code plugin: ${text}`;
const OPEN = "A session that is already open keeps 0.17.1 until you start it again or type /reload-plugins in it.";

it("brings an older plugin to the marketplace's release with Claude Code's two commands, and nothing else", async () => {
  const m = machine({
    plugins: [
      plugin("9.9.9", { id: "other@hypha" }),
      plugin("0.17.1", { scope: "project" }),
      plugin("0.17.1"),
      plugin("0.1.0", { id: "other@elsewhere" }),
    ],
    marketplaces: [
      { name: "elsewhere", source: "directory" },
      { name: "hypha", source: "github" },
    ],
  });
  expect(await m.look()).toEqual({ state: "updated", line: line(`updated from 0.17.1 to 0.18.0. ${OPEN}`) });
  expect(m.said()).toEqual([LIST, MARKETS, REFRESH, UPDATE, LIST]);
  // Run where no project's settings are, and with git told not to ask anybody anything.
  for (const c of m.calls()) {
    expect(c.cwd.endsWith("state")).toBe(true);
    expect(c.prompt).toBe("0");
  }
  // The project's own install, and every other plugin, are as they were.
  expect(m.versions()).toEqual(["user 9.9.9", "project 0.17.1", "user 0.18.0", "user 0.1.0"]);
});

it("costs one list and changes nothing for a plugin that needs nothing", async () => {
  const cases: [Partial<Setup>, Partial<Look>, Plugin | null][] = [
    [{ plugins: [plugin("0.18.0")] }, {}, { state: "current", line: line("0.18.0, current.") }],
    // A host on a beta is ahead of every marketplace: the newest stable release is what there is to have.
    [
      { plugins: [plugin("0.18.0")] },
      { program: "0.19.0-beta.1", release: "0.18.0" },
      { state: "current", line: line("0.18.0, current.") },
    ],
    [
      { plugins: [plugin("0.19.0")] },
      {},
      { state: "left", line: line("0.19.0, newer than this hypha-host (0.18.0), so it is left as it is.") },
    ],
    [
      { plugins: [plugin("0.17.1", { enabled: false })] },
      {},
      { state: "left", line: line("0.17.1, turned off in Claude Code, so it is left as it is.") },
    ],
    [
      { plugins: [plugin("unknown")] },
      {},
      { state: "left", line: line("its version, unknown, is no release's, so it is left as it is.") },
    ],
    // Not installed, or installed only for one project: there is nothing to do and nothing to say.
    [{ plugins: [] }, {}, null],
    [{ plugins: [plugin("0.17.1", { id: "other@hypha" })] }, {}, null],
    [{ plugins: [plugin("0.17.1", { scope: "project" })] }, {}, null],
  ];
  for (const [setup, look, found] of cases) {
    const m = machine(setup);
    expect(await m.look(look)).toEqual(found);
    expect(m.said()).toEqual([LIST]);
  }
});

it("leaves a marketplace that is not fetched from a repository", async () => {
  const cases: [Setup["marketplaces"], string][] = [
    [[{ name: "hypha", source: "directory" }], "0.17.1, from a folder on this machine, so it is left as it is."],
    [[{ name: "hypha", source: "file" }], "0.17.1, from a folder on this machine, so it is left as it is."],
    [
      [{ name: "hypha", source: "npm" }],
      "0.17.1, from a marketplace that is not a repository, so it is left as it is.",
    ],
    [
      [{ name: "other", source: "github" }],
      "0.17.1, and Claude Code has no marketplace named hypha, so it is left as it is.",
    ],
  ];
  for (const [marketplaces, said] of cases) {
    const m = machine({ marketplaces });
    expect(await m.look()).toEqual({ state: "left", line: line(said) });
    expect(m.said()).toEqual([LIST, MARKETS]);
  }
});

it("never moves the plugin past the program, or to what names no release", async () => {
  const cases: [string | null, Plugin][] = [
    [
      "v0.19.0",
      {
        state: "left",
        line: line("still 0.17.1: its marketplace offers 0.19.0, which is newer than this hypha-host (0.18.0)."),
      },
    ],
    ["v0.17.1", { state: "left", line: line("0.17.1, the newest its marketplace offers.") }],
    ...["main", null].map((ref): [string | null, Plugin] => [
      ref,
      {
        state: "failed",
        line: line(
          "still 0.17.1: its marketplace does not say which release it gives, so it was not updated by itself. To update it, type: claude plugin update hypha@hypha",
        ),
      },
    ]),
  ];
  for (const [offers, found] of cases) {
    const m = machine({ offers });
    expect(await m.look()).toEqual(found);
    expect(m.said()).toEqual([LIST, MARKETS, REFRESH]);
    expect(m.versions()).toEqual(["user 0.17.1"]);
  }
  // An earlier release than the program's is as far as it goes, and it goes there.
  const behind = machine({ offers: "v0.17.2" });
  expect((await behind.look())!.state).toBe("updated");
  expect(behind.versions()).toEqual(["user 0.17.2"]);
});

it("accepts nothing for the person: where Claude Code wants a confirmation it says what to type", async () => {
  const asks =
    "This marketplace runs a command to fetch the plugin. Re-run in a terminal to confirm it, or pass -y/--yes to accept.";
  const m = machine({ fails: { [UPDATE]: asks } });
  expect(await m.look()).toEqual({
    state: "failed",
    line: line("still 0.17.1: Claude Code wants you to confirm this update. Type: claude plugin update hypha@hypha"),
  });
  expect(m.said()).toEqual([LIST, MARKETS, REFRESH, UPDATE]);
  expect(m.versions()).toEqual(["user 0.17.1"]);
  const refresh = machine({ fails: { [REFRESH]: asks } });
  expect((await refresh.look())!.line).toBe(
    line(
      "still 0.17.1: Claude Code wants you to confirm this. Type: claude plugin marketplace update hypha, then claude plugin update hypha@hypha",
    ),
  );
  expect(refresh.said()).toEqual([LIST, MARKETS, REFRESH]);
  for (const c of [...m.said(), ...refresh.said()]) expect(c).not.toMatch(/ -y\b|--yes|--accept-command/);
});

it("says why a command failed, and what to type", async () => {
  const refresh = machine({ fails: { [REFRESH]: "✘ Failed to update marketplace(s): the network is down." } });
  expect(await refresh.look()).toEqual({
    state: "failed",
    line: line(
      "still 0.17.1: its marketplace could not be refreshed (Failed to update marketplace(s): the network is down). Type: claude plugin marketplace update hypha, then claude plugin update hypha@hypha",
    ),
  });
  expect(refresh.said()).toEqual([LIST, MARKETS, REFRESH]);
  const update = machine({ fails: { [UPDATE]: '✘ Failed to update plugin "hypha@hypha": no room' } });
  expect((await update.look())!.line).toBe(
    line(
      'still 0.17.1: Claude Code could not update it (Failed to update plugin "hypha@hypha": no room). Type: claude plugin update hypha@hypha',
    ),
  );
  // The line that says what failed, not whatever was printed after it; a word such as "confirm" alone is no
  // request for one.
  const more = machine({ fails: { [UPDATE]: "✘ Failed to update: cannot confirm the sign-in\nSee the log." } });
  expect((await more.look())!.line).toBe(
    line(
      "still 0.17.1: Claude Code could not update it (Failed to update: cannot confirm the sign-in). Type: claude plugin update hypha@hypha",
    ),
  );
  const markets = machine({ fails: { [MARKETS]: "broken" } });
  expect((await markets.look())!.state).toBe("failed");
  expect(markets.said()).toEqual([LIST, MARKETS]);
  // A Claude Code that cannot list its plugins may not have ours at all: said, and not raised as a failure.
  const old = machine({ fails: { [LIST]: "error: unknown option '--json'" } });
  expect(await old.look()).toEqual({
    state: "left",
    line: line("not checked: claude plugin list --json did not work (error: unknown option '--json')."),
  });
});

it("ends a claude that does not finish, and what it started, at the time limit", async () => {
  const cases: [string, Plugin["state"], string[]][] = [
    [LIST, "left", [LIST]],
    [REFRESH, "failed", [LIST, MARKETS, REFRESH]],
    [UPDATE, "failed", [LIST, MARKETS, REFRESH, UPDATE]],
  ];
  for (const [hangs, state, said] of cases) {
    const m = machine({ hangs: [hangs] }),
      from = Date.now();
    const limit = 3000;
    const found = await m.look({
      limits: hangs === LIST ? { ask: limit, change: 20_000 } : { ask: 20_000, change: limit },
    });
    expect(found!.state).toBe(state);
    expect(found!.line).toContain("it did not finish in 3 seconds");
    expect(Date.now() - from).toBeLessThan(15_000);
    expect(m.said()).toEqual(said);
  }
}, 60_000);

it("does nothing without Claude Code, and nothing inside a task", async () => {
  const none = machine({}, { claude: false });
  expect(await none.look()).toBeNull();
  const task = machine();
  task.env.HYPHA_TASK_ID = "T-1";
  expect(await task.look()).toBeNull();
  expect(task.said()).toEqual([]);
});

// What `hypha-host update` and the updater a command started do with it: auto.ts.

const newest =
  (current: Partial<Outcome> = {}) =>
  async (_: Want): Promise<Outcome> => ({
    ok: true,
    updated: false,
    note: "This host is 0.18.0, the newest release.",
    latest: "0.18.0",
    release: "0.18.0",
    ...current,
  });

const go = (m: ReturnType<typeof machine>, current: string, run = newest()) =>
  locked({ channel: "stable", current, self: m.self, built: true, dir: m.state, run, claude: { env: m.env } });

const settings = (m: ReturnType<typeof machine>, autoUpdate: boolean) =>
  writeFileSync(join(m.state, "host.json"), JSON.stringify({ autoUpdate }));

it("looks once the program is the newest, under the updater's lock, and keeps what it found", async () => {
  // Just moved to it, and already on it: both are the newest, and the plugin is brought to it.
  for (const [current, run] of [
    ["0.17.1", newest({ updated: true, note: "now 0.18.0" })],
    ["0.18.0", newest()],
  ] as const) {
    const m = machine();
    let held: number | null = null;
    const looked = go(m, current, run);
    while (held === null && m.said().length === 0) await Bun.sleep(5);
    held = holder(files(m.state).lock);
    const r = await looked;
    expect(held).toBe(process.pid);
    expect(holder(files(m.state).lock)).toBeNull();
    expect(r!.plugin!.state).toBe("updated");
    expect(last(m.state)!.plugin).toEqual(r!.plugin);
    expect(standing({ built: true, dir: m.state, homeDir: m.state }).plugin).toEqual(r!.plugin!);
    // Turned off: what was found once is not kept up, so it is not said.
    settings(m, false);
    expect(standing({ built: true, dir: m.state, homeDir: m.state }).plugin).toBeNull();
    expect(standing({ built: false, dir: m.state, homeDir: m.state }).plugin).toBeNull();
  }
});

it("never makes the program's own update count as failed", async () => {
  const m = machine({ fails: { [REFRESH]: "the network is down" } });
  const r = await go(m, "0.17.1", newest({ updated: true, note: "now 0.18.0" }));
  expect(r).toMatchObject({ ok: true, updated: true, note: "now 0.18.0" });
  expect(last(m.state)).toMatchObject({ ok: true, updated: true, plugin: { state: "failed" } });
  expect(standing({ built: true, dir: m.state, homeDir: m.state }).failed).toBeNull();
  // It is the day's look all the same: no other updater is started an hour on to try the plugin again.
  const later = begin({
    built: true,
    self: m.self,
    dir: m.state,
    homeDir: m.state,
    env: {},
    now: Date.now() + 61 * 60_000,
    start: () => {},
  });
  expect(later).toBe(false);
});

it("does not look while the program is not the newest, and keeps what the last look found", async () => {
  const m = machine();
  await go(m, "0.18.0");
  const found = last(m.state)!.plugin!;
  const before = m.said().length;
  for (const run of [
    // The look for a release failed, the download was not put in place, and a version that is no release's.
    async (): Promise<Outcome> => ({ ok: false, updated: false, note: "GitHub answered 503. Nothing was changed." }),
    newest({ latest: "0.19.0", note: "replaced while downloading" }),
  ]) {
    const r = await go(m, "0.18.0", run);
    expect(r!.plugin).toBeUndefined();
    expect(last(m.state)!.plugin).toEqual(found);
  }
  expect((await go(m, "0.18.0-mine"))!.plugin).toBeUndefined();
  expect(m.said()).toHaveLength(before);
});

it("follows autoUpdate in the background, and not when a person types hypha-host update", async () => {
  const m = machine();
  settings(m, false);
  const o = { current: "0.18.0", self: m.self, built: true, dir: m.state, homeDir: m.state, run: newest() };
  expect(await background({ ...o, claude: { env: m.env } })).toBeNull();
  expect(m.said()).toEqual([]);
  // Typed, it is `locked` that runs (main.ts), whatever the setting.
  expect((await go(m, "0.18.0"))!.plugin!.state).toBe("updated");
  // On, the updater a command started does it too.
  const on = machine();
  const r = await background({ ...o, self: on.self, dir: on.state, homeDir: on.state, claude: { env: on.env } });
  expect(r!.plugin!.state).toBe("updated");
  expect(on.said()).toEqual([LIST, MARKETS, REFRESH, UPDATE, LIST]);
});

it("says nothing and keeps nothing where there is nothing to say, a checkout among them", async () => {
  const none = machine({}, { claude: false });
  expect((await go(none, "0.18.0"))!.plugin).toBeUndefined();
  expect(last(none.state)!.plugin).toBeUndefined();
  const checkout = machine();
  const r = await locked({
    channel: "stable",
    current: "0.18.0+checkout",
    self: checkout.self,
    built: false,
    dir: checkout.state,
    run: newest(),
    claude: { env: checkout.env },
  });
  expect(r!.plugin).toBeUndefined();
  expect(checkout.said()).toEqual([]);
});
