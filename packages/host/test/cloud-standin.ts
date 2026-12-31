// Cloudflare and the machine's own Worker, stood in for: what `hypha-host cloud` and the host's page are tried against.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Stopped, type World } from "../src/cloud";

export const ACCOUNT = "a".repeat(32),
  CLAUDE = `sk-ant-oat01-${"c".repeat(40)}`,
  API = `sk-ant-api03-${"k".repeat(40)}`,
  OPENAI = `sk-proj-${"o".repeat(40)}`,
  GITHUB = "gho_of-this-computer",
  CHATGPT = { id_token: "i.d.gpt", access_token: "a.c.gpt", refresh_token: "rt.gpt", account_id: "acct" };

export function standin() {
  const dir = mkdtempSync(join(tmpdir(), "hypha-cloud-"));
  const is = {
    /** Wrangler is signed in, the Worker is there, and what it was given. */
    signedIn: true,
    there: false,
    /** Its container application, which outlives the Worker until it is deleted by itself. */
    container: false,
    on: true,
    secrets: {} as Record<string, string>,
    /** What Cloudflare says to the next sign-ins, when it does not take them. */
    refuses: "",
    /** The person has typed the command in Slack. */
    typed: true,
    linked: false,
    projects: [] as string[],
    /** The ChatGPT sign-in the Worker was given, and whether the person signs in when OpenAI's page opens. */
    chatgpt: null as object | null,
    approves: true,
    lead: "claude",
    prepared: 0,
    called: false,
    commands: [] as string[],
  };
  const world: Omit<World, "tell"> = {
    async wrangler(args, o) {
      is.commands.push(args.join(" "));
      if (args[0] === "login") is.signedIn = true;
      if (args[0] === "whoami")
        return { code: 0, out: JSON.stringify({ loggedIn: is.signedIn, accounts: [{ id: ACCOUNT, name: "Mine" }] }) };
      if (args[0] === "deployments")
        return is.there ? { code: 0, out: "{}" } : { code: 1, out: "This Worker does not exist on your account" };
      if (args[0] === "deploy") {
        is.there = is.container = true;
        return {
          code: 0,
          // It says the Worker's settings first, and the hub's address is one of them.
          out: 'env.HUB ("https://hypha-hub.mine.workers.dev")  Environment Variable\nhttps://hypha-cloud.mine.workers.dev\nCurrent Version ID: 11111111-1111-4111-8111-111111111111',
        };
      }
      if (args[0] === "secret") {
        if (is.refuses) return { code: 1, out: "", err: `${is.refuses}: ${o!.input}` };
        for (const [name, value] of Object.entries(JSON.parse(o!.input!) as Record<string, string | null>))
          if (value === null) delete is.secrets[name];
          else is.secrets[name] = value;
      }
      if (args[0] === "delete") is.there = false;
      if (args[0] === "containers" && args[1] === "list")
        return {
          code: 0,
          out: JSON.stringify([
            { id: "another", name: "another-machine" },
            ...(is.container ? [{ id: "its", name: "hypha-cloud-machine" }] : []),
          ]),
        };
      if (args[0] === "containers" && args[1] === "delete" && args[2] === "its") is.container = false;
      return { code: 0, out: "" };
    },
    async call(r, path, body) {
      if (r.key !== is.secrets.KEY || r.url !== "https://hypha-cloud.mine.workers.dev") throw new Error("404");
      if (path === "/link") return { say: "/hypha link ABCD-EFGH" };
      if (path === "/linked") return { linked: (is.linked = is.typed) };
      if (path === "/projects") is.projects = body as string[];
      if (path === "/chatgpt") is.chatgpt = (body as { signIn: object | null }).signIn;
      if (path === "/lead") is.lead = (body as { lead: string }).lead;
      if (path === "/prepare") is.prepared++;
      if (path === "/called") return { ok: (is.called = is.linked && is.prepared > 0) };
      if (path === "/log") return { log: "== the machine\n== acme/shop\n== ready" };
      return {
        on: is.on,
        linked: is.linked,
        projects: is.projects,
        signIns: {
          claude: is.secrets.CLAUDE_TOKEN ? "subscription" : is.secrets.ANTHROPIC_API_KEY ? "key" : null,
          codex: is.secrets.OPENAI_API_KEY ? "key" : is.chatgpt ? "subscription" : null,
          github: !!is.secrets.GITHUB_TOKEN,
        },
        lead: is.lead,
        prepared: is.prepared ? { at: is.prepared, code: 0, failed: [], log: "" } : null,
      };
    },
    source: async () => "// the Worker",
    async chatgpt() {
      if (!is.approves) throw new Stopped("ChatGPT is not signed in. Try again.");
      return CHATGPT;
    },
    gh: async () => GITHUB,
    here: async () => ["acme/shop"],
    sleep: () => Bun.sleep(1),
    hub: "https://hub.example",
    recordFile: join(dir, "cloud.json"),
    stage: join(dir, "stage"),
  };
  return { is, world, gone: () => rmSync(dir, { recursive: true, force: true }) };
}
