import { header, menu, frame } from "@hypha/ui";
import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { defaults } from "../src/config";
import { harnessFacts } from "../src/drivers";
import { models } from "../src/models";
import { serve } from "../src/page";
import { read } from "../src/secrets";
import { windows } from "./shell";
import { remove } from "./standin";

const secretsDir = join(mkdtempSync(join(tmpdir(), "hypha-page-")), "secrets"),
  cfg = { ...defaults(), name: "mac", hub: "https://hub.example.test" };
let saved = 0,
  told = 0,
  broken = false;
const server = serve(
  {
    cfg,
    models: models({}),
    save: () => {
      saved++;
    },
    secretsDir,
    changed: () => {
      told++;
    },
    facts: async () => {
      if (broken) throw new Error("made-up failure");
      return facts;
    },
  },
  0,
);
const facts = {
  displayName: null,
  projects: ["acme/app", "acme/site"],
  folders: [
    { folder: "/code", projects: 2 },
    { folder: "/code/notes.txt", why: "it is a file, not a folder" },
  ],
  harnessDetails: { claude: { product: "Claude Code", path: "/bin/claude", canConfine: true, reportsCost: true } },
  harnessVersions: { claude: "2.1.339" },
  waitingTasks: [{ task: "T-2", project: "acme/site", ask: "Update the site." }],
  unread: [{ folder: "/code/notes.txt", why: "it is a file, not a folder" }],
  harnesses: ["claude"],
  accounts: [
    { harness: "claude", name: "default", key: "default", folder: null, ticked: true, signedIn: true },
    {
      harness: "claude",
      name: "work",
      key: "/Users/pat/.claude-work",
      folder: "~/.claude-work",
      ticked: false,
      signedIn: true,
    },
  ],
  unfit: [{ harness: "codex", why: "made-up reason" }],
  wide: [{ harness: "claude", why: "made-up reason it is not narrowed" }],
  noGit: null,
  unreached: [{ project: "acme/app", why: "made-up last line" }],
  unpushed: [{ project: "acme/site", why: "made-up refusal" }],
  noPullRequest: "made-up reason gh cannot be used",
  cannotConfine: null,
  unlisted: null,
  version: "0.1.0",
  updates: "Updates: automatic, on the stable channel, looked for at most once a day. Not looked for yet.",
  updateFailed: null,
  plugin: null,
  newer: null,
  hub: "0.5.0",
  hubOld: null,
  running: ["T-1"],
  waiting: ["T-2"],
  parked: [],
  tasks: [
    {
      task: "T-1",
      project: "acme/app",
      ask: "Update the app.",
      parked: false,
      harness: "claude",
      account: "work",
      session: "0b1c-made-up",
      dir: "/state/tasks/T-1/work",
      byHand: 'CLAUDE_CONFIG_DIR="/home/pat/.claude-work" claude --resume 0b1c-made-up',
    },
  ],
};
afterAll(() => server.stop(true));
const at = `http://127.0.0.1:${server.port}`;
const post = (path: string, body: unknown, headers: Record<string, string> = {}, method = "POST") =>
  fetch(at + path, {
    method,
    body: JSON.stringify(body),
    headers: { "content-type": "application/json", origin: at, ...headers },
  });

describe("the host's own page", () => {
  it("shows what the host is doing and takes, and never a secret's value", async () => {
    await post("/api/secrets", {
      name: "EXAMPLE_KEY",
      host: "api.example.test",
      value: "made-up-value",
      projects: "",
      only: "",
    });
    const page = await fetch(at + "/"),
      state = await (await fetch(at + "/api/state")).text();
    expect(page.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(JSON.parse(state)).toMatchObject({
      displayName: null,
      running: ["T-1"],
      projects: ["acme/app", "acme/site"],
      unread: [{ folder: "/code/notes.txt", why: "it is a file, not a folder" }],
      secrets: [{ name: "EXAMPLE_KEY", host: "api.example.test", projects: null }],
    });
    expect(state).not.toContain("made-up-value");
    const shown = await page.text();
    expect(shown).not.toContain("made-up-value");
    const navigation = menu(
      [
        { label: "Overview", href: "#overview", path: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z", count: 0 },
        { label: "Harnesses", href: "#harnesses", path: "M3 4h18v16H3zM6 8l4 4-4 4M12 16h6", count: 0 },
        { label: "Projects", href: "#projects", path: "M2 5h8l2 3h10v12H2z", count: 0 },
        { label: "Sandbox", href: "#sandbox", path: "M12 2l9 4v6q0 6-9 10-9-4-9-10V6zM8 12l3 3 5-6" },
        { label: "General", href: "#general", path: "M3 7h4m4 0h10M3 17h10m4 0h4M7 4h4v6H7zM13 14h4v6h-4z" },
      ],
      "Settings",
    );
    const shell = frame(header("This host", "", '<span class="end" id="pill"></span>'), navigation, "");
    expect(shown).toContain(shell.split("</main>")[0]!);
    expect(shown).not.toContain("max-width:1180px");
    // Tasks that wait for an answer or for other tasks are listed apart from those running, and the setting says why.
    expect(JSON.parse(state)).toMatchObject({
      waiting: ["T-2"],
      parked: [],
      waitingTasks: facts.waitingTasks,
      folders: facts.folders,
      harnessDetails: facts.harnessDetails,
      harnessVersions: facts.harnessVersions,
    });
    for (const label of ["Overview", "Harnesses", "Projects", "Sandbox", "General", "Parked", "Waiting", "Working"])
      expect(shown).toContain(label);
    expect(shown).toContain("A task waiting for an answer gives up its place");
    expect(shown).not.toContain("Minutes a question waits");
    // And each task says what leads it, on which account, in which session and where: enough to take it up by hand.
    expect(shown).toContain("t.account");
    expect(JSON.parse(state).tasks).toEqual(facts.tasks);
    expect(shown).toContain("t.byHand");
    // The script finds each element by its id, the first of that name: no two may share one.
    const ids = [...shown.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
  });

  it("is for this machine's own browser on this page only", async () => {
    expect((await fetch(at + "/api/state", { headers: { host: "evil.example.test" } })).status).toBe(403); // a name that points here
    expect((await post("/api/config", { available: true }, { origin: "https://evil.example.test" })).status).toBe(403); // another site's script
    expect(
      (
        await fetch(at + "/api/config", {
          method: "POST",
          body: "available=true",
          headers: { origin: at, "content-type": "application/x-www-form-urlencoded" },
        })
      ).status,
    ).toBe(403); // a plain form
    expect(
      (await fetch(at + "/api/config", { method: "POST", body: "{}", headers: { "content-type": "application/json" } }))
        .status,
    ).toBe(403); // no origin
    expect(cfg.available).toBe(false);
  });

  it("changes the running host's settings, keeps them, and tells the hub", async () => {
    const r = await post("/api/config", {
      available: true,
      folders: ["/code", " "],
      projects: ["acme/app"],
      lead: "codex",
      // A page from before sends a sum of dollars to stop a lead at, and minutes a question waited and work
      // went on without the hub: none is a setting now.
      limits: { tasks: 99, budgetUsd: 5, answerMinutes: 10, unreachableMinutes: 20 },
      pullRequests: true, // once a setting; a key kept for the project's API is the permission
      confine: { on: false, reach: ["registry.example.test"] },
      autoUpdate: false,
      channel: "beta",
      name: "renamed",
      hub: "https://elsewhere.example.test",
      share: false, // once a setting; nothing is made of it
    });
    expect(await r.json()).toEqual({ ok: true });
    expect(cfg).not.toHaveProperty("share");
    expect(cfg).not.toHaveProperty("pullRequests");
    expect(cfg.limits).toEqual({ tasks: 16, keepDays: 7 });
    expect(cfg).toMatchObject({
      available: true,
      autoUpdate: false, // on until its box is unticked
      channel: "beta",
      folders: ["/code"],
      projects: ["acme/app"],
      lead: "codex",
      limits: { tasks: 16 },
      confine: { on: false, reach: ["registry.example.test"], read: [] },
    });
    expect([cfg.name, cfg.hub]).toEqual(["mac", "https://hub.example.test"]); // not the page's to change
    expect([saved, told]).toEqual([1, 1]);
    // Anything but a ticked box is off; a save that says nothing of it leaves it as it is.
    await post("/api/config", { autoUpdate: true });
    expect(cfg.autoUpdate).toBe(true);
    await post("/api/config", { available: true });
    expect(cfg.autoUpdate).toBe(true);
    // Confining the owner's own tasks is theirs to choose: only a ticked box turns it on.
    await post("/api/config", { confine: { on: "yes" } });
    expect(cfg.confine.on).toBe(false);
    await post("/api/config", { confine: { on: true } });
    expect(cfg.confine.on).toBe(true);
    await post("/api/config", { confine: { reach: ["registry.example.test"] } });
    expect(cfg.confine.on).toBe(true);
    await post("/api/config", { confine: { on: false } });
    const page = await (await fetch(at + "/")).text();
    expect(page).toContain("Sandbox my own tasks too");
    expect(page).not.toContain('id="share"');
    for (const key of ["unpushed", "noGit", "noPullRequest", "hub", "unlisted", "hubOld", "autoUpdate"])
      expect(page).toContain(key);
    expect(page).toContain("Keep hypha-host current by itself");
    expect(page).toContain("prefers-color-scheme:light");
    expect(page).toContain(".warn{color:var(--amber)}");
    await post("/api/config", { limits: { keepDays: 0 }, channel: "stable" });
    await post("/api/config", { limits: { keepDays: -1 }, channel: "nightly" });
    expect(cfg).toMatchObject({ channel: "stable", limits: { keepDays: 0, tasks: 16 } });
  });

  it("lists each harness's accounts and keeps which of them the owner ticked, a harness at a time", async () => {
    const state = (await (await fetch(at + "/api/state")).json()) as typeof facts;
    expect(state.accounts.map((a) => [a.harness, a.name, a.folder, a.ticked])).toEqual([
      ["claude", "default", null, true],
      ["claude", "work", "~/.claude-work", false],
    ]);
    expect(cfg.accounts).toEqual({});
    await post("/api/config", { accounts: { claude: ["default", "~/.claude-work", "~/.claude-work"] } });
    expect(cfg.accounts).toEqual({ claude: ["default", join(homedir(), ".claude-work")] });
    // A save that says nothing of a harness leaves what was kept for it; one with none ticked keeps none.
    await post("/api/config", { accounts: { codex: [] } });
    expect(cfg.accounts).toEqual({ claude: ["default", join(homedir(), ".claude-work")], codex: [] });
    await post("/api/config", { accounts: ["claude"] });
    await post("/api/config", { available: true });
    expect(cfg.accounts.claude).toHaveLength(2);
    const page = await (await fetch(at + "/")).text();
    expect(page).toContain("Accounts");
    expect(page).toContain("input[data-harness]");
    cfg.accounts = {};
  });

  it("keeps a folder written with ~ as the one under the person's home, for the running host too", async () => {
    await post("/api/config", {
      folders: ["~/code", "~", "/srv/code"],
      confine: { read: ["~/docs"], reach: ["~.example.test"] },
    });
    expect(cfg.folders).toEqual([join(homedir(), "code"), homedir(), "/srv/code"]);
    expect(cfg.confine).toMatchObject({ read: [join(homedir(), "docs")], reach: ["~.example.test"] });
  });

  it("says why when it cannot say what the host is doing, and its Save starts shut", async () => {
    broken = true;
    const r = await fetch(at + "/api/state");
    broken = false;
    expect(r.status).toBe(500);
    expect(await r.json()).toEqual({ ok: false, message: "made-up failure" });
    // A form that was never filled from the host's settings must not be saved over them.
    const html = await (await fetch(at + "/")).text();
    expect(html).toContain('<button class="go" id="save" disabled>');
    const script = html.slice(html.indexOf("<script>") + 8, html.indexOf("</script>"));
    expect(script).toContain('$("save").disabled = false');
    expect(() => new Function(script)).not.toThrow(); // it is written inside a string here: this reads it as a browser would
  });

  it("keeps a secret that makes sense, refuses one that does not, and removes one", async () => {
    expect((await post("/api/secrets", { name: "bad name", host: "api.example.test", value: "x" })).status).toBe(400);
    expect(
      (
        await post("/api/secrets", {
          name: "PR_TOKEN",
          host: "API.example.test",
          value: "made-up-token",
          projects: "acme/app, acme/site",
          only: "pr",
        })
      ).status,
    ).toBe(200);
    const kept = read(secretsDir).find((s) => s.name === "PR_TOKEN")!;
    expect(kept).toMatchObject({ host: "api.example.test", projects: ["acme/app", "acme/site"] });
    expect(kept.only).toContain("POST /repos/{project}/pulls once");
    expect(
      await (
        await post("/api/secrets", { name: "PR_TOKEN", projects: ["acme/app", "acme/site"] }, {}, "DELETE")
      ).json(),
    ).toEqual({ ok: true });
    expect(read(secretsDir).map((s) => s.name)).toEqual(["EXAMPLE_KEY"]);
  });
});

const modelPages: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of modelPages.splice(0)) await close();
});

function modelPage(ms = 15_000) {
  const dir = mkdtempSync(join(tmpdir(), "hypha-model-page-")),
    log = join(dir, "starts"),
    savedFile = join(dir, "host.json"),
    config = defaults();
  let time = 0,
    changes = 0;
  const env = {
    PATH: dir,
    HOME: dir,
    TERM: "dumb",
    CODEX_HOME: join(dir, "other-account"),
    STARTS: log,
    ...(windows && process.env.SystemRoot && { SystemRoot: process.env.SystemRoot }),
  };
  // The Windows resolver reads the npm shim and starts its interpreter directly. Use the test's own Bun
  // beside the shim so the fixture also works on a machine that has Bun without Node.
  if (windows) copyFileSync(process.execPath, join(dir, "node.exe"));
  function standIn(name: string, script: string) {
    const file = `${name}.cjs`;
    writeFileSync(join(dir, file), script);
    if (windows) writeFileSync(join(dir, `${name}.cmd`), `"%_prog%"  "%dp0%\\${file}" %*\r\n`);
    else
      writeFileSync(join(dir, name), `#!/bin/sh\nexec "${process.execPath}" "${join(dir, file)}" "$@"\n`, {
        mode: 0o755,
      });
  }
  function codex(reply: string, signedIn = true) {
    // Both commands have to use the same environment and the unnamed account.
    standIn(
      "codex",
      `
if (process.env.CODEX_HOME || process.env.TERM !== "dumb") process.exit(99);
switch (process.argv.slice(2).join(" ")) {
  case "login status": process.exit(${signedIn ? 0 : 1});
  case "debug models":
    require("node:fs").appendFileSync(process.env.STARTS, "codex\\n");
    ${reply}
    break;
  default: process.exit(98);
}
`,
    );
  }
  standIn(
    "claude",
    `
switch (process.argv.slice(2).join(" ")) {
  case "auth status": process.exit(0);
  case "--help": console.log("  --model <model>  an alias for the latest model (e.g. 'sonnet')"); break;
  default: process.exit(98);
}
`,
  );
  const good = () =>
    codex('console.log(JSON.stringify({ models: [{ slug: "example" }, { slug: "hidden", visibility: "hide" }] }));');
  good();
  const server = serve(
    {
      cfg: config,
      save: (c) => writeFileSync(savedFile, JSON.stringify(c)),
      secretsDir: join(dir, "secrets"),
      models: models(env, ms, () => time),
      changed: () => changes++,
      facts: async () => ({ ...facts, ...harnessFacts(env.PATH, (h) => (h === "codex" ? "1.2.3" : null)) }),
    },
    0,
  );
  modelPages.push(async () => {
    server.stop(true);
    await remove(dir);
  });
  const at = `http://127.0.0.1:${server.port}`;
  return {
    commandPath: (name: string) => join(dir, windows ? `${name}.cmd` : name),
    config,
    changes: () => changes,
    good,
    standIn,
    codex,
    after: (ms: number) => (time += ms),
    starts: () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []),
    disk: () => readFileSync(savedFile, "utf8"),
    get: (harness: string, headers?: Record<string, string>) =>
      fetch(`${at}/api/models?harness=${encodeURIComponent(harness)}`, headers && { headers }),
    state: () => fetch(at + "/api/state").then((r) => r.json()),
    save: (models?: Record<string, string>, efforts?: Record<string, string>) =>
      fetch(at + "/api/config", {
        method: "POST",
        headers: { origin: at, "content-type": "application/json" },
        body: JSON.stringify({ models, efforts }),
      }),
  };
}

describe("model discovery on the host's own page", () => {
  it("reads shared levels and keeps the models when help fails", async () => {
    const m = modelPage();
    m.standIn(
      "claude",
      `if(process.argv.includes("--help")) console.log("--model <name> alias ('sonnet')\\n--effort <level> (low, high)")`,
    );
    expect(await (await m.get("claude")).json()).toMatchObject({ ids: ["sonnet"], efforts: ["low", "high"] });
    m.standIn("opencode", 'console.log("provider/name")');
    expect(await (await m.get("opencode")).json()).toEqual({
      ok: true,
      asked: "opencode models",
      ids: ["provider/name"],
      open: true,
    });
    m.standIn(
      "kiro-cli",
      `if(process.argv.includes("--help"))process.exit(1);
    if(process.argv.includes("--list-models"))console.log(JSON.stringify({models:[{model_id:"first"}]}))`,
    );
    expect(await (await m.get("kiro")).json()).toEqual({
      ok: true,
      asked: "kiro-cli chat --list-models --format json",
      ids: ["first"],
      open: false,
    });
    m.after(600001);
    m.standIn(
      "kiro-cli",
      `if(process.argv.includes("--help"))console.log("--effort <level> (e.g. low, high)");
    if(process.argv.includes("--list-models"))console.log(JSON.stringify({models:[{model_id:"first"}]}))`,
    );
    expect((await (await m.get("kiro")).json()).efforts).toEqual(["low", "high"]);
    expect((await m.save(undefined, { kiro: "auto" })).status).toBe(400);
  });
  it("accepts a typed level for a harness that lists none unless the model carries one", async () => {
    const m = modelPage();
    m.standIn("grok", 'if(process.argv.includes("models"))console.log("  - example")');
    expect(await (await m.get("grok")).json()).toEqual({
      ok: true,
      asked: "grok models",
      open: true,
      ids: ["example"],
    });
    expect((await m.state()).effortOptions.grok.typed).toBeTrue();
    expect((await m.save(undefined, { grok: " high " })).ok).toBeTrue();
    expect(JSON.parse(m.disk()).efforts).toEqual({ grok: "high" });
    const before = m.disk();
    const refused = await m.save({ grok: "example-high" });
    expect(refused.status).toBe(400);
    expect((await refused.json()).message).toContain("example-high does not take high");
    expect(m.disk()).toBe(before);
  });
  it("checks effort against the pending or saved model before writing any settings", async () => {
    const m = modelPage(),
      before = structuredClone(m.config);
    m.codex(
      'console.log(JSON.stringify([{slug:"a",supported_reasoning_levels:["low"]},{id:"b",supported_reasoning_levels:[{effort:"high"}]},{slug:"hidden",visibility:"hide",supported_reasoning_levels:["max"]}]))',
    );
    expect(await (await m.get("codex")).json()).toMatchObject({
      ids: ["a", "b"],
      efforts: { a: ["low"], b: ["high"] },
    });
    expect(m.starts()).toEqual(["codex"]);
    expect((await m.save(undefined, { codex: " high " })).ok).toBeTrue();
    expect(JSON.parse(m.disk())).toEqual({ ...before, efforts: { codex: "high" } });
    const disk = m.disk();
    for (const patch of [{ codex: "low", unknown: "high" }, { codex: "max" }])
      expect((await m.save(undefined, patch)).status).toBe(400);
    expect((await m.save({ codex: "a" })).status).toBe(400);
    expect((await m.save({ codex: "a" }, { codex: "high" })).status).toBe(400);
    expect(m.disk()).toBe(disk);
    expect((await m.save({ codex: "a" }, { codex: "low" })).ok).toBeTrue();
    const saved = m.disk();
    expect((await m.save(undefined, { codex: "high" })).status).toBe(400);
    expect(m.disk()).toBe(saved);
    expect((await m.save(undefined, { codex: " " })).ok).toBeTrue();
    expect(JSON.parse(m.disk()).efforts).toEqual({});
    m.after(600001);
    expect((await m.save(undefined, { codex: "new" })).ok).toBeTrue();
    expect(JSON.parse(m.disk()).efforts).toEqual({ codex: "new" });
    expect((await m.save({ grok: "example-high-fast" }, { grok: "low" })).status).toBe(400);
  });
  it("asks on demand, coalesces concurrent requests, and keeps a list for ten minutes", async () => {
    const m = modelPage();
    const state = await m.state();
    expect(state).toMatchObject({
      harnessDetails: {
        claude: { product: "Claude Code", canConfine: true, reportsCost: true },
        codex: { product: "Codex", canConfine: true, reportsCost: false },
      },
      harnessVersions: { codex: "1.2.3" },
    });
    for (const name of ["claude", "codex"])
      expect(realpathSync(state.harnessDetails[name].path)).toBe(realpathSync(m.commandPath(name)));
    expect(m.starts()).toEqual([]);
    const expected = { ok: true, asked: "codex debug models", open: false, ids: ["example"] };
    expect(await Promise.all([m.get("codex").then((r) => r.json()), m.get("codex").then((r) => r.json())])).toEqual([
      expected,
      expected,
    ]);
    m.after(599_999);
    expect(await (await m.get("codex")).json()).toEqual(expected);
    expect(m.starts()).toEqual(["codex"]);
    m.after(1);
    expect(await (await m.get("codex")).json()).toEqual(expected);
    expect(m.starts()).toEqual(["codex", "codex"]);
  });

  it("checks the default account and skips the list when it is signed out", async () => {
    const m = modelPage();
    m.codex("process.exit(99);", false);
    expect(await (await m.get("codex")).json()).toEqual({
      ok: false,
      asked: "codex debug models",
      message: "Sign in to Codex's default account and try again.",
    });
    expect(m.starts()).toEqual([]);
    m.good();
    expect(await (await m.get("codex")).json()).toMatchObject({ ok: true });
  });

  it("reports a command failure without its diagnostics and retries on the next read", async () => {
    const m = modelPage();
    m.codex('console.log("made-up-stdout-key"); console.error("made-up-stderr-key"); process.exit(7);');
    expect(await (await m.get("codex")).json()).toEqual({
      ok: false,
      asked: "codex debug models",
      message: "The model list command failed with exit code 7.",
    });
    m.good();
    expect(await (await m.get("codex")).json()).toMatchObject({ ok: true, ids: ["example"] });
    expect(m.starts()).toEqual(["codex", "codex"]);
  });

  it("ends a model command that hangs past the limit", async () => {
    const m = modelPage(1_500);
    m.codex("setTimeout(() => {}, 30_000);");
    expect(await (await m.get("codex")).json()).toEqual({
      ok: false,
      asked: "codex debug models",
      message: "The model list command did not answer within 1.5 seconds.",
    });
    expect(m.starts()).toEqual(["codex"]);
  });

  it("keeps the host guard and refuses unknown or missing harnesses without starting them", async () => {
    const m = modelPage();
    expect((await m.get("codex", { host: "evil.example.test" })).status).toBe(403);
    for (const bad of ["constructor", "codex; echo wrong", ""]) {
      expect(await (await m.get(bad)).json()).toEqual({
        ok: false,
        asked: "",
        message: "Choose a harness this host knows.",
      });
    }
    expect(await (await m.get("kiro")).json()).toEqual({
      ok: false,
      asked: "kiro-cli chat --list-models --format json",
      message: "Kiro is not installed. Install it and try again.",
    });
    expect(m.starts()).toEqual([]);
  });

  it("refuses only an unlisted non-empty name on a fresh closed list, before changing memory or disk", async () => {
    const m = modelPage();
    expect(await (await m.save({ codex: "unlisted-before-read" })).json()).toEqual({ ok: true });
    expect(m.starts()).toEqual([]);
    await m.get("codex");
    expect(await (await m.save({ codex: "example" })).json()).toEqual({ ok: true });
    expect(JSON.parse(m.disk()).models).toEqual({ codex: "example" });
    const kept = m.disk();
    const refused = await m.save({ claude: "otherwise-valid", codex: "unlisted" });
    expect(refused.status).toBe(400);
    expect(await refused.json()).toEqual({ ok: false, message: "Codex lists no model named unlisted." });
    expect(m.disk()).toBe(kept);
    expect(m.config.models).toEqual({ codex: "example" });
    expect(m.changes()).toBe(2);
    expect(await (await m.get("claude")).json()).toMatchObject({ ok: true, open: true, ids: ["sonnet"] });
    expect(await (await m.save({ claude: "full-name" })).json()).toEqual({ ok: true });
    expect(JSON.parse(m.disk()).models).toEqual({ claude: "full-name", codex: "example" });
    m.after(600_000);
    expect(await (await m.save({ codex: "unlisted-after-expiry" })).json()).toEqual({ ok: true });
    expect(JSON.parse(m.disk()).models).toEqual({ claude: "full-name", codex: "unlisted-after-expiry" });
    expect(m.starts()).toEqual(["codex"]);
  });

  it("trims an override before saving and removes it for an empty or whitespace-only name", async () => {
    const m = modelPage();
    expect(await (await m.save({ claude: "other-model" })).json()).toEqual({ ok: true });
    await m.get("codex");
    for (const empty of ["", " \t "]) {
      expect(await (await m.save({ codex: " example " })).json()).toEqual({ ok: true });
      expect(JSON.parse(m.disk()).models).toEqual({ claude: "other-model", codex: "example" });
      expect(await (await m.save({ codex: empty })).json()).toEqual({ ok: true });
      expect(JSON.parse(m.disk()).models).toEqual({ claude: "other-model" });
    }
  });

  it("uses the product name when a closed list refuses a model", async () => {
    const d = serve(
      {
        cfg: defaults(),
        facts: async () => facts,
        save() {},
        changed() {},
        secretsDir,
        models: { ...models({}), known: () => ({ ok: true, asked: "example", open: false, ids: ["one"] }) },
      },
      0,
    );
    try {
      const origin = "http://127.0.0.1:" + d.port;
      const r = await fetch(origin + "/api/config", {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify({ models: { opencode: "two" } }),
      });
      expect(r.status).toBe(400);
      expect(await r.json()).toEqual({ ok: false, message: "OpenCode lists no model named two." });
    } finally {
      d.stop(true);
    }
  });

  it("refuses unknown harness ids without writing any of the submitted model changes", async () => {
    const m = modelPage();
    expect(await (await m.save({ codex: "example" })).json()).toEqual({ ok: true });
    const kept = m.disk();
    for (const harness of ["unknown", "constructor"]) {
      const refused = await m.save({ codex: "otherwise-valid", [harness]: "other" });
      expect(refused.status).toBe(400);
      expect(await refused.json()).toEqual({
        ok: false,
        message: "Choose a harness this host supports before saving its model.",
      });
      expect(m.disk()).toBe(kept);
      expect(m.config.models).toEqual({ codex: "example" });
      expect(m.changes()).toBe(1);
    }
  });
});
