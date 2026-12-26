// Keeping the Claude Code plugin current (claude-plugin.ts), against a stand-in `claude` that answers the
// four commands the program gives it and writes down every one. No test here reaches a real Claude Code:
// each names a PATH and a home of its own.
import { afterEach, expect, it } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { last, locked, standing } from "../src/auto";
import { claudePlugin, type Plugin } from "../src/claude-plugin";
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
  /** The commands that stop, and with what words. */
  fails: Record<string, string>;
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
const fs = require("node:fs"), path = require("node:path");
const dir = ${JSON.stringify(dir)};
const file = path.join(dir, "standin.json"), at = path.join(dir, "marketplace", ".claude-plugin");
const is = JSON.parse(fs.readFileSync(file, "utf8"));
const said = process.argv.slice(2).join(" ");
fs.appendFileSync(path.join(dir, "calls"), said + "\\n");
if (is.fails[said] !== undefined) {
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

/** A made-up machine: a home, Hypha's folder, and a `claude` on its PATH. */
function machine(setup: Partial<Setup> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "hypha-plugin-")),
    bin = join(dir, "bin"),
    home = join(dir, "home"),
    state = join(dir, "state"),
    self = join(dir, "hypha-host");
  made.push(dir);
  for (const d of [bin, home, state]) mkdirSync(d);
  // Claude Code's own default folder, which there is wherever anything is installed in it.
  mkdirSync(join(home, ".claude"));
  writeFileSync(self, "old host");
  writeFileSync(
    join(dir, "standin.json"),
    JSON.stringify({
      plugins: [plugin("0.17.1")],
      marketplaces: [HYPHAS],
      offers: "v0.18.0",
      fails: {},
      ...setup,
    } satisfies Setup),
  );
  // Git is what the program asks for the owner's ssh; after the stand-in, so that no real claude beside it is found.
  const path = [bin, dirname(Bun.which("git")!)];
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
  const env: Record<string, string | undefined> = {
    PATH: path.join(delimiter),
    HOME: home,
    USERPROFILE: home,
    SystemRoot: process.env.SystemRoot,
    GIT_CONFIG_NOSYSTEM: "1",
  };
  return {
    self,
    state,
    env,
    said: () => readFileSync(join(dir, "calls"), "utf8").trim().split("\n"),
    versions: () =>
      (JSON.parse(readFileSync(join(dir, "standin.json"), "utf8")) as Setup).plugins.map(
        (p) => `${p.scope} ${p.version}`,
      ),
    look: () => claudePlugin({ program: "0.18.0", env }),
  };
}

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
  expect((await m.look())!.state).toBe("updated");
  expect(m.said()).toEqual([LIST, MARKETS, REFRESH, UPDATE, LIST]);
  // The project's own install, and every other plugin, are as they were.
  expect(m.versions()).toEqual(["user 9.9.9", "project 0.17.1", "user 0.18.0", "user 0.1.0"]);
});

it("never moves the plugin past the program, or to what names no release", async () => {
  const cases: [string | null, Plugin["state"]][] = [
    ["v0.19.0", "left"],
    ["main", "failed"],
  ];
  for (const [offers, state] of cases) {
    const m = machine({ offers });
    expect((await m.look())!.state).toBe(state);
    expect(m.versions()).toEqual(["user 0.17.1"]);
  }
});

it("never makes the program's own update count as failed", async () => {
  const m = machine({ fails: { [REFRESH]: "the network is down" } });
  const run = async () => ({ ok: true, updated: true, note: "now 0.18.0", latest: "0.18.0", release: "0.18.0" });
  const at = { channel: "stable" as const, current: "0.17.1", self: m.self, built: true, dir: m.state };
  const r = await locked({ ...at, run, claude: { env: m.env } });
  expect(r).toMatchObject({ ok: true, updated: true, note: "now 0.18.0" });
  expect(last(m.state)).toMatchObject({ ok: true, updated: true, plugin: { state: "failed" } });
  expect(standing({ built: true, dir: m.state, homeDir: m.state }).failed).toBeNull();
});
