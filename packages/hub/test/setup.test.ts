import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { expect, it } from "vitest";
import worker from "../src/index";

const hub = "https://work.my-company.test";
const signing = "synthetic-signing-value";
const credentials = {
  SLACK_SIGNING_SECRET: signing,
  SLACK_CLIENT_ID: "synthetic-client-id",
  SLACK_CLIENT_SECRET: "synthetic-client-value",
  SLACK_BOT_TOKEN: "synthetic-bot-value",
};
const fresh: Env = { ...env };
delete fresh.SLACK_SIGNING_SECRET;
delete fresh.SLACK_CLIENT_ID;
delete fresh.SLACK_CLIENT_SECRET;
delete fresh.SLACK_BOT_TOKEN;
const get = (path: string, bindings: Env = fresh, address = hub) =>
  worker.fetch(new Request(address + path), bindings, createExecutionContext());

const pending = "No signed Slack Events challenge has been recorded for this address yet.";

it("shows how to connect Slack on a hub that is not connected yet", async () => {
  const page = await get("/");
  expect(page.status).toBe(200);
  expect(await page.text()).toContain("Set up Slack");
  // A second app in a workspace must not take the first one's command.
  const second = await (await get("/setup", { ...fresh, SLASH_COMMAND: "/hypha2" })).text();
  expect(second).toContain("&#34;command&#34;: &#34;/hypha2&#34;");
  expect(second).not.toMatch(/(?<!\/)\/hypha\b(?!-)/); // the addresses have two slashes
  expect((await get("/pipeline")).status).toBe(401);
  expect((await get("/pipeline/in")).status).toBe(503);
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
  expect(await (await get("/setup", bindings)).text()).toContain(pending);

  const accepted = await post(challenge, signing);
  expect(accepted.status).toBe(200);
  expect(await accepted.text()).toBe("synthetic-challenge");
  const kept = await env.OAUTH_KV.list({ prefix: "setup:" });
  expect(kept.keys.map((k) => k.name)).toEqual([`setup:slack-events:${new URL(hub).host}`]);
  // The steps stay until someone uses the hub in Slack. Then it is for those who run it, who sign in there.
  expect((await get("/setup", bindings)).status).toBe(200);
  expect((await post('{"type":"event_callback"}', signing)).status).toBe(200);
  expect((await get("/setup", bindings)).headers.get("location")).toBe("/pipeline?view=settings");
  // Given a domain of its own, it is one hub still: a browser at the address before is led to the one Slack uses.
  await env.OAUTH_KV.put("setup:slack-events:hub.nora.example", new Date(Date.now() + 1000).toISOString());
  expect((await get("/pipeline?view=settings", bindings)).headers.get("location")).toBe(
    "https://hub.nora.example/pipeline?view=settings",
  );
});
