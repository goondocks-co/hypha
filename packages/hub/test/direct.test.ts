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
};

async function fixture(fault = "") {
  const initial = crypto.randomUUID(),
    uploaded = crypto.randomUUID();
  let attempt: string = crypto.randomUUID();
  const bundle = "export default {};";
  const sha256 = Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(bundle))),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
  let latest = initial,
    active = true;
  let reads = 0;
  const changes: string[] = [];
  const readsAfterUpload: string[] = [];
  const api = "https://api.cloudflare.com/client/v4/accounts/" + target.account + "/workers/scripts/" + target.name;
  const transport = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    if (url.startsWith("https://github.com/")) {
      expect(headers.has("authorization")).toBe(false);
      expect(url.endsWith("/download/v0.17.1/hub.bundle")).toBe(true);
      return new Response(fault === "digest" ? "different" : bundle);
    }
    expect(url.startsWith(api + "/")).toBe(true);
    expect(headers.get("authorization")).toBe("Bearer " + target.token);
    // Exercise workerd's Request parser even though the API response is simulated.
    const request = new Request(input, init);
    expect(request.redirect).toBe("manual");
    if (fault === "redirect") return Response.redirect("https://example.org/", 307);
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
        latest = uploaded;
        if (fault === "expired") active = false;
        return result({ id: uploaded });
      }
      expect(path).toBe("/deployments");
      expect(JSON.parse(String(init.body)).versions).toEqual([{ version_id: uploaded, percentage: 100 }]);
      if (fault === "lost") throw new Error(target.token);
      if (fault === "refused" || fault === "unknown")
        return new Response(target.token, { status: fault === "refused" ? 403 : 503 });
      return result({ id: "deployment" });
    }
    if (staged) readsAfterUpload.push(path);
    if (path === "/deployments")
      return result({
        deployments: [
          {
            id:
              staged && fault === "race" ? "changed" : staged && fault === "lagging deployments" ? "older" : "original",
            versions: [
              {
                version_id: staged && fault === "wrong version" ? uploaded : initial,
                percentage: fault === "split" ? 80 : 100,
              },
            ],
          },
        ],
      });
    if (path === "/versions" && staged && (fault === "stale" || (fault === "lag" && !reads++)))
      return result({ items: [{ id: initial }] });
    if (path === "/versions") return result({ items: [{ id: fault === "unpublished" ? "unpublished" : latest }] });
    expect(path).toBe("/versions/" + latest);
    if (staged && (fault === "unreadable" || (fault === "propagating" && !reads++)))
      return new Response(null, { status: 404 });
    const vars = {
      HYPHA_ACCOUNT_ID: target.account,
      HYPHA_WORKER_NAME: target.name,
      HYPHA_RELEASE: staged ? release.release : from,
      AUTO_UPDATE: fault === "off" ? "off" : "on",
      ...(staged ? { HYPHA_BUILD: attempt } : {}),
    };
    return result({
      id: latest,
      resources: {
        bindings: [
          { name: "OPTIONS", type: "json", json: staged && fault === "json order" ? { b: 2, a: 1 } : { a: 1, b: 2 } },
          ...Object.entries(vars).map(([name, text]) => ({ name, type: "plain_text", text })),
          { name: "HUB", type: "durable_object_namespace", class_name: "Hub", namespace_id: "hub" },
          { name: "LINKS", type: "durable_object_namespace", class_name: "Links", namespace_id: "links" },
          { name: "UPDATE_TOKEN", type: "secret_text", ...(staged && fault === "form" ? { text: null } : {}) },
          { name: "OAUTH_KV", type: "kv_namespace", namespace_id: staged && fault === "drift" ? "changed" : "keep" },
          ...(staged && fault === "lost-secret" ? [] : [{ name: "SLACK_BOT_TOKEN", type: "secret_text" }]),
        ].sort((a, b) => (staged && fault === "form" ? a.name.localeCompare(b.name) : 0)),
      },
    });
  };
  return {
    changes,
    readsAfterUpload,
    async update() {
      let j: Journal = {};
      const store = {
        read: () => structuredClone(j),
        save: (next: Journal) => {
          j = structuredClone(next);
        },
        wake: async () => {},
      };
      await check(
        store,
        { direct: true, automatic: true, release: from },
        {
          now: () => (active ? 0 : 31 * 60000),
          discover: async () => ({ ...release, sha256 }),
          trigger: async () => "",
          healthy: async () => false,
          notify: async () => false,
          deploy: (m, id, valid, progress) => {
            attempt = id;
            return deployDirect(target, from, m, id, valid, transport as typeof fetch, progress);
          },
        },
        true,
      );
      expect(JSON.stringify(j)).not.toContain(target.token);
      expect(JSON.stringify(j)).not.toContain(target.account);
      expect(j.message).not.toContain(uploaded);
      return j;
    },
    run: () => deployDirect(target, from, { ...release, sha256 }, attempt, () => active, transport as typeof fetch),
  };
}

it.each(["ready", "propagating", "lag", "form", "json order"])(
  "stages once and promotes only the verified inactive version (%s)",
  async (state) => {
    const f = await fixture(state);
    await f.run();
    expect(f.changes).toEqual(["/versions?bindings_inherit=strict", "/deployments"]);
  },
);
it.each(["redirect", "off", "split", "unpublished", "digest", "expired", "race", "drift", "lost-secret"])(
  "does not switch traffic on %s",
  async (fault) => {
    const f = await fixture(fault);
    await expect(f.run()).rejects.toThrow();
    expect(f.changes).toEqual(
      ["expired", "race", "drift", "lost-secret"].includes(fault) ? ["/versions?bindings_inherit=strict"] : [],
    );
  },
);

it.each([
  ["unreadable", "upload", "read upload", "404"],
  ["stale", "check bindings", "check latest upload", "mismatch"],
  ["race", "check latest upload", "check deployment", "mismatch"],
  ["lagging deployments", "check latest upload", "check deployment", "mismatch"],
  ["wrong version", "check latest upload", "check deployment", "mismatch"],
  ["expired", "upload", "read upload", "expired"],
  ["drift", "read upload", "check bindings", "mismatch"],
  ["lost", "check deployment", "switch", "unknown"],
  ["unknown", "check deployment", "switch", "503"],
  ["refused", "check deployment", "switch", "403"],
] as const)("records the stop on %s", async (fault, last, step, code) => {
  const f = await fixture(fault);
  const j = await f.update();
  expect(j.message).toContain(
    step === "switch" ? (fault === "refused" ? "refused" : "unconfirmed") : "No switch requested",
  );
  expect(j.message).toContain(step);
  expect(j.message).toContain(code);
  expect(j.progress).toMatchObject({ last, step });
  if (fault === "unreadable") expect(f.readsAfterUpload).toHaveLength(3);
  if (fault === "stale") expect(f.readsAfterUpload.filter((path) => path === "/versions")).toHaveLength(3);
  expect(!!j.attempt).toBe(step === "switch" && fault !== "refused");
  expect(f.changes).toEqual(
    step === "switch" ? ["/versions?bindings_inherit=strict", "/deployments"] : ["/versions?bindings_inherit=strict"],
  );
});
