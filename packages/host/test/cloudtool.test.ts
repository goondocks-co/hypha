// `hypha-host cloud`: what a person goes through to have a machine of their own in Cloudflare, with Cloudflare, the
// Worker and the keyboard stood in for. What the Worker does is tried on a real one.
import { expect, it } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cloud, type World } from "../src/cloudtool";

const ACCOUNT = "a".repeat(32),
  CLAUDE = `sk-ant-oat01-${"c".repeat(40)}`,
  API = `sk-ant-api03-${"k".repeat(40)}`,
  GITHUB = "gho_of-this-computer";

it("sets a machine up, keeps no sign-in on this computer, changes one, and takes the machine away", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hypha-cloud-")),
    recordFile = join(dir, "cloud.json"),
    said: string[] = [],
    answers: string[] = [],
    commands: string[] = [],
    secrets: Record<string, string> = {};
  let there = false,
    linked = false,
    projects: string[] = [],
    prepared = 0,
    called = false;
  const w: World = {
    async wrangler(args, o) {
      commands.push(args.join(" "));
      if (args[0] === "whoami")
        return { code: 0, out: JSON.stringify({ loggedIn: true, accounts: [{ id: ACCOUNT, name: "Mine" }] }) };
      if (args[0] === "deployments")
        return there ? { code: 0, out: "{}" } : { code: 1, out: "This Worker does not exist on your account" };
      if (args[0] === "deploy") {
        there = true;
        return {
          code: 0,
          out: "https://hypha-cloud.mine.workers.dev\nCurrent Version ID: 11111111-1111-4111-8111-111111111111",
        };
      }
      if (args[0] === "secret")
        for (const [name, value] of Object.entries(JSON.parse(o!.input!) as Record<string, string | null>))
          if (value === null) delete secrets[name];
          else secrets[name] = value;
      if (args[0] === "delete") there = false;
      return { code: 0, out: "" };
    },
    ask: async () => answers.shift() ?? null,
    say: (line) => void said.push(line),
    async call(r, path, body) {
      if (r.key !== secrets.KEY) throw new Error("404");
      if (path === "/link") return { say: "/hypha link ABCD-EFGH" };
      if (path === "/linked") return { linked: (linked = true) };
      if (path === "/projects") projects = body as string[];
      if (path === "/prepare") prepared++;
      if (path === "/called") return { ok: (called = linked && prepared > 0) };
      if (path === "/log") return { log: "== the machine\n== acme/shop\n== ready" };
      return {
        on: true,
        linked,
        projects,
        signIns: { claude: "subscription", github: true },
        prepared: prepared ? { at: prepared, code: 0, failed: [], log: "" } : null,
      };
    },
    source: async () => "// the Worker",
    gh: () => GITHUB,
    here: async () => ["acme/shop"],
    sleep: async () => {},
    hub: "https://hub.example",
    recordFile,
    stage: join(dir, "stage"),
  };
  const run = (command: string, ...typed: string[]) => (answers.splice(0, 99, ...typed), cloud(command.split(" "), w));

  try {
    // Said no: nothing is made.
    expect(await run("install", "n")).toBe(1);
    expect([there, existsSync(recordFile)]).toEqual([false, false]);

    expect(await run("install", "y", CLAUDE, "y", "acme/shop")).toBe(0);
    expect(secrets).toEqual({ KEY: expect.any(String), CLAUDE_TOKEN: CLAUDE, GITHUB_TOKEN: GITHUB });
    expect([projects, called]).toEqual([["acme/shop"], true]);
    expect(said.join("\n")).toContain("/hypha link ABCD-EFGH");

    // An API key in place of the subscription: the machine holds one of the two.
    expect(await run("signin claude", API)).toBe(0);
    expect(secrets).toEqual({ KEY: expect.any(String), ANTHROPIC_API_KEY: API, GITHUB_TOKEN: GITHUB });

    // No sign-in is said, given on a command line, or kept here.
    const seen = [...said, ...commands, readFileSync(recordFile, "utf8")].join("\n");
    for (const secret of [CLAUDE, API, GITHUB]) expect(seen).not.toContain(secret);

    // Another name than the machine's deletes nothing.
    expect(await run("remove", "yes")).toBe(1);
    expect(there).toBe(true);
    expect(await run("remove", "cloud")).toBe(0);
    expect([there, existsSync(recordFile)]).toEqual([false, false]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
