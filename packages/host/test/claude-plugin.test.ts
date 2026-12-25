// Keeping the Claude Code plugin current (claude-plugin.ts), against a stand-in `claude` that answers the
// four commands the program gives it and writes down every one. No test here reaches a real Claude Code:
// each names a PATH and a home of its own.
import { afterEach, expect, it } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";
import { background, begin, end, files, holder, last, locked, standing } from "../src/auto";
import { claudePlugin, lineFor, resultFor, type Look, type Plugin } from "../src/claude-plugin";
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
/** What a person is told to type. */
const TYPE_REFRESH = "claude plugin marketplace update hypha";
const TYPE_UPDATE = "claude plugin update hypha@hypha --scope user";
const HYPHAS = { name: "hypha", source: "github", repo: "goondocks-co/hypha" };

interface Entry {
  id: string;
  version: string;
  scope: string;
  enabled: boolean;
}
interface Setup {
  plugins: Entry[];
  /** `claude plugin marketplace list --json`, but for where the marketplace's files are. */
  marketplaces: { name: string; source: string; repo?: string; url?: string }[];
  /** The tag the marketplace names once it is refreshed. */
  offers: string | null;
  /** The version the update leaves, when it is not the one the marketplace was read to name. */
  lands?: string;
  /** What the list does once the update has run: stop working, lose the install, or give it no version. */
  then?: "fails" | "gone" | "unversioned";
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
const { GIT_SSH_COMMAND, GIT_TERMINAL_PROMPT, GCM_INTERACTIVE, CLAUDE_CONFIG_DIR } = process.env;
fs.appendFileSync(path.join(dir, "calls"), JSON.stringify({ said, cwd: process.cwd(), in: fs.readdirSync(process.cwd()), set: Object.keys(process.env).filter((k) => /^claude_config_dir$/i.test(k)), env: { GIT_SSH_COMMAND, GIT_TERMINAL_PROMPT, GCM_INTERACTIVE, CLAUDE_CONFIG_DIR } }) + "\\n");
/** A program that says which process it is, does what follows, and stays. */
const stays = (name, then = "") =>
  "require('node:fs').writeFileSync(" + JSON.stringify(path.join(dir, name + ".pid")) + ", String(process.pid));" + then + "setTimeout(() => {}, 60000)";
if (is.hangs.includes(said)) {
  // As a clone would be: a git of its own, which has an ssh of its own, both holding its output open.
  const ssh = stays("ssh");
  const git = stays("git", "require('node:child_process').spawn(process.execPath, ['-e', " + JSON.stringify(ssh) + "], { stdio: 'inherit' });");
  fs.writeFileSync(path.join(dir, "claude.pid"), String(process.pid));
  child.spawn(process.execPath, ["-e", git], { stdio: "inherit" });
  setTimeout(() => {}, 60000);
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
  for (const p of is.plugins) if (p.id === "hypha@hypha" && p.scope === "user") p.version = is.lands ?? offered.slice(1);
  if (is.then === "fails") is.fails[${JSON.stringify(LIST)}] = "broken";
  if (is.then === "gone") is.plugins = [];
  if (is.then === "unversioned") for (const p of is.plugins) delete p.version;
  fs.writeFileSync(file, JSON.stringify(is));
} else {
  console.error("the stand-in was not expected to be asked: " + said);
  process.exit(9);
}
`;

/** A made-up machine: a home, Hypha's folder, and a `claude` on its PATH unless it has none. */
function machine(setup: Partial<Setup> = {}, o: { claude?: boolean; folder?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "hypha-plugin-")),
    bin = join(dir, "bin"),
    home = join(dir, "home"),
    state = join(dir, "state"),
    self = join(dir, "hypha-host");
  made.push(dir);
  for (const d of [bin, home, state]) mkdirSync(d);
  // Claude Code's own default folder, which there is wherever anything is installed in it.
  if (o.folder !== false) mkdirSync(join(home, ".claude"));
  writeFileSync(self, "old host");
  writeFileSync(
    join(dir, "standin.json"),
    JSON.stringify({
      plugins: [plugin("0.17.1")],
      marketplaces: [HYPHAS],
      offers: "v0.18.0",
      fails: {},
      hangs: [],
      ...setup,
    } satisfies Setup),
  );
  const path = [bin];
  if (o.claude !== false) {
    // What the program asks for the owner's ssh; after the stand-in, so that no real claude beside it is found.
    path.push(dirname(Bun.which("git")!));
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
    GIT_CONFIG_NOSYSTEM: "1",
  };
  const calls = () =>
    existsSync(join(dir, "calls"))
      ? readFileSync(join(dir, "calls"), "utf8")
          // The last line may still be on its way to the file.
          .split("\n")
          .slice(0, -1)
          .map(
            (l) =>
              JSON.parse(l) as { said: string; cwd: string; in: string[]; set: string[]; env: Record<string, string> },
          )
      : [];
  /** The processes a `claude` that never ends left behind it, by what each is. */
  const started = () =>
    ["claude", "git", "ssh"].flatMap((n) => {
      const file = join(dir, `${n}.pid`),
        pid = existsSync(file) ? Number(readFileSync(file, "utf8")) : 0;
      // A file that is there and not yet written reads as 0, which to `kill` is this whole process group.
      return pid > 0 ? [pid] : [];
    });
  return {
    dir,
    self,
    state,
    env,
    home,
    calls,
    started,
    said: () => calls().map((c) => c.said),
    versions: () =>
      (JSON.parse(readFileSync(join(dir, "standin.json"), "utf8")) as Setup).plugins.map(
        (p) => `${p.scope} ${p.version}`,
      ),
    look: (more: Partial<Look> = {}) => claudePlugin({ program: "0.18.0", env, ...more }),
  };
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
/** Waits until what is asked is so: what is ended is gone a moment after. */
const until = async (what: () => boolean, ms = 15_000) => {
  for (const stop = Date.now() + ms; Date.now() < stop; await Bun.sleep(50)) if (what()) return true;
  return what();
};
/** Ends what a test left running, should it have failed before its own end of them. */
const endAll = async (pids: number[]) => {
  for (const pid of pids.filter(alive)) process.kill(pid, "SIGKILL");
  await until(() => !pids.some(alive), 5_000);
};

const line = (text: string) => `Claude Code plugin: ${text}`;
/** What is found of the plugin in Claude Code's default folder. */
const found = (state: Plugin["state"], text: string): Plugin => ({ state, line: line(text) });
const OPEN = "A session that is already open keeps 0.17.1 until you start it again or type /reload-plugins in it.";

it("brings an older plugin to the marketplace's release with Claude Code's two commands, and nothing else", async () => {
  const m = machine({
    plugins: [
      plugin("9.9.9", { id: "other@hypha" }),
      plugin("0.17.1", { scope: "project" }),
      plugin("0.17.1"),
      plugin("0.1.0", { id: "other@elsewhere" }),
    ],
    marketplaces: [{ name: "elsewhere", source: "directory" }, HYPHAS],
  });
  expect(await m.look()).toEqual(found("updated", `updated from 0.17.1 to 0.18.0. ${OPEN}`));
  expect(m.said()).toEqual([LIST, MARKETS, REFRESH, UPDATE, LIST]);
  // The project's own install, and every other plugin, are as they were.
  expect(m.versions()).toEqual(["user 9.9.9", "project 0.17.1", "user 0.18.0", "user 0.1.0"]);
});

it("costs one list and changes nothing for a plugin that needs nothing", async () => {
  const cases: [Partial<Setup>, Partial<Look>, Plugin | null][] = [
    [{ plugins: [plugin("0.18.0")] }, {}, found("current", "0.18.0, current.")],
    // A host on a beta is ahead of every marketplace: the newest stable release is what there is to have.
    [
      { plugins: [plugin("0.18.0")] },
      { program: "0.19.0-beta.1", release: "0.18.0" },
      found("current", "0.18.0, current."),
    ],
    [
      { plugins: [plugin("0.19.0")] },
      {},
      found("left", "0.19.0, newer than this hypha-host (0.18.0), so it is left as it is."),
    ],
    [
      { plugins: [plugin("0.17.1", { enabled: false })] },
      {},
      found("left", "0.17.1, turned off in Claude Code, so it is left as it is."),
    ],
    [
      { plugins: [plugin("unknown")] },
      {},
      found("left", "its version, unknown, is no release's, so it is left as it is."),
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

it("takes only the marketplace in Hypha's own repository, however its address is written", async () => {
  const git = (url: string) => ({ name: "hypha", source: "git", url });
  const ours = [
    HYPHAS,
    { ...HYPHAS, repo: "GoonDocks-Co/Hypha" },
    git("https://github.com/goondocks-co/hypha.git"),
    git("https://github.com/goondocks-co/hypha"),
    git("HTTPS://GitHub.com/Goondocks-Co/Hypha.git"),
    git("git@github.com:goondocks-co/hypha.git"),
    git("git@github.com:goondocks-co/hypha"),
    git("ssh://git@github.com/goondocks-co/hypha.git"),
  ];
  for (const marketplace of ours) {
    const m = machine({ marketplaces: [marketplace] });
    expect([marketplace, (await m.look())!.state]).toEqual([marketplace, "updated"]);
  }
  const theirs = [
    { ...HYPHAS, repo: "someone/hypha" },
    { ...HYPHAS, repo: "goondocks-co/hypha-fork" },
    { name: "hypha", source: "url", url: "https://github.com/goondocks-co/hypha" },
    { name: "hypha", source: "directory" },
    { name: "hypha", source: "file" },
    { name: "hypha", source: "npm" },
    git("https://github.com/someone/hypha.git"),
    git("https://github.com/goondocks-co/hypha-fork.git"),
    git("https://gitlab.com/goondocks-co/hypha.git"),
    git("https://github.com.example.com/goondocks-co/hypha.git"),
    git("https://example.com/https://github.com/goondocks-co/hypha"),
    git("git@github.com:someone/hypha.git"),
  ];
  for (const marketplace of theirs) {
    const m = machine({ marketplaces: [marketplace] });
    expect([marketplace, await m.look()]).toEqual([
      marketplace,
      found("left", "0.17.1, from another marketplace than Hypha's own, so it is left as it is."),
    ]);
    expect(m.said()).toEqual([LIST, MARKETS]);
  }
  const none = machine({ marketplaces: [{ ...HYPHAS, name: "other" }] });
  expect(await none.look()).toEqual(
    found("left", "0.17.1, and Claude Code has no marketplace named hypha, so it is left as it is."),
  );
}, 30_000); // it starts some forty small programs, one after another

it("says so when the plugin ends up later than the program, as a refresh between can leave it", async () => {
  const m = machine({ lands: "0.19.0" });
  expect(await m.look()).toEqual(
    found(
      "ahead",
      "updated from 0.17.1 to 0.19.0, which is newer than this hypha-host (0.18.0). Type: hypha-host update",
    ),
  );
});

it("runs Claude Code in a new, empty folder of its own, and removes it", async () => {
  // Where Hypha keeps its own things may lie in a checkout, whose local settings Claude Code would then read.
  const m = machine();
  mkdirSync(join(m.state, ".claude"));
  writeFileSync(join(m.state, ".claude", "settings.local.json"), "{}");
  await go(m, "0.18.0");
  const used = m.calls();
  expect(used.map((c) => c.said)).toEqual([LIST, MARKETS, REFRESH, UPDATE, LIST]);
  for (const c of used) {
    expect(basename(c.cwd)).toStartWith("hypha-claude-");
    expect(c.in).toEqual([]);
    expect(existsSync(c.cwd)).toBe(false);
  }
});

it("lets nothing that Claude Code's git runs ask a question, and keeps the ssh a person chose", async () => {
  const cases: [(m: ReturnType<typeof machine>) => void, (ssh: string | undefined) => void][] = [
    [() => {}, (ssh) => expect(ssh).toStartWith("ssh -o BatchMode=yes ")],
    [(m) => void (m.env.GIT_SSH_COMMAND = "ssh -i work"), (ssh) => expect(ssh).toBe("ssh -i work")],
    [(m) => void (m.env.GIT_SSH = "/usr/local/bin/my-ssh"), (ssh) => expect(ssh).toBeUndefined()],
    [
      (m) => writeFileSync(join(m.home, ".gitconfig"), "[core]\n\tsshCommand = ssh -F other\n"),
      (ssh) => expect(ssh).toBeUndefined(),
    ],
  ];
  for (const [given, check] of cases) {
    const m = machine();
    given(m);
    expect((await m.look())!.state).toBe("updated");
    const reaching = m.calls().filter((c) => c.said === REFRESH || c.said === UPDATE);
    expect(reaching).toHaveLength(2);
    for (const c of reaching) {
      check(c.env.GIT_SSH_COMMAND);
      expect([c.env.GIT_TERMINAL_PROMPT, c.env.GCM_INTERACTIVE]).toEqual(["0", "never"]);
    }
  }
});

it("never moves the plugin past the program, or to what names no release", async () => {
  const cases: [string | null, Plugin][] = [
    [
      "v0.19.0",
      found("left", "still 0.17.1: its marketplace offers 0.19.0, which is newer than this hypha-host (0.18.0)."),
    ],
    ["v0.17.1", found("left", "0.17.1, the newest its marketplace offers.")],
    ...["main", null].map((ref): [string | null, Plugin] => [
      ref,
      found(
        "failed",
        `still 0.17.1: its marketplace does not say which release it gives, so it was not updated by itself. To update it, type: ${TYPE_UPDATE}`,
      ),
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
  expect(await m.look()).toEqual(
    found("failed", `still 0.17.1: Claude Code wants you to confirm this update. Type: ${TYPE_UPDATE}`),
  );
  expect(m.said()).toEqual([LIST, MARKETS, REFRESH, UPDATE]);
  expect(m.versions()).toEqual(["user 0.17.1"]);
  const refresh = machine({ fails: { [REFRESH]: asks } });
  expect((await refresh.look())!.line).toBe(
    line(`still 0.17.1: Claude Code wants you to confirm this. Type: ${TYPE_REFRESH}, then ${TYPE_UPDATE}`),
  );
  expect(refresh.said()).toEqual([LIST, MARKETS, REFRESH]);
  for (const c of [...m.said(), ...refresh.said()]) expect(c).not.toMatch(/ -y\b|--yes|--accept-command/);
});

it("says why a command failed, and what to type", async () => {
  const refresh = machine({ fails: { [REFRESH]: "✘ Failed to update marketplace(s): the network is down." } });
  expect(await refresh.look()).toEqual(
    found(
      "failed",
      `still 0.17.1: its marketplace could not be refreshed (Failed to update marketplace(s): the network is down). Type: ${TYPE_REFRESH}, then ${TYPE_UPDATE}`,
    ),
  );
  expect(refresh.said()).toEqual([LIST, MARKETS, REFRESH]);
  const update = machine({ fails: { [UPDATE]: '✘ Failed to update plugin "hypha@hypha": no room' } });
  expect((await update.look())!.line).toBe(
    line(
      `still 0.17.1: Claude Code could not update it (Failed to update plugin "hypha@hypha": no room). Type: ${TYPE_UPDATE}`,
    ),
  );
  // The line that says what failed, not whatever was printed after it; a word such as "confirm" alone is no
  // request for one.
  const more = machine({ fails: { [UPDATE]: "✘ Failed to update: cannot confirm the sign-in\nSee the log." } });
  expect((await more.look())!.line).toBe(
    line(
      `still 0.17.1: Claude Code could not update it (Failed to update: cannot confirm the sign-in). Type: ${TYPE_UPDATE}`,
    ),
  );
  const markets = machine({ fails: { [MARKETS]: "broken" } });
  expect((await markets.look())!.state).toBe("failed");
  expect(markets.said()).toEqual([LIST, MARKETS]);
  // A Claude Code that cannot list its plugins may not have ours at all: said, and not raised as a failure.
  const old = machine({ fails: { [LIST]: "error: unknown option '--json'" } });
  expect(await old.look()).toEqual(
    found("left", "not checked: claude plugin list --json did not work (error: unknown option '--json')."),
  );
});

it("ends a claude that does not finish, and what it started, at the time limit", async () => {
  const cases: [string, Plugin["state"], string[]][] = [
    [LIST, "left", [LIST]],
    [REFRESH, "failed", [LIST, MARKETS, REFRESH]],
    [UPDATE, "failed", [LIST, MARKETS, REFRESH, UPDATE]],
  ];
  for (const [hangs, state, said] of cases) {
    const m = machine({ hangs: [hangs] }),
      from = Date.now(),
      limit = 3000;
    try {
      const result = await m.look({
        limits: hangs === LIST ? { ask: limit, change: 20_000 } : { ask: 20_000, change: limit },
      });
      expect(result!.state).toBe(state);
      expect(result!.line).toContain("it did not finish in 3 seconds");
      expect(Date.now() - from).toBeLessThan(15_000);
      expect(m.said()).toEqual(said);
      const pids = m.started();
      expect(pids).toHaveLength(3);
      expect(await until(() => !pids.some(alive))).toBe(true);
    } finally {
      await endAll(m.started());
    }
  }
}, 60_000);

it("leaves nothing running when an updater is ended during a plugin command", async () => {
  // As `hypha-host uninstall` does: a real updater, its claude, that claude's git, and that git's ssh.
  const m = machine({ hangs: [REFRESH] }),
    file = join(m.dir, "updater.ts");
  writeFileSync(
    file,
    `import { locked } from ${JSON.stringify(join(import.meta.dir, "../src/auto.ts"))};
await locked(${JSON.stringify({ channel: "stable", current: "0.18.0", self: m.self, built: true, dir: m.state, claude: { env: m.env } }).slice(0, -1)},
  run: async () => ({ ok: true, updated: false, note: "", latest: "0.18.0" }) });`,
  );
  const updater = Bun.spawn([process.execPath, file], { stdin: "ignore", stdout: "ignore", stderr: "inherit" });
  try {
    expect(await until(() => m.started().length === 3)).toBe(true);
    const pids = m.started();
    expect(pids.map(alive)).toEqual([true, true, true]);
    expect(holder(files(m.state).lock)).toBe(updater.pid);
    expect(end({ dir: m.state, is: (pid) => pid === updater.pid })).toBe(true);
    expect(existsSync(files(m.state).lock)).toBe(false);
    await updater.exited;
    expect(await until(() => !pids.some(alive))).toBe(true);
    // Nor the folder it had made for the command, which it did not get to remove itself.
    const made = m.calls().at(-1)!.cwd;
    expect(await until(() => !existsSync(made))).toBe(true);
  } finally {
    updater.kill("SIGKILL");
    await updater.exited;
    await endAll(m.started());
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

it("looks after the default settings folder only, and shows another one nothing", async () => {
  const m = machine();
  m.env.CLAUDE_CONFIG_DIR = join(m.dir, "claude-work");
  // The same variable to Windows, which does not tell the two apart.
  m.env.Claude_Config_Dir = m.env.CLAUDE_CONFIG_DIR;
  const result = (await m.look())!;
  expect(result.state).toBe("updated");
  // Whoever started the updater, Claude Code is asked about its default folder.
  expect(m.calls()).toHaveLength(5);
  for (const c of m.calls()) expect(c.set).toEqual([]);
  // What was found is about that one: it is not said where another is in use.
  expect(lineFor(result, m.env)).toBeNull();
  expect(lineFor(result, {})).toBe(result.line);
  expect(lineFor(null, {})).toBeNull();
  // But who typed the update is told what it did, and to which.
  expect(resultFor(result, m.env)).toStartWith(`${result.line}\nThat is the plugin in Claude Code's default settings`);
  expect(resultFor(result, {})).toBe(result.line);
  expect(resultFor(null, m.env)).toBeNull();
});

it("does not ask Claude Code about a default folder that is not there, which asking would make", async () => {
  const m = machine({}, { folder: false });
  expect(await m.look()).toBeNull();
  expect(m.said()).toEqual([]);
});

it("does not call the offered version installed when it cannot be read after the update", async () => {
  for (const then of ["fails", "gone", "unversioned"] as const) {
    const m = machine({ then });
    expect([then, await m.look()]).toEqual([
      then,
      found(
        "updated",
        "the update of 0.17.1 ran, but the version now installed could not be read. To see it, type: claude plugin list",
      ),
    ]);
    expect(m.said()).toEqual([LIST, MARKETS, REFRESH, UPDATE, LIST]);
  }
});

it("changes nothing where the temporary folder lies in a checkout, however it is reached", async () => {
  const m = machine(),
    repo = join(m.dir, "repo"),
    inside = join(repo, "some", "tmp");
  mkdirSync(inside, { recursive: true });
  // A worktree's `.git` is a file.
  writeFileSync(join(repo, ".git"), "gitdir: elsewhere\n");
  const ways = [inside];
  if (!windows) {
    symlinkSync(inside, join(m.dir, "link"));
    ways.push(join(m.dir, "link"));
  }
  const names = ["TMPDIR", "TMP", "TEMP"],
    was = names.map((n) => process.env[n]);
  try {
    for (const way of ways) {
      for (const n of names) process.env[n] = way;
      expect(tmpdir()).toBe(way);
      expect(await m.look()).toEqual(
        found("left", `not checked: the temporary folder is inside the git checkout at ${realpathSync(repo)}.`),
      );
      expect(readdirSync(inside)).toEqual([]);
    }
  } finally {
    for (const [i, n] of names.entries())
      if (was[i] === undefined) delete process.env[n];
      else process.env[n] = was[i];
  }
  expect(m.said()).toEqual([]);
});
