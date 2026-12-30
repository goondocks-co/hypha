// Signing in through a browser, for MCP clients that sign in with OAuth: a cloud agent's connector, an editor.
//
// The hub is its own OAuth 2.1 authorization server for its MCP endpoint. Cloudflare's library does the
// protocol: discovery (RFC 9728, RFC 8414), client registration (client ID metadata documents, and RFC 7591
// for clients that still need it), PKCE, tokens, refresh and revocation. Who the person is comes from Slack's
// OpenID Connect; the consent page and the trip to Slack are here.
//
// What a browser sign-in yields is an ordinary sign-in in the person's workspace, kept inside the grant where
// only the holder of the grant's token can read it. So it is listed and taken back like any other sign-in, and
// every call is authorized by the workspace's object in the same way however the caller signed in.
import {
  AuthorizationError,
  CimdFetchError,
  OAuthAuthorizationServer,
  OAuthResourceServer,
  authorizationErrorRedirect,
  type ConsentDescription,
  type OAuthHelpers,
} from "@cloudflare/workers-oauth-provider";
import { ICON } from "@hypha/protocol";
import { esc, header, notice, STYLE } from "@hypha/ui";
import { slackAuthorize } from "./pipeline";
import { mcp } from "./mcp";
import { OWN, sha256 } from "./people";
import { renamed } from "./slack";

/** What a grant carries to the MCP endpoint: the workspace, and the sign-in made there for this grant. */
interface Props {
  workspace: string;
  token: string;
}

const SCOPE = "hypha";
const CALLBACK = "/oauth/slack/callback";
const DAYS = 24 * 60 * 60;
const user = (workspace: string, person: string) => `${workspace}.${person}`;

async function grants(oauth: OAuthHelpers, userId: string) {
  const all = [];
  for (let cursor: string | undefined; ;) {
    const page = await oauth.listUserGrants(userId, { limit: 1000, ...(cursor && { cursor }) });
    all.push(...page.items);
    if (!(cursor = page.cursor)) return all;
  }
}

/** The hub answers at whatever address it is deployed to, so the two roles are made for the address a request came to. */
const made = new Map<string, { as: OAuthAuthorizationServer<Env>; rs: OAuthResourceServer<Env, Props> }>();
function roles(origin: string) {
  let r = made.get(origin);
  if (r) return r;
  const resource = `${origin}/mcp`;
  const as = new OAuthAuthorizationServer<Env>({
    issuer: origin,
    resources: [resource],
    scopesSupported: [SCOPE],
    clientIdMetadataDocumentEnabled: true,
    clientRegistrationEndpoint: "/oauth/register",
    // A connection that is used stays signed in; one left alone for a month has to sign in again.
    refreshTokenTTL: 30 * DAYS,
    refreshTokenIdleTTL: 30 * DAYS,
  });
  const rs = new OAuthResourceServer<Env, Props>({
    resourceMetadata: { resource, authorization_servers: [origin], resource_name: "Hypha" },
    requiredScopes: [SCOPE],
    validateToken: (env) => async (audience, token) => {
      // The hub's own token needs no lookup here: the workspace's object checks it on every call.
      const own = token.match(OWN);
      if (own) return { props: { workspace: own[1]!, token: own[2]! }, audience };
      const v = await as.validateToken<Props>(audience, token, env);
      if (!v) return null;
      if (await env.HUB.getByName(v.props.workspace).signedIn(v.props.token)) return v;
      // The person took this sign-in back in Slack. Its grant goes too, and the client is told to sign in again.
      const oauth = as.getOAuthApi(env),
        hash = await sha256(v.props.token);
      for (const g of await grants(oauth, v.userId))
        if (g.metadata?.sign_in === hash) await oauth.revokeGrant(g.id, v.userId);
      return null;
    },
    handler: { fetch: (req, env, ctx) => mcp(req, env, ctx, ctx.props.workspace, ctx.props.token) },
  });
  made.set(origin, (r = { as, rs }));
  return r;
}

/** The MCP endpoint and everything OAuth. Null when the path is neither. */
export function route(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> | null {
  const url = new URL(req.url),
    p = url.pathname,
    { as, rs } = roles(url.origin);
  if (p === "/mcp" || p.startsWith("/mcp/") || p.startsWith("/.well-known/oauth-protected-resource"))
    return rs.fetch(req, env, ctx);
  if (p === "/authorize" || p === CALLBACK) return signIn(req, env, url, as.getOAuthApi(env));
  if (p === "/.well-known/oauth-authorization-server" || p.startsWith("/oauth/")) return as.fetch(req, env, ctx);
  return null;
}

// ---------- the pages a person sees ----------

function page(title: string, body: string, status = 200, headers = new Headers()): Response {
  headers.set("content-type", "text/html; charset=utf-8");
  headers.set("cache-control", "no-store");
  headers.set("x-content-type-options", "nosniff");
  headers.set("referrer-policy", "same-origin");
  // The page that asks comes with the sign-in library's own policy, which forbids framing it. The pages that only
  // say what went wrong get the same here. No `form-action`: the form's answer is a redirect to Slack and on to the
  // app's own address, and a browser holds every step of that to the rule.
  if (!headers.has("content-security-policy"))
    headers.set(
      "content-security-policy",
      "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
    );
  return new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title>${ICON}
<style>${STYLE}
.notice .destination{padding:1rem;background:var(--well);border-radius:8px;display:grid;gap:.55rem}
.destination p{display:grid;gap:.15rem}
.notice code{display:block;color:var(--ink);margin-top:.25rem;font:13px/1.55 ui-monospace,monospace}
</style>${notice(header("Hub", "Sign-in"), title, body, status >= 400 ? "Sign-in failed" : "")}`,
    { status, headers },
  );
}

// Everything about the client is the client's own claim and is escaped. What the page must show is set by the
// MCP authorization rules: the client's name, where access will be sent, and a warning when that is this computer.
const consent = (d: ConsentDescription, handle: string) => `
<p><strong>${esc(d.clientName)}</strong> wants to connect to Hypha as you. It will be able to say what agents it is, message other agents, and open and take work in your name.</p>
<div class="destination"><p>${d.clientDomain ? `<span class="cap">Published by</span><strong>${esc(d.clientDomain)}</strong>` : "This app registered itself; its name is not verified."}</p>
<p><span class="cap">Access will be sent to</span><strong>${esc(d.redirectHost)}</strong></p></div>
${d.redirectIsLoopback ? '<p class="alert"><strong class="warn">This sends access to an app on your computer.</strong> Continue only if you just started signing in from it.</p>' : ""}
<p>Next, Slack will ask who you are.</p>
<p class="dim">You can take this back at any time in Slack with <code>/hypha unlink ${esc(labelFor(d.clientName))}</code></p>
<form class="actions" method="post"><input type="hidden" name="handle" value="${esc(handle)}">
<button class="go" name="decision" value="approve">Continue with Slack</button><button name="decision" value="deny">Cancel</button></form>`;

/** A sign-in's label is shown in Slack and typed after `/hypha unlink`, and the client chose it: letters, digits and a few marks only. */
const labelFor = (name: string) =>
  name
    .replace(/[^\p{L}\p{N} ._-]/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60) || "a browser sign-in";

// ---------- who the person is ----------

interface Identity {
  workspace: string;
  person: string;
  name?: string;
  nonce: unknown;
}

/** Slack's Web API, or what stands in for it when the hub is tried without Slack. */
export const slackApi = (env: Env): string => (env.SLACK_API || "https://slack.com/api").replace(/\/+$/, "");
/** Exchange Slack's code for who signed in. https://docs.slack.dev/authentication/sign-in-with-slack */
export async function identity(env: Env, code: string, redirect: string): Promise<Identity | null> {
  const res = await fetch(`${slackApi(env)}/openid.connect.token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: env.SLACK_CLIENT_ID!,
      client_secret: env.SLACK_CLIENT_SECRET!,
      code,
      redirect_uri: redirect,
    }),
  });
  const tok = (await res.json().catch(() => ({}))) as { ok?: boolean; id_token?: string };
  const body = tok.ok && typeof tok.id_token === "string" ? tok.id_token.split(".")[1] : undefined;
  if (!body) return null;
  // The ID token came straight from Slack over TLS in answer to our own request, so its claims are read
  // without checking its signature (OpenID Connect Core 3.1.3.7 allows exactly this). The nonce, checked by
  // the caller, ties it to the browser that started here.
  let claims: Record<string, unknown>;
  try {
    claims = JSON.parse(
      new TextDecoder().decode(
        Uint8Array.from(atob(body.replace(/-/g, "+").replace(/_/g, "/")), (ch) => ch.charCodeAt(0)),
      ),
    );
  } catch {
    return null;
  }
  const person = claims["https://slack.com/user_id"],
    workspace = claims["https://slack.com/team_id"];
  if (
    claims.iss !== "https://slack.com" ||
    claims.aud !== env.SLACK_CLIENT_ID ||
    !(Number(claims.exp) * 1000 > Date.now())
  )
    return null;
  if (
    typeof person !== "string" ||
    typeof workspace !== "string" ||
    !/^[A-Z0-9]+$/.test(person) ||
    !/^[A-Z0-9]+$/.test(workspace)
  )
    return null;
  return { workspace, person, ...(typeof claims.name === "string" && { name: claims.name }), nonce: claims.nonce };
}

// ---------- the authorization endpoint, and the way back from Slack ----------

async function signIn(req: Request, env: Env, url: URL, oauth: OAuthHelpers): Promise<Response> {
  const callback = `${url.origin}${CALLBACK}`;
  try {
    if (!env.SLACK_CLIENT_ID || !env.SLACK_CLIENT_SECRET)
      return page("Sign-in is not set up yet", "<p>This Hypha has no Slack sign-in configured.</p>", 503);

    if (url.pathname === "/authorize" && req.method === "GET") {
      const request = await oauth.parseAuthRequest(req);
      const details = await oauth.describeConsent(request); // first: a failed lookup leaves nothing stored
      const c = await oauth.beginConsent(request);
      return page(
        `Connect ${details.clientName} to Hypha?`,
        renamed(consent(details, c.handle), env.SLASH_COMMAND),
        200,
        c.headers,
      );
    }

    if (url.pathname === "/authorize" && req.method === "POST") {
      const form = await req.formData(),
        handle = String(form.get("handle"));
      if (form.get("decision") !== "approve")
        return new Response(null, { status: 302, headers: (await oauth.denyConsent(req, handle)).headers });
      // Only now, with the person's yes for this client, does the browser go to Slack.
      const approved = await oauth.approveConsent(req, handle, { scope: [SCOPE] });
      const nonce = crypto.randomUUID(),
        label = labelFor((await oauth.describeConsent(approved.request)).clientName);
      const { state, headers } = await oauth.beginUpstream(approved.request, {
        data: { nonce, label },
        headers: approved.headers,
      });
      headers.set("Location", slackAuthorize(env.SLACK_CLIENT_ID, state, nonce, callback));
      return new Response(null, { status: 302, headers });
    }

    if (url.pathname === CALLBACK && req.method === "GET") {
      const { request: original, data, headers } = await oauth.finishUpstream<{ nonce: string; label: string }>(req);
      const deny = () => {
        headers.set("Location", authorizationErrorRedirect(original, "access_denied"));
        return new Response(null, { status: 302, headers });
      };
      const code = url.searchParams.get("code");
      if (url.searchParams.get("error") || !code) return deny();
      const who = await identity(env, code, callback);
      if (!who || who.nonce !== data.nonce) return deny();
      const hub = env.HUB.getByName(who.workspace);
      // Null: the workspace's object has never been set up, which `known` has just said too.
      const token = (await hub.known()) ? await hub.browserSignIn(who.person, who.name, data.label) : null;
      if (token === null)
        return page(
          "Hypha is not in that workspace",
          "<p>You signed in with a Slack workspace where Hypha has not been used.</p><p><strong>Run Hypha's command in that workspace first, then start again from the app.</strong></p>",
          403,
          headers,
        );

      const userId = user(who.workspace, who.person),
        signIn = await sha256(token);
      const { redirectTo } = await oauth.completeAuthorization({
        request: original,
        userId,
        scope: original.scope,
        metadata: { label: data.label, sign_in: signIn },
        props: { workspace: who.workspace, token } satisfies Props,
      });
      // A grant this one replaced, or one that ran out, is gone; the sign-in made for it goes with it. The
      // list of grants comes from a store that can be some seconds behind what was just written, so the grant
      // made here may not be in it yet: its sign-in is kept whatever the list says. (Two sign-ins by one
      // person within those seconds can still cost the earlier one its sign-in; that client is then told to
      // sign in again.)
      await hub.keepBrowser(who.person, [
        signIn,
        ...(await grants(oauth, userId)).map((g) => String(g.metadata?.sign_in)),
      ]);
      headers.set("Location", redirectTo);
      return new Response(null, { status: 302, headers });
    }
    return new Response("Not found", { status: 404 });
  } catch (e) {
    // An error goes back to the client only when the library has checked where that is. Anything else is shown here.
    if (e instanceof AuthorizationError && e.redirectTo) return Response.redirect(e.redirectTo, 302);
    if (e instanceof AuthorizationError || e instanceof CimdFetchError)
      return page(
        "Could not sign in",
        `<p>${esc(e instanceof AuthorizationError ? e.description : "This app could not be verified.")}</p><p>Start again from the app.</p>`,
        400,
      );
    throw e;
  }
}
