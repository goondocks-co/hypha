import { afterAll, describe, expect, it } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaults } from "../src/config";
import { serve } from "../src/page";
import { read } from "../src/secrets";

const secretsDir = join(mkdtempSync(join(tmpdir(), "hypha-page-")), "secrets"),
  cfg = { ...defaults(), name: "mac", hub: "https://hub.example.test" };
let saved = 0,
  told = 0;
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
    facts: async () => ({
      signedInAs: "U1",
      projects: ["acme/app", "acme/site"],
      harnesses: ["claude"],
      cannotConfine: null,
      unlisted: null,
      running: ["T-1"],
      waiting: [],
    }),
  },
  0,
);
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
      secrets: [{ name: "EXAMPLE_KEY", host: "api.example.test", projects: null }],
    });
    expect(state).not.toContain("made-up-value");
    expect(await page.text()).not.toContain("made-up-value");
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
      limits: { tasks: 99, budgetUsd: 5, answerMinutes: 10, unreachableMinutes: "x" },
      confine: { on: false, reach: ["registry.example.test"] },
      name: "renamed",
      hub: "https://elsewhere.example.test",
    });
    expect(await r.json()).toEqual({ ok: true });
    expect(cfg).toMatchObject({
      available: true,
      folders: ["/code"],
      projects: ["acme/app"],
      lead: "codex",
      limits: { tasks: 16, budgetUsd: 5, answerMinutes: 10, unreachableMinutes: 15 },
      confine: { on: false, reach: ["registry.example.test"], read: [] },
    });
    expect([cfg.name, cfg.hub]).toEqual(["mac", "https://hub.example.test"]); // not the page's to change
    expect([saved, told]).toEqual([1, 1]);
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
