import { it, expect } from "vitest";
import { deployDirect } from "../src/updates/direct";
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
    uploaded = crypto.randomUUID(),
    attempt = crypto.randomUUID();
  const bundle = "export default {};";
  const sha256 = Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(bundle))),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
  let latest = initial,
    active = true;
  let reads = 0;
  const changes: string[] = [];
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
      return result({ id: "deployment" });
    }
    if (path === "/deployments")
      return result({
        deployments: [
          {
            id: staged && fault === "race" ? "changed" : "original",
            versions: [{ version_id: initial, percentage: fault === "split" ? 80 : 100 }],
          },
        ],
      });
    if (path === "/versions") return result({ items: [{ id: fault === "unpublished" ? "unpublished" : latest }] });
    expect(path).toBe("/versions/" + latest);
    if (staged && fault === "propagating" && !reads++) return new Response(null, { status: 404 });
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
          ...Object.entries(vars).map(([name, text]) => ({ name, type: "plain_text", text })),
          { name: "HUB", type: "durable_object_namespace", class_name: "Hub", namespace_id: "hub" },
          { name: "LINKS", type: "durable_object_namespace", class_name: "Links", namespace_id: "links" },
          { name: "UPDATE_TOKEN", type: "secret_text" },
          { name: "OAUTH_KV", type: "kv_namespace", namespace_id: staged && fault === "drift" ? "changed" : "keep" },
          ...(staged && fault === "lost-secret" ? [] : [{ name: "SLACK_BOT_TOKEN", type: "secret_text" }]),
        ],
      },
    });
  };
  return {
    changes,
    run: () => deployDirect(target, from, { ...release, sha256 }, attempt, () => active, transport as typeof fetch),
  };
}

it.each(["ready", "propagating"])("stages once and promotes only the verified inactive version (%s)", async (state) => {
  const f = await fixture(state);
  await f.run();
  expect(f.changes).toEqual(["/versions?bindings_inherit=strict", "/deployments"]);
});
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
