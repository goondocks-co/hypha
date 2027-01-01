import { slackManifest } from "@hypha/protocol/slack-manifest";
import { RELEASE } from "./release";
import { installation } from "./updates/cloudflare";
import { esc, frame, header, menu, STYLE } from "@hypha/ui";

const secrets = [
  ["SLACK_SIGNING_SECRET", "Basic Information → App Credentials → Signing Secret"],
  ["SLACK_CLIENT_ID", "Basic Information → App Credentials → Client ID"],
  ["SLACK_CLIENT_SECRET", "Basic Information → App Credentials → Client Secret"],
  ["SLACK_BOT_TOKEN", "Install App → Bot User OAuth Token"],
] as const;

/** A signing secret is enough for a command-only hub. The client pair can serve browser sign-in on its own. */
export const hasSlack = (env: Env): boolean =>
  Boolean(env.SLACK_SIGNING_SECRET || (env.SLACK_CLIENT_ID && env.SLACK_CLIENT_SECRET));

// Keep the receipt against the address Slack checked. One Worker can serve both its own and a custom domain.
const VERIFIED = "setup:slack-events:";
const verificationKey = (url: URL): string => VERIFIED + url.host;
/** Where Slack leads people: the address it checked last. A hub that got a domain of its own still answers at the one
 * before, where a browser would have to sign in a second time. Null when it is this one, or none is known. */
export async function elsewhere(env: Env, url: URL): Promise<string | null> {
  try {
    const at = async (name: string) => ({ name, at: (await env.OAUTH_KV.get(name)) ?? "" });
    // This address by its own key: the list can lag behind for a minute, when Slack has just checked this one.
    const [here, { keys }] = await Promise.all([at(verificationKey(url)), env.OAUTH_KV.list({ prefix: VERIFIED })]);
    const last = (await Promise.all(keys.map((k) => at(k.name)))).reduce((a, b) => (b.at > a.at ? b : a), here);
    return last.name === here.name ? null : `https://${last.name.slice(VERIFIED.length)}${url.pathname}${url.search}`;
  } catch {
    return null;
  }
}

/** Called only after checking the signature and challenge. Nothing from the request body needs to be kept. */
export async function recordSlackVerification(env: Env, url: URL): Promise<void> {
  await env.OAUTH_KV.put(verificationKey(url), new Date().toISOString()).catch(() => {
    // A KV error must not interrupt Slack's address check or log anything from the request.
    console.warn("Could not save the Slack Events verification receipt.");
  });
}

const IN_USE = "setup:in-use";
/** Someone uses this hub from Slack. From then on `/setup` leads to the Settings page, which only those who run it see
 * (pipeline.ts): before that nobody could sign in, and who sets it up still needs the steps. When KV cannot say, it is
 * in use. */
export const inUse = async (env: Env): Promise<boolean> =>
  complete(env) &&
  (await env.OAUTH_KV.get(IN_USE).then(
    (at) => at !== null,
    () => true,
  ));
/** Slack brought something a person did, or said who signs in. Its check of the address (recordSlackVerification) is not that. */
export async function recordInUse(env: Env): Promise<void> {
  if (complete(env) && !(await inUse(env))) await env.OAUTH_KV.put(IN_USE, "yes").catch(() => {});
}
const complete = (env: Env) => secrets.every(([name]) => Boolean(env[name]));

const UPDATES = `<p>Follow the <a href="https://hypha.build/setup/#keeping-the-hub-current">setup guide</a> to configure updates for the existing Worker. In <code>deploy/hub</code>, save <code>{"name":"hypha-hub","automatic":true}</code> as <code>path.json</code>, replacing <code>hypha-hub</code> with the Worker’s name. Set <code>CLOUDFLARE_ACCOUNT_ID</code> in your local environment. Run <code>npm run plan -- path.json</code> to review the changes, then <code>npm run apply -- path.json</code> to apply them.</p>
  <p>Create a Cloudflare account-owned API token with Editor access limited to this Worker. Store the token only as the Worker secret <code>UPDATE_TOKEN</code> in Variables and Secrets.</p>
  <p>Per-Worker automatic updates require <code>HYPHA_ACCOUNT_ID</code> (32 lowercase hexadecimal characters), a valid <code>HYPHA_WORKER_NAME</code>, and <code>UPDATE_TOKEN</code>. <code>AUTO_UPDATE</code> defaults to <code>on</code>. Without an update token or a legacy hook, the hub sends notices only. Set <code>AUTO_UPDATE</code> to <code>off</code> to receive notices only with either method.</p>
  <p>Existing Workers Builds installations can still use the <code>DEPLOY_HOOK</code> secret with the hub’s exact HTTPS origin in <code>HYPHA_ORIGIN</code>. Keep the installation repository connected for this method. Applying per-Worker settings disables the hook, even before you add the token.</p>
  <p>Slack notices go to members named in <code>OPERATORS</code>. Naming someone also lets them revoke other members’ sign-ins. Leave this empty if nobody should have that permission.</p>`;

const SETUP_STYLE = `
.setup{max-width:50rem}
.setup>p,.setup section>*+*{margin-top:.75rem}
.setup section{margin-top:1rem;padding:clamp(1rem,3vw,1.5rem)}
.setup ul{padding-left:1.25rem}
.setup li+li{margin-top:.35rem}
.setup .button{display:inline-block}
.setup table{width:100%;border-collapse:collapse;text-align:left}
.setup td{padding:.5rem .75rem .5rem 0;border-bottom:1px solid var(--line);vertical-align:top}
.setup summary{cursor:pointer}
.setup textarea{display:block;width:100%;padding:.75rem;border:1px solid var(--edge);border-radius:6px;background:var(--well);color:inherit;resize:vertical;font:13px/1.55 ui-monospace,monospace}
`;

function updateReadiness(env: Env): string {
  if ((env.AUTO_UPDATE ?? "on") !== "on") return "Automatic updates are off. The hub still checks for releases.";
  const live = installation(env);
  if (!live.automatic) return "Per-Worker automatic update configuration is missing or incomplete.";
  if (!live.direct) return "Automatic updates are configured through a legacy Workers Builds Deploy Hook.";
  return "Per-Worker automatic updates are enabled. Deployment permissions still need verification.";
}

const verified = (env: Env, url: URL): Promise<string> =>
  env.OAUTH_KV.get(verificationKey(url)).then(
    (at) =>
      at
        ? `Last signed Slack Events challenge received for this address at <time>${esc(at)}</time>.`
        : "No signed Slack Events challenge has been recorded for this address yet.",
    () => "The Slack Events verification status is temporarily unavailable.",
  );

/** How this hub is set up, once it is in use: for those who run it. Nothing is changed from here, and no secret is shown. */
export async function settings(
  env: Env,
  url: URL,
  of: { operators: string[]; model?: string | undefined },
): Promise<string> {
  const { message } = (await env.LINKS.getByName("updates").updateStatus("")) as { message: string };
  const setting = (what: string, name: string, value: string) =>
    `<tr><td>${what}<br><small><code>${name}</code></small></td><td>${esc(value)}</td></tr>`;
  return `<style>${SETUP_STYLE}</style><div class="setup">
<p class="dim"><strong>${esc(url.host)}</strong> runs Hypha ${esc(RELEASE)}.</p>
<section class="card">
  <h2>Updates</h2>
  <p>${esc(message)}</p>
  ${
    (env.AUTO_UPDATE ?? "on") === "on" && installation(env).automatic
      ? "<p>It looks for a release each night and updates itself.</p>"
      : `<p>${updateReadiness(env)}</p><details><summary>Set up automatic updates</summary>${UPDATES}</details>`
  }
</section>
<section class="card">
  <h2>How it is set up</h2>
  <p>To change one, run <code>hypha-host hub set</code> with its name and value on a computer that is signed in to this hub’s Cloudflare account.</p>
  <table><tbody>
  ${[
    setting(
      "Operators, who can take back anyone’s sign-ins and hear of updates",
      "OPERATORS",
      of.operators.join(", ") || "Nobody",
    ),
    setting("Model of Talk with Hypha", "AGENT_MODEL", of.model ?? "Off"),
    setting("A finished task is kept for", "RETAIN_DAYS", `${env.RETAIN_DAYS || 90} days`),
    setting("A task that nobody takes is closed after", "CLOSE_AFTER_HOURS", `${env.CLOSE_AFTER_HOURS || 24} hours`),
    setting("Command in Slack", "SLASH_COMMAND", env.SLASH_COMMAND || "/hypha"),
  ].join("")}
  </tbody></table>
</section>
<section class="card">
  <h2>Slack app</h2>
  <p>${await verified(env, url)}</p>
  <details><summary>The app’s manifest</summary>
    <p>When a release asks for it: in the <a href="https://api.slack.com/apps" target="_blank" rel="noreferrer">Slack app’s settings</a>, open <strong>Features → App Manifest</strong>, switch to JSON, put this in place of what is there, and select <strong>Save Changes</strong>. If Slack then asks you to reinstall the app, do: that approves a new permission.</p>
    <textarea aria-label="Slack manifest" readonly rows="9" spellcheck="false">${esc(slackManifest(url.href, false, env.SLASH_COMMAND))}</textarea>
  </details>
</section>
</div>`;
}

export async function setup(env: Env, url: URL): Promise<Response> {
  const first = slackManifest(url.href, true, env.SLASH_COMMAND);
  const create = new URL("https://api.slack.com/apps");
  create.searchParams.set("new_app", "1");
  create.searchParams.set("manifest_json", first);
  const verification = await verified(env, url);
  const content = `<div class="setup">
<h1>Set up Slack</h1>
<p class="dim">Set up the Slack app for <strong>${esc(url.host)}</strong>.</p>
<section class="card">
  <h2>1. Create and install the Slack app</h2>
  <p>The first manifest leaves out Events while you get the app’s signing secret.</p>
  <p>${
    env.SLASH_COMMAND
      ? `This hub answers to <code>${esc(env.SLASH_COMMAND)}</code>, and the manifests on this page say so.`
      : "Does this workspace already have a Hypha app? Then this one needs a command of its own. First add a variable <code>SLASH_COMMAND</code>, such as <code>/hypha2</code>, to the Worker in Cloudflare (step 2 says where; leave <strong>Secret</strong> off), and refresh this page once it is deployed. Give the app another name in Slack too."
  }</p>
  <p><a class="button go" href="${esc(create.href)}" target="_blank" rel="noreferrer">Create app in Slack</a></p>
  <p>Choose your workspace in Slack, select <strong>Next</strong>, then <strong>Create and Install</strong>. If you already installed the app for this hub, continue with that app.</p>
  <details>
    <summary>Copy the first manifest manually</summary>
    <p>In <a href="https://api.slack.com/apps" target="_blank" rel="noreferrer">Slack’s app settings</a>, select <strong>Create New App → From a manifest</strong> and paste this JSON.</p>
    <textarea aria-label="First Slack manifest" readonly rows="6" spellcheck="false">${esc(first)}</textarea>
  </details>
</section>
<section class="card">
  <h2>2. Add the Slack secrets in Cloudflare</h2>
  <p>In <a href="https://dash.cloudflare.com/?to=/:account/workers-and-pages" target="_blank" rel="noreferrer">Workers &amp; Pages</a>, select the Worker serving this hub. Open <strong>Settings</strong> and, under <strong>Variables and secrets</strong>, select <strong>Add variable</strong>.</p>
  <p>Tick <strong>Secret</strong>, enter a name below as the key and paste its value from the Slack app’s settings. <strong>Add</strong> makes room for the next one.</p>
  <ul>${secrets.map(([name, where]) => `<li><code>${name}</code> · ${where}</li>`).join("")}</ul>
  <p>If the bot token is missing in Slack, select <strong>Install to Workspace</strong> in <strong>Install App</strong> first.</p>
  <p>Select <strong>Add 4 variables and deploy</strong> in Cloudflare, then <a href="/setup">refresh setup</a>.</p>
  <p>${complete(env) ? "All four Slack values are present on the Worker. Their validity still needs to be checked." : "The Worker is still missing one or more Slack values."}</p>
</section>
<section class="card">
  <h2>3. Enable and verify Slack Events</h2>
  <p>After deploying the secrets, open <strong>Features → App Manifest</strong> in the Slack app settings. Switch to JSON, replace the existing manifest with the one below, and select <strong>Save Changes</strong>.</p>
  <p>If you gave the app another name, change it in the manifest before you save.</p>
  <label class="label" for="slack-manifest">Full Slack manifest</label>
  <p class="hint" id="copy-manifest">Select all the JSON in the box and copy it.</p>
  <textarea id="slack-manifest" aria-describedby="copy-manifest" readonly rows="9" spellcheck="false">${esc(slackManifest(url.href, false, env.SLASH_COMMAND))}</textarea>
  <p>Slack then says that the Events URL isn’t verified: select <strong>Click here to verify</strong> beside it. It sends a signed challenge to <code>/slack/events</code>, and the line below can take a minute to show it. If Slack reports a verification error, check the signing secret and save again.</p>
  <p>${verification} <a href="/setup">Refresh status</a></p>
</section>
<section class="card">
  <h2>4. Try it in Slack</h2>
  <p>In a channel, run <code>/invite @Hypha</code>, then send <code>${esc(env.SLASH_COMMAND || "/hypha")}</code> by itself. A menu opens that only you see, with who is connected.</p>
  <p>Mention <code>@Hypha</code> with a task and look for a task card in Slack to check Events and bot posting. <a href="/pipeline">Open the hub</a> and sign in with Slack to check browser sign-in.</p>
</section>
<section class="card">
  <h2>5. Keep the hub up to date</h2>
  <p>${updateReadiness(env)} <a href="/updates">Check the latest status</a>.</p>
  ${UPDATES}
</section>
</div>`;
  const page = frame(header("Hub", "Setup"), menu([{ label: "Setup", href: "/setup", current: true }]), content);
  return new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Set up Slack · Hypha</title><style>${STYLE}${SETUP_STYLE}</style>${page}`,
    {
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "referrer-policy": "no-referrer",
        "x-content-type-options": "nosniff",
        "content-security-policy":
          "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      },
    },
  );
}
