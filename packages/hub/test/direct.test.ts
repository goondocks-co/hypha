import { it, expect } from "vitest";
import { deployDirect } from "../src/updates/direct";
import { check, type Journal } from "../src/updates/manager";
import type { Release } from "../../../deploy/hub/release";

const target = { account: "a".repeat(32), name: "our-hub", token: "test-only" };
const from = "0.17.0";
const release: Release = {
  format: 1,
  release: "0.17.1",
  rollbackFrom: [from],
  sha256: "",
  compatibility_date: "2026-11-01",
  compatibility_flags: ["nodejs_compat"],
  migration: "v1",
  bindings: { HUB: "Hub", LINKS: "Links", OAUTH_KV: "kv_namespace" },
  // Both are new to the hub that runs.
  objects: ["Hub", "Links", "Bot"],
  ai: true,
};

async function fixture(fault = "") {
  let initial = crypto.randomUUID(),
    uploaded = crypto.randomUUID();
  let storedBuild = "",
    storedRelease = "",
    parts: { exports?: object; bindings: { type: string }[] } = { bindings: [] },
    next = release.release;
  let j: Journal = {};
  const notices: string[] = [];
  let attempt: string = crypto.randomUUID();
  const bundle = "export default {};";
  const sha256 = Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(bundle))),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
  let latest = initial;
  const changes: string[] = [];
  const api = "https://api.cloudflare.com/client/v4/accounts/" + target.account + "/workers/scripts/" + target.name;
  // The updater turns whatever its requests throw into a stop. An assertion that failed in here must still fail the test.
  const failed: unknown[] = [];
  const transport = (input: RequestInfo | URL, init?: RequestInit) =>
    answer(input, init).catch((error) => {
      if (error instanceof Error && error.name === "AssertionError") failed.push(error);
      throw error;
    });
  const answer = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    if (url.startsWith("https://github.com/")) {
      expect(headers.has("authorization")).toBe(false);
      expect(url.endsWith("/download/v" + next + "/hub.bundle")).toBe(true);
      return new Response(fault === "digest" ? "different" : bundle);
    }
    expect(url.startsWith(api + "/")).toBe(true);
    expect(headers.get("authorization")).toBe("Bearer " + target.token);
    // Exercise workerd's Request parser even though the API response is simulated.
    const request = new Request(input, init);
    expect(request.redirect).toBe("manual");
    const result = (result: unknown) => Response.json({ success: true, result });
    const staged = latest === uploaded;
    const path = url.slice(api.length);
    if (init?.method === "POST") {
      changes.push(path);
      if (path === "/versions?bindings_inherit=strict") {
        const form = init.body as FormData;
        const metadata = JSON.parse(String(form.get("metadata")));
        expect(await (form.get("index.js") as File).text()).toBe(bundle);
        expect(metadata.keep_bindings).toContain("secret_text");
        expect(metadata.bindings).toContainEqual({ name: "OAUTH_KV", type: "kv_namespace", namespace_id: "keep" });
        expect(metadata.bindings).toContainEqual({ name: "HYPHA_BUILD", type: "plain_text", text: attempt });
        expect(JSON.stringify(metadata)).not.toContain(target.token);
        if (fault === "failed replacement") throw new Error(target.token);
        uploaded = crypto.randomUUID();
        latest = uploaded;
        storedBuild = attempt;
        storedRelease = next;
        parts = metadata;
        return result({ id: uploaded });
      }
      expect(path).toBe("/deployments");
      expect(JSON.parse(String(init.body)).versions).toEqual([{ version_id: uploaded, percentage: 100 }]);
      return result({ id: "deployment" });
    }
    if (path === "/deployments")
      return result({
        deployments: [
          {
            id: staged && fault === "race" ? "changed" : "original",
            versions: [{ version_id: initial, percentage: 100 }],
          },
        ],
      });
    if (path === "/versions") return result({ items: [{ id: latest }] });
    const version = path.slice("/versions/".length);
    expect([initial, uploaded]).toContain(version);
    const inactive = version !== initial;
    const vars = {
      HYPHA_ACCOUNT_ID: target.account,
      HYPHA_WORKER_NAME: target.name,
      HYPHA_RELEASE: inactive ? storedRelease : from,
      AUTO_UPDATE: fault === "off" ? "off" : "on",
      ...(inactive ? { HYPHA_BUILD: storedBuild } : {}),
    };
    return result({
      id: version,
      resources: {
        script_runtime: { exports: inactive && fault !== "lost-part" ? parts.exports : undefined },
        bindings: [
          ...(inactive ? parts.bindings.filter((b) => b.type === "ai") : []),
          { name: "OPTIONS", type: "json", json: { a: 1, b: 2 } },
          ...Object.entries(vars).map(([name, text]) => ({ name, type: "plain_text", text })),
          { name: "HUB", type: "durable_object_namespace", class_name: "Hub", namespace_id: "hub" },
          { name: "LINKS", type: "durable_object_namespace", class_name: "Links", namespace_id: "links" },
          { name: "UPDATE_TOKEN", type: "secret_text" },
          { name: "OAUTH_KV", type: "kv_namespace", namespace_id: "keep" },
          ...(inactive && fault === "lost-secret" ? [] : [{ name: "SLACK_BOT_TOKEN", type: "secret_text" }]),
        ],
      },
    });
  };
  return {
    changes,
    notices,
    parts: () => parts,
    async update(state = fault, version = next) {
      next = version;
      fault = state;
      const store = {
        read: () => structuredClone(j),
        save: (next: Journal) => {
          j = structuredClone(next);
        },
        wake: async () => {},
      };
      await check(
        store,
        {
          direct: true,
          automatic: true,
          release: state === "serving" ? storedRelease : from,
          build: state === "serving" ? storedBuild : undefined,
        },
        {
          now: () => 0,
          discover: async () => ({ ...release, release: next, sha256 }),
          trigger: async () => "",
          healthy: async () => state === "serving",
          notify: async (message) => {
            notices.push(message);
            return true;
          },
          deploy: (m, id, valid, progress, prior) => {
            attempt = id;
            return deployDirect(target, from, m, id, valid, transport as typeof fetch, progress, prior);
          },
        },
        true,
      );
      if (failed.length) throw failed[0];
      if (state === "failed replacement") expect(JSON.stringify(j)).not.toContain(attempt);
      expect(JSON.stringify(j)).not.toContain(target.token);
      expect(JSON.stringify(j)).not.toContain(target.account);
      for (const value of [initial, uploaded, storedBuild].filter(Boolean)) {
        expect(JSON.stringify([j.message, ...notices])).not.toContain(value);
      }
      return j;
    },
    run: () => deployDirect(target, from, { ...release, sha256 }, attempt, () => true, transport as typeof fetch),
  };
}

const upload = "/versions?bindings_inherit=strict";
it("uploads the new version with its new parts beside the one that runs, and switches to it once it was checked", async () => {
  const f = await fixture();
  await f.run();
  expect(f.changes).toEqual([upload, "/deployments"]);
  const object = { type: "durable-object", storage: "sqlite" };
  expect(f.parts().exports).toEqual({ Hub: object, Links: object, Bot: object });
});
it.each([
  ["updates are turned off", "off", []],
  ["the bundle is not the one that was released", "digest", []],
  ["another deployment came between", "race", [upload]],
  ["a secret did not come along", "lost-secret", [upload]],
  ["a part of the release is missing", "lost-part", [upload]],
])("does not switch when %s", async (_why, fault, changes) => {
  const f = await fixture(fault);
  await expect(f.run()).rejects.toThrow();
  expect(f.changes).toEqual(changes);
});
it("tries again at the next daily check when the upload failed", async () => {
  const f = await fixture();
  const first = await f.update("failed replacement");
  expect(first.message).toContain("next daily check");
  expect(f.notices).toEqual([]);
  expect((await f.update("ready")).progress?.step).toBe("health");
  expect((await f.update("serving")).serving).toBe(release.release);
  expect(f.notices).toEqual(["Hypha updated the hub to 0.17.1."]);
  expect(f.changes).toEqual([upload, upload, "/deployments"]);
});
