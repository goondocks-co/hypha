// For a hub running locally (`wrangler dev`, with SLACK_SIGNING_SECRET in .dev.vars): sign a machine in as a
// made-up person in a made-up workspace, the way `/hypha link <code>` typed in Slack would. Prints the token.
//   bun scripts/dev-link.ts [hub address] [label] [person] [workspace]
import { readFileSync } from "node:fs";
import { createHmac } from "node:crypto";

const [hub = "http://127.0.0.1:8787", label = "dev", person = "UDEV0001", workspace = "TDEV0001"] =
  process.argv.slice(2);
const secret = readFileSync(new URL("../.dev.vars", import.meta.url), "utf8").match(
  /^SLACK_SIGNING_SECRET=(.+)$/m,
)?.[1];
if (!secret)
  throw new Error("Put SLACK_SIGNING_SECRET=<anything> in packages/hub/.dev.vars and start the hub with wrangler dev.");
if (!/^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(`${hub}/`))
  throw new Error("This signs in to a hub on this machine only.");

const post = async (path: string, body: unknown) =>
  (
    await fetch(hub + path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    })
  ).json() as Promise<any>;
const started = await post("/link/start", { label });
const form = new URLSearchParams({
  team_id: workspace,
  user_id: person,
  command: "/hypha",
  text: `link ${started.code}`,
}).toString();
const ts = String(Math.floor(Date.now() / 1000));
const said = await fetch(`${hub}/slack/commands`, {
  method: "POST",
  body: form,
  headers: {
    "content-type": "application/x-www-form-urlencoded",
    "x-slack-request-timestamp": ts,
    "x-slack-signature": `v0=${createHmac("sha256", secret).update(`v0:${ts}:${form}`).digest("hex")}`,
  },
});
if (!said.ok) throw new Error(`the hub refused the sign-in: ${said.status} ${await said.text()}`);
const { token } = await post("/link/poll", { device: started.device });
if (!token) throw new Error("the hub did not give a token");
console.log(token);
