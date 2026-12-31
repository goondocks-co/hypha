import { afterAll, describe, expect, it } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaults } from "../src/config";
import { models } from "../src/models";
import { serve } from "../src/page";
import { read } from "../src/secrets";
import { desk } from "../src/cloudpage";
import { standin } from "./cloud-standin";

const secretsDir = join(mkdtempSync(join(tmpdir(), "hypha-page-")), "secrets"),
  cfg = { ...defaults(), name: "mac", hub: "https://hub.example.test" };
const cloud = standin();
let saved = 0,
  told = 0;
const server = serve(
  {
    cfg,
    models: models({}),
    cloud: desk({
      world: (tell) => ({ ...cloud.world, tell, close: () => {} }),
      missing: async () => null,
      install: async () => {},
      recordFile: cloud.world.recordFile,
    }),
    save: () => {
      saved++;
    },
    secretsDir,
    changed: () => {
      told++;
    },
    facts: async () => facts,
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
afterAll(() => (cloud.gone(), server.stop(true)));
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
    expect(JSON.parse(state).tasks).toEqual(facts.tasks);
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
    expect((await post("/api/cloud", { do: "login" }, { origin: "https://evil.example.test" })).status).toBe(403);
    expect([cfg.available, cloud.is.commands]).toEqual([false, []]);
  });

  it("changes the running host's settings, keeps them, and tells the hub", async () => {
    told = 0;
    const r = await post("/api/config", {
      available: true,
      folders: ["/code", " "],
      projects: ["acme/app"],
      lead: "codex",
      limits: { tasks: 99 },
      confine: { on: false, reach: ["registry.example.test"] },
      autoUpdate: false,
      agent: { model: "small" },
      channel: "beta",
      name: "renamed",
      hub: "https://elsewhere.example.test",
    });
    expect(await r.json()).toEqual({ ok: true });
    expect(cfg.limits).toEqual({ tasks: 16, keepDays: 7 });
    expect(cfg).toMatchObject({
      available: true,
      autoUpdate: false, // on until its box is unticked
      agent: { on: true, model: "small" },
      channel: "beta",
      folders: ["/code"],
      projects: ["acme/app"],
      lead: "codex",
      limits: { tasks: 16 },
      confine: { on: false, reach: ["registry.example.test"], read: [] },
    });
    expect([cfg.name, cfg.hub]).toEqual(["mac", "https://hub.example.test"]); // not the page's to change
    expect([saved, told]).toEqual([1, 1]);
    // A save that says nothing of a setting leaves it as it is, and only a ticked box turns the sandbox on.
    await post("/api/config", { confine: { on: "yes" } });
    expect([cfg.available, cfg.confine.on]).toEqual([true, false]);
    await post("/api/config", { confine: { on: true } });
    await post("/api/config", { confine: { reach: ["registry.example.test"] } });
    expect(cfg.confine.on).toBe(true);
    // A form that was never filled from the host's settings must not be saved over them.
    expect(await (await fetch(at + "/")).text()).toContain('<button class="go" id="save" disabled>');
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
