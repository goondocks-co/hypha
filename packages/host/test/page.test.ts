import { afterAll, describe, expect, it } from "bun:test";
import { mkdtempSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { defaults } from "../src/config";
import { serve } from "../src/page";
import { read } from "../src/secrets";

const secretsDir = join(mkdtempSync(join(tmpdir(), "hypha-page-")), "secrets"),
  cfg = { ...defaults(), name: "mac", hub: "https://hub.example.test" };
let saved = 0,
  told = 0,
  broken = false;
const server = serve(
  {
    cfg,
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
  signedInAs: "U1",
  projects: ["acme/app", "acme/site"],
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
  newer: null,
  hub: "0.5.0",
  hubOld: null,
  running: ["T-1"],
  waiting: [],
  parked: [],
  tasks: [
    {
      task: "T-1",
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
      signedInAs: "U1",
      running: ["T-1"],
      projects: ["acme/app", "acme/site"],
      unread: [{ folder: "/code/notes.txt", why: "it is a file, not a folder" }],
      secrets: [{ name: "EXAMPLE_KEY", host: "api.example.test", projects: null }],
    });
    expect(state).not.toContain("made-up-value");
    const shown = await page.text();
    expect(shown).not.toContain("made-up-value");
    // Tasks that wait for an answer or for other tasks are listed apart from those running, and the setting says why.
    expect(JSON.parse(state)).toMatchObject({ waiting: [], parked: [] });
    expect(shown).toContain('". Parked, waiting for an answer or for other tasks: " + state.parked.join(", ")');
    expect(shown).toContain("waits for the answer as long as it takes");
    expect(shown).not.toContain("Minutes a question waits");
    // And each task says what leads it, on which account, in which session and where: enough to take it up by hand.
    expect(shown).toContain('(t.account ? " on its " + t.account + " account" : "")');
    expect(JSON.parse(state).tasks).toEqual(facts.tasks);
    expect(shown).toContain('". To take it up by hand: " + t.byHand + " in that folder."');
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
      channel: "stable", // the update command's to set, not the page's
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
    expect(page).toContain(
      '<input type="checkbox" id="confine"> Confine my own tasks too. Unticked, a task of mine runs as I do',
    );
    expect(page).not.toContain('id="share"');
    expect(page).toContain('<div class="warn" id="unpushed"></div>');
    // And what else the machine cannot do now: run git at all, and open a pull request as its owner.
    expect(page).toContain('<div class="warn" id="nopr"></div>');
    expect(page).toContain("state.noGit ?");
    expect(page).toContain("state.noPullRequest ?");
    expect(page).toContain('<input type="checkbox" id="auto"> <span>Keep hypha-host current by itself.');
    expect(page).toContain('autoUpdate: $("auto").checked');
    // A warning's red has a lighter one for a dark window: the one colour was 2.9 to 1 there.
    expect(page).toContain("@media (prefers-color-scheme:dark){:root{--warn:#f08a80}}");
    expect(page).toContain(".warn{color:var(--warn)}");
    // The hub's release beside its address, and what an older hub means in the line for what needs a person.
    expect(page).toContain('(state.hub ? " (Hypha " + state.hub + ")" : "")');
    expect(page).toContain(", state.unlisted, state.hubOld, ");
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
    expect(page).toContain('<label>Accounts my own tasks run on</label><div id="accounts"></div>');
    expect(page).toContain('for (const b of $("accounts").querySelectorAll("input"))');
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
    expect(html).toContain('<button class="main" id="save" disabled>');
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
