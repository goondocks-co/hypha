import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { expect, it, vi } from "vitest";
import worker from "../src/index";
import { RELEASE } from "../src/release";

const hub = "https://work.my-company.test";
const signing = "synthetic-signing-value";
const credentials = {
  SLACK_SIGNING_SECRET: signing,
  SLACK_CLIENT_ID: "synthetic-client-id",
  SLACK_CLIENT_SECRET: "synthetic-client-value",
  SLACK_BOT_TOKEN: "synthetic-bot-value",
};
const workerUpdate = {
  HYPHA_ACCOUNT_ID: "a04d953ce8a2469893960858a2351fca",
  HYPHA_WORKER_NAME: "synthetic-worker-name",
  UPDATE_TOKEN: "synthetic-update-token",
};
const legacyUpdate = {
  HYPHA_ORIGIN: "https://synthetic-update-origin.test",
  DEPLOY_HOOK: "https://api.cloudflare.com/client/v4/workers/builds/deploy_hooks/synthetic-hook",
};
type SetupEnv = Env & Partial<typeof workerUpdate>;

// The per-Worker readiness implementation lands separately. Keep the real legacy check.
vi.mock(import("../src/updates/cloudflare"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    installation(bindings: SetupEnv) {
      const live = actual.installation(bindings);
      const workerReady =
        (bindings.AUTO_UPDATE ?? "on") === "on" &&
        bindings.HYPHA_ACCOUNT_ID === workerUpdate.HYPHA_ACCOUNT_ID &&
        bindings.HYPHA_WORKER_NAME === workerUpdate.HYPHA_WORKER_NAME &&
        bindings.UPDATE_TOKEN === workerUpdate.UPDATE_TOKEN;
      return { ...live, automatic: live.automatic || workerReady };
    },
  };
});

const fresh: Env = { ...env };
delete fresh.SLACK_SIGNING_SECRET;
delete fresh.SLACK_CLIENT_ID;
delete fresh.SLACK_CLIENT_SECRET;
delete fresh.SLACK_BOT_TOKEN;
const get = (path: string, bindings: Env = fresh, address = hub) =>
  worker.fetch(new Request(address + path), bindings, createExecutionContext());

const pending = "No signed Slack Events challenge has been recorded for this address yet.";

it("shows setup on an unconfigured hub and leaves the pipeline and health routes available", async () => {
  for (const path of ["/", "/setup"]) {
    const root = await get(path);
    expect(root.status).toBe(200);
    expect(root.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(root.headers.get("cache-control")).toBe("no-store");
    const html = await root.text();
    expect(html).toContain("Set up Slack");
    expect(html).toContain(pending);
    expect(html).toContain('href="/pipeline"');
  }
  expect((await get("/pipeline")).status).toBe(401);
  expect((await get("/pipeline/in")).status).toBe(503);
  expect(await (await get("/health")).json()).toEqual({ ok: true, release: RELEASE });
  expect(
    (await worker.fetch(new Request(hub + "/setup", { method: "POST" }), fresh, createExecutionContext())).status,
  ).toBe(404);
});

it("keeps setup available for partial and complete configuration and preserves an existing hub's root", async () => {
  const partial = {
    ...fresh,
    SLACK_BOT_TOKEN: credentials.SLACK_BOT_TOKEN,
    SLACK_CLIENT_ID: credentials.SLACK_CLIENT_ID,
  };
  expect((await get("/", partial)).status).toBe(200);
  for (const bindings of [
    { ...fresh, SLACK_SIGNING_SECRET: signing },
    { ...fresh, SLACK_CLIENT_ID: credentials.SLACK_CLIENT_ID, SLACK_CLIENT_SECRET: credentials.SLACK_CLIENT_SECRET },
    { ...fresh, ...credentials },
  ]) {
    const root = await get("/", bindings);
    expect(root.status).toBe(302);
    expect(root.headers.get("location")).toBe("/pipeline");
    expect(root.headers.get("cache-control")).toBe("no-store");
    const setup = await get("/setup", bindings);
    expect(setup.status).toBe(200);
    expect(setup.headers.get("cache-control")).toBe("no-store");
  }
  expect(await (await get("/setup", partial)).text()).toContain("still missing one or more Slack values");
  const full = await (
    await get("/setup", {
      ...fresh,
      ...credentials,
      OPERATORS: "UPRIVATE",
      SLACK_API: "https://private-api.example.test",
      SLASH_COMMAND: "/private-command",
    })
  ).text();
  expect(full).toContain("All four Slack values are present");
  expect(full).toContain(pending);
  expect(full).not.toMatch(/synthetic-|UPRIVATE|private-api|private-command|<input|<form/);
});

it("guides an operator through planning and applying automatic updates to the existing Worker", async () => {
  const html = await (await get("/setup")).text();
  expect(html).toContain('href="https://hypha.build/setup/#keeping-the-hub-current"');
  expect(html).toContain("<code>deploy/hub</code>");
  expect(html).toContain('{"name":"hypha-hub","automatic":true}');
  expect(html).toContain("replacing <code>hypha-hub</code> with the Worker’s name");
  expect(html).toContain("<code>CLOUDFLARE_ACCOUNT_ID</code> in your local environment");
  expect(html).toMatch(/npm run plan -- path\.json.*npm run apply -- path\.json/);
  expect(html).toContain("Cloudflare account-owned API token with Editor access limited to this Worker");
  expect(html).toContain("only as the Worker secret <code>UPDATE_TOKEN</code>");
  expect(html).toContain("<code>HYPHA_ACCOUNT_ID</code> (32 lowercase hexadecimal characters)");
  expect(html).toContain("a valid <code>HYPHA_WORKER_NAME</code>");
  expect(html).toContain("<code>AUTO_UPDATE</code> defaults to <code>on</code>");
  expect(html).toContain("Without an update token or a legacy hook, the hub sends notices only.");
  expect(html).toContain(
    "<code>DEPLOY_HOOK</code> secret with the hub’s exact HTTPS origin in <code>HYPHA_ORIGIN</code>",
  );
  expect(html).toContain("Naming someone also lets them revoke other members’ sign-ins.");
});

const missing = "Per-Worker automatic update configuration is missing or incomplete.";
const configured = "Per-Worker automatic updates are enabled. Deployment permissions still need verification.";
const off = "Automatic updates are off. The hub still checks for releases.";
const legacy = "Automatic updates are configured through a legacy Workers Builds Deploy Hook.";

it.each<[string, Partial<SetupEnv>, string]>([
  ["unconfigured", {}, missing],
  ["missing token", { ...workerUpdate, UPDATE_TOKEN: "" }, missing],
  ["invalid account", { ...workerUpdate, HYPHA_ACCOUNT_ID: "synthetic-invalid-account" }, missing],
  ["invalid Worker name", { ...workerUpdate, HYPHA_WORKER_NAME: "synthetic/invalid-worker" }, missing],
  ["configured by default", workerUpdate, configured],
  ["explicitly enabled", { ...workerUpdate, AUTO_UPDATE: "on" }, configured],
  ["disabled", { ...workerUpdate, ...legacyUpdate, AUTO_UPDATE: "off" }, off],
  ["legacy", legacyUpdate, legacy],
  ["legacy hook without an origin", { DEPLOY_HOOK: legacyUpdate.DEPLOY_HOOK }, missing],
  ["per-Worker and legacy configured", { ...workerUpdate, ...legacyUpdate }, configured],
])("shows update readiness without exposing values when %s", async (_state, configuration, status) => {
  const bindings = { ...fresh, ...credentials, ...configuration, OPERATORS: "UPRIVATE" };
  const response = await get("/setup", bindings);
  expect(response.status).toBe(200);
  const html = await response.text();
  expect(html).toContain(`${status} <a href="/updates">Check the latest status</a>`);
  for (const other of [missing, configured, off, legacy]) {
    if (other !== status) expect(html).not.toContain(other);
  }
  expect(html).not.toContain(workerUpdate.HYPHA_ACCOUNT_ID);
  expect(html).not.toMatch(/synthetic-|synthetic\/|UPRIVATE|<input|<form/);
});

const unescapeHtml = (s: string): string => s.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
function manifests(html: string) {
  const create = new URL(unescapeHtml(html.match(/href="(https:\/\/api.slack.com\/apps\?[^"]+)"/)![1]!));
  const json = unescapeHtml(html.match(/<textarea id="slack-manifest"[^>]*>([^]*?)<\/textarea>/)![1]!);
  expect(create.origin + create.pathname).toBe("https://api.slack.com/apps");
  expect(create.searchParams.get("new_app")).toBe("1");
  const first = create.searchParams.get("manifest_json")!;
  expect(unescapeHtml(html.match(/<textarea aria-label="First Slack manifest"[^>]*>([^]*?)<\/textarea>/)![1]!)).toBe(
    first,
  );
  return { first: JSON.parse(first), full: JSON.parse(json) };
}

it("offers both phases with the custom domain in every Slack URL", async () => {
  const html = await (await get("/setup?address=https://unrelated.example")).text();
  const { first, full } = manifests(html);
  const { event_subscriptions, ...remaining } = full.settings;
  expect(first).toEqual({ ...full, settings: remaining });
  expect(event_subscriptions.request_url).toBe(hub + "/slack/events");
  expect(full.settings.interactivity.request_url).toBe(hub + "/slack/interactive");
  expect(full.features.slash_commands[0].url).toBe(hub + "/slack/commands");
  expect(full.oauth_config.redirect_urls).toEqual([hub + "/oauth/slack/callback", hub + "/pipeline/callback"]);
  expect(html).not.toContain("unrelated.example");
});

it("escapes a hostile address for both HTML and JSON", async () => {
  const address = 'https://hub$&".example.test';
  const html = await (await get("/setup?copy=</textarea><script>alert(1)</script>", fresh, address)).text();
  expect(html).not.toContain("<script>");
  expect(html).not.toContain('hub$&".example.test');
  expect(html).toContain("hub$&#38;&#34;.example.test");
  const { first, full } = manifests(html);
  expect(first.features.slash_commands[0].url).toBe(address + "/slack/commands");
  expect(full.settings.event_subscriptions.request_url).toBe(address + "/slack/events");
});

it("records only an accepted signed Events challenge, for the address Slack checked", async () => {
  const bindings = { ...fresh, ...credentials };
  const challenge = JSON.stringify({ type: "url_verification", challenge: "synthetic-challenge" });
  const post = async (body: string, secret?: string, ts = String(Math.floor(Date.now() / 1000))) => {
    const headers = new Headers({ "content-type": "application/json", "x-slack-request-timestamp": ts });
    if (secret) {
      const encoder = new TextEncoder();
      const key = await crypto.subtle.importKey(
        "raw",
        encoder.encode(secret),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"],
      );
      const mac = await crypto.subtle.sign("HMAC", key, encoder.encode(`v0:${ts}:${body}`));
      const hex = [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("");
      headers.set("x-slack-signature", `v0=${hex}`);
    }
    const ctx = createExecutionContext();
    const response = await worker.fetch(
      new Request(hub + "/slack/events", { method: "POST", body, headers }),
      bindings,
      ctx,
    );
    await waitOnExecutionContext(ctx);
    return response;
  };
  expect((await post(challenge)).status).toBe(401);
  expect((await post(challenge, "wrong-secret")).status).toBe(401);
  expect((await post(challenge, signing, "1")).status).toBe(401);
  expect((await post('{"type":"url_verification"}', signing)).status).toBe(400);
  expect((await post('{"type":"event_callback"}', signing)).status).toBe(200);
  expect(await (await get("/setup", bindings)).text()).toContain(pending);

  const accepted = await post(challenge, signing);
  expect(accepted.status).toBe(200);
  expect(await accepted.text()).toBe("synthetic-challenge");
  const html = await (await get("/setup", bindings)).text();
  expect(html).toContain("Last signed Slack Events challenge received for this address");
  expect(html).not.toContain("synthetic-challenge");
  expect(await (await get("/setup", bindings, "https://hub.workers.dev")).text()).toContain(pending);
});
