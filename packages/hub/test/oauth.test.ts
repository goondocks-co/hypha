// Signing in through a browser, the way an MCP client does it: discovery, registration, consent, Slack,
// the code, the token, then the tools. Slack's side is a stand-in that answers the one call the hub makes.
import { env, SELF } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { identity } from "../src/oauth";

const HUB = "https://hub.test",
  CLIENT = "https://client.example/callback";
const b64u = (bytes: Uint8Array | string) =>
  btoa(typeof bytes === "string" ? bytes : String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
const get = (path: string, cookie = "") => SELF.fetch(`${HUB}${path}`, { redirect: "manual", headers: { cookie } });
const form = (path: string, body: Record<string, string>, cookie = "") =>
  SELF.fetch(`${HUB}${path}`, {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded", cookie },
    body: new URLSearchParams(body),
  });
const jar = (res: Response, had = "") =>
  [had, ...res.headers.getSetCookie().map((c) => c.split(";")[0]!)].filter(Boolean).join("; ");

/** Slack's token endpoint, answering with an ID token for whoever the test says signed in. */
function slackSays(claims: Record<string, unknown> | null) {
  const real = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url !== "https://slack.com/api/openid.connect.token") return real(input, init);
    const sent = new URLSearchParams(String(init?.body));
    if (
      sent.get("client_secret") !== "made-up-client-secret" ||
      sent.get("redirect_uri") !== `${HUB}/oauth/slack/callback`
    )
      return Response.json({ ok: false, error: "bad_client_secret" });
    if (!claims) return Response.json({ ok: false, error: "invalid_code" });
    return Response.json({
      ok: true,
      id_token: `${b64u("{}")}.${b64u(new TextEncoder().encode(JSON.stringify({ iss: "https://slack.com", aud: "made-up-client-id", exp: Math.floor(Date.now() / 1000) + 300, ...claims })))}.unchecked`,
    });
  });
}
afterEach(() => vi.unstubAllGlobals());

it.each([
  ["wrong issuer", { iss: "https://other.example" }],
  ["wrong audience", { aud: "another-app" }],
  ["expired", { exp: 1 }],
])("refuses a Slack ID token with %s", async (_reason, claims) => {
  slackSays({ "https://slack.com/team_id": "T1", "https://slack.com/user_id": "U1", nonce: "nonce", ...claims });
  expect(await identity(env, "slack-code", `${HUB}/oauth/slack/callback`)).toBeNull();
});

async function register(name: string): Promise<string> {
  const res = await SELF.fetch(`${HUB}/oauth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: name,
      redirect_uris: [CLIENT],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    }),
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as any).client_id;
}

/** Everything from the consent page to the client's redirect. Returns where the browser ends up. */
async function authorize(
  clientId: string,
  who: { workspace: string; person: string; name?: string } | null,
  decision = "approve",
) {
  const verifier = b64u(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = b64u(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
  const asked = await get(
    `/authorize?${new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: CLIENT, code_challenge: challenge, code_challenge_method: "S256", state: "client-state", scope: "hypha", resource: `${HUB}/mcp` })}`,
  );
  const html = await asked.text();
  const handle = html.match(/name="handle" value="([^"]+)"/)?.[1] ?? "";
  let cookie = jar(asked);
  const decided = await form("/authorize", { handle, decision }, cookie);
  cookie = jar(decided, cookie);
  const toSlack = new URL(decided.headers.get("location") ?? "https://nowhere.invalid");
  if (toSlack.origin !== "https://slack.com") return { html, asked, end: toSlack, verifier };
  slackSays(
    who && {
      "https://slack.com/team_id": who.workspace,
      "https://slack.com/user_id": who.person,
      name: who.name,
      nonce: toSlack.searchParams.get("nonce"),
    },
  );
  const back = await get(
    `/oauth/slack/callback?${new URLSearchParams({ code: "slack-code", state: toSlack.searchParams.get("state")! })}`,
    cookie,
  );
  return {
    html,
    asked,
    toSlack,
    back,
    end: new URL(back.headers.get("location") ?? "https://nowhere.invalid"),
    verifier,
  };
}

const exchange = async (clientId: string, body: Record<string, string>) =>
  (await (await form("/oauth/token", { client_id: clientId, resource: `${HUB}/mcp`, ...body })).json()) as any;

const rpc = async (token: string, method: string, params: unknown) => {
  const res = await SELF.fetch(`${HUB}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${token}`,
      "mcp-protocol-version": "2025-06-18",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  if (res.status !== 200)
    return { status: res.status, challenge: res.headers.get("www-authenticate"), body: null as any };
  const text = await res.text();
  return {
    status: res.status,
    challenge: null,
    body: JSON.parse(
      text.startsWith("{")
        ? text
        : text
            .split("\n")
            .filter((l) => l.startsWith("data:"))
            .at(-1)!
            .slice(5),
    ),
  };
};
const tool = async (token: string, name: string, args: unknown = {}) =>
  JSON.parse((await rpc(token, "tools/call", { name, arguments: args })).body.result.content[0].text);

describe("finding out how to sign in", () => {
  it("answers a caller with no token with where to look, and publishes both documents", async () => {
    const res = await SELF.fetch(`${HUB}/mcp`, { method: "POST", body: "{}" });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain(
      `resource_metadata="${HUB}/.well-known/oauth-protected-resource/mcp"`,
    );
    expect(await (await get("/.well-known/oauth-protected-resource/mcp")).json()).toMatchObject({
      resource: `${HUB}/mcp`,
      authorization_servers: [HUB],
      scopes_supported: ["hypha"],
    });
    expect(await (await get("/.well-known/oauth-authorization-server")).json()).toMatchObject({
      issuer: HUB,
      authorization_endpoint: `${HUB}/authorize`,
      token_endpoint: `${HUB}/oauth/token`,
      registration_endpoint: `${HUB}/oauth/register`,
      code_challenge_methods_supported: ["S256"],
      client_id_metadata_document_supported: true,
    });
  });
});

describe("signing in through a browser", () => {
  it("escapes the program in the shared card and fills only the approval button", async () => {
    const client = await register('A <program> & "tool"');
    const { html } = await authorize(client, null, "deny");
    const name = "A &#60;program&#62; &#38; &#34;tool&#34;";
    expect(html).toContain(`<h1>Connect ${name} to Hypha?</h1>`);
    expect(html).toContain(`<strong>${name}</strong>`);
    expect(html).toContain('<button class="go" name="decision" value="approve">Continue with Slack</button>');
    expect(html).toContain('<button name="decision" value="deny">Cancel</button>');
    const error = await get("/authorize?client_id=%3Cbad%3E");
    expect(error.status).toBe(400);
    const failed = await error.text();
    expect(failed).not.toContain("<bad>");
    expect(failed).toContain("Sign-in failed");
    for (const page of [html, failed]) {
      expect(page).toContain('<span class="cap">Hub</span>Sign-in</div></header>');
      expect(page).toContain('<main class="notice card">');
      expect(page).not.toContain("<nav");
    }
  });

  it("makes an ordinary sign-in for the person Slack names, and the client's token acts as it", async () => {
    const hub = env.HUB.getByName("T0BROWSER");
    await hub.sawPerson("U1"); // the workspace uses Hypha
    const clientId = await register("Cloud <b>Bot</b>");
    const flow = await authorize(clientId, { workspace: "T0BROWSER", person: "U1", name: "Ann" });

    // The page names the client (escaped), says where access goes, and cannot be framed.
    expect(flow.html).toContain("Cloud &#60;b&#62;Bot&#60;/b&#62;");
    expect(flow.html).toContain("<strong>client.example</strong>");
    expect(flow.html).toContain("its name is not verified");
    expect(flow.asked.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    // Its form's answer goes on to Slack and then to the app's own address: no rule on where a form may lead.
    expect(flow.asked.headers.get("content-security-policy")).not.toContain("form-action");
    expect(flow.html).toContain('<html lang="en">');
    // Slack is asked only who the person is.
    expect(Object.fromEntries(flow.toSlack!.searchParams)).toMatchObject({
      response_type: "code",
      scope: "openid profile",
      client_id: "made-up-client-id",
      redirect_uri: `${HUB}/oauth/slack/callback`,
    });

    expect(flow.end.origin + flow.end.pathname).toBe(CLIENT);
    expect(flow.end.searchParams.get("state")).toBe("client-state");
    expect(flow.end.searchParams.get("iss")).toBe(HUB);
    const tokens = await exchange(clientId, {
      grant_type: "authorization_code",
      code: flow.end.searchParams.get("code")!,
      redirect_uri: CLIENT,
      code_verifier: flow.verifier,
    });
    expect(tokens).toMatchObject({ token_type: "bearer", scope: "hypha", resource: `${HUB}/mcp` });
    expect(tokens.access_token).not.toContain("hyp_"); // the workspace's sign-in never leaves the hub

    // It is one of the person's sign-ins, under the client's name with nothing in it that Slack would draw.
    expect(await hub.signIns("U1")).toMatchObject([{ label: "Cloud bBotb" }]);
    expect(await tool(tokens.access_token, "whoami")).toMatchObject({ ok: true, person: "U1", sign_in: "Cloud bBotb" });
    expect(await tool(tokens.access_token, "create_task", { agent: "cloud-ann", ask: "Fix the build" })).toMatchObject({
      ok: true,
      task: { id: "T-1", createdBy: "agent:cloud-ann" },
    });
    expect(await tool(tokens.access_token, "get_task", { task_id: "T-1" })).toMatchObject({
      task: { ask: "Fix the build" },
    });

    // Refreshing keeps the same sign-in.
    const again = await exchange(clientId, { grant_type: "refresh_token", refresh_token: tokens.refresh_token });
    expect(await tool(again.access_token, "whoami")).toMatchObject({ ok: true, person: "U1" });
    expect(await hub.signIns("U1")).toHaveLength(1);

    // Taken back in Slack: the token is refused with a challenge, and so is the refresh, so the client signs in again.
    expect(await hub.revoke("U1", "Cloud bBotb")).toBe(1);
    const refused = await rpc(again.access_token, "tools/list", {});
    expect(refused.status).toBe(401);
    expect(refused.challenge).toContain("resource_metadata=");
    expect(await exchange(clientId, { grant_type: "refresh_token", refresh_token: again.refresh_token })).toMatchObject(
      { error: "invalid_grant" },
    );
  });

  it("keeps one sign-in for a client that signs in again, and leaves the person's other sign-ins alone", async () => {
    const hub = env.HUB.getByName("T0AGAIN");
    await hub.issue("U1", "mac"); // signed in by code
    await hub.sawPerson("U1");
    const clientId = await register("Editor");
    const first = await authorize(clientId, { workspace: "T0AGAIN", person: "U1" });
    const one = await exchange(clientId, {
      grant_type: "authorization_code",
      code: first.end.searchParams.get("code")!,
      redirect_uri: CLIENT,
      code_verifier: first.verifier,
    });
    const second = await authorize(clientId, { workspace: "T0AGAIN", person: "U1" });
    const two = await exchange(clientId, {
      grant_type: "authorization_code",
      code: second.end.searchParams.get("code")!,
      redirect_uri: CLIENT,
      code_verifier: second.verifier,
    });

    expect((await hub.signIns("U1")).map((s) => s.label)).toEqual(["mac", "Editor"]);
    expect((await rpc(one.access_token, "tools/list", {})).status).toBe(401); // the grant it replaced
    expect(await tool(two.access_token, "whoami")).toMatchObject({ ok: true, sign_in: "Editor" });
  });

  it("keeps the sign-in it has just made when the store's list of grants has not caught up", async () => {
    const hub = env.HUB.getByName("T0BEHIND");
    await hub.sawPerson("U1");
    const clientId = await register("Cloud Bot");
    // Workers KV lists what it held a moment ago: the grant written during the sign-in is not in the list yet.
    const behind = vi
      .spyOn(env.OAUTH_KV, "list")
      .mockResolvedValue({ keys: [], list_complete: true, cacheStatus: null });
    const flow = await authorize(clientId, { workspace: "T0BEHIND", person: "U1" });
    expect(behind).toHaveBeenCalled();
    behind.mockRestore();
    const tokens = await exchange(clientId, {
      grant_type: "authorization_code",
      code: flow.end.searchParams.get("code")!,
      redirect_uri: CLIENT,
      code_verifier: flow.verifier,
    });
    expect(await tool(tokens.access_token, "whoami")).toMatchObject({ ok: true, person: "U1", sign_in: "Cloud Bot" });
  });

  it("gives the client nothing when the person says no, Slack does, or the workspace is not one Hypha is in", async () => {
    const hub = env.HUB.getByName("T0REFUSE");
    await hub.sawPerson("U1");
    const clientId = await register("Cloud Bot");

    const cancelled = await authorize(clientId, null, "deny");
    expect(cancelled.end.origin + cancelled.end.pathname).toBe(CLIENT);
    expect(cancelled.end.searchParams.get("error")).toBe("access_denied");

    const noSlack = await authorize(clientId, null);
    expect(noSlack.end.searchParams.get("error")).toBe("access_denied");
    expect(noSlack.end.searchParams.get("code")).toBeNull();

    const elsewhere = await authorize(clientId, { workspace: "T0NEVERHEARDOF", person: "U1" });
    expect(elsewhere.back!.status).toBe(403);
    expect(await elsewhere.back!.text()).toContain("Hypha is not in that workspace");

    // The pages that only say what went wrong cannot be framed either, and load nothing.
    const bare = await get("/authorize");
    expect(bare.status).toBe(400);
    expect(await bare.text()).toContain("Could not sign in");
    for (const said of [bare, elsewhere.back!]) {
      expect(said.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
      expect(said.headers.get("content-security-policy")).toContain("default-src 'none'");
      expect(said.headers.get("x-content-type-options")).toBe("nosniff");
    }
    expect(await hub.signIns("U1")).toEqual([]);
  });

  it("does not take a consent page posted from another browser, or a Slack answer for another browser", async () => {
    const hub = env.HUB.getByName("T0FORGED");
    await hub.sawPerson("U1");
    const clientId = await register("Cloud Bot");
    const asked = await get(
      `/authorize?${new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: CLIENT, code_challenge: "x".repeat(43), code_challenge_method: "S256", state: "s", scope: "hypha", resource: `${HUB}/mcp` })}`,
    );
    const handle = (await asked.text()).match(/name="handle" value="([^"]+)"/)![1]!;
    const forged = await form("/authorize", { handle, decision: "approve" }); // the handle, without the browser's cookie
    expect(forged.status).toBe(400);
    expect(forged.headers.get("location")).toBeNull();

    const real = await form("/authorize", { handle, decision: "approve" }, jar(asked));
    const toSlack = new URL(real.headers.get("location")!);
    slackSays({
      "https://slack.com/team_id": "T0FORGED",
      "https://slack.com/user_id": "U1",
      nonce: toSlack.searchParams.get("nonce"),
    });
    const stolen = await get(
      `/oauth/slack/callback?${new URLSearchParams({ code: "slack-code", state: toSlack.searchParams.get("state")! })}`,
    ); // no cookie
    expect(stolen.status).toBe(400);
    expect(await hub.signIns("U1")).toEqual([]);
  });
});
