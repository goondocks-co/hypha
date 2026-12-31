// `hypha-host cloud`: what a person goes through to have a machine of their own in Cloudflare, with Cloudflare, the
// Worker and the keyboard stood in for. What the Worker does is tried on a real one.
import { expect, it } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { cloud } from "../src/cloudtool";
import { API, CHATGPT, CLAUDE, GITHUB, OPENAI, standin } from "./cloud-standin";

it("sets a machine up, keeps no sign-in on this computer, changes one, and takes the machine away", async () => {
  const { is, world, gone } = standin(),
    said: string[] = [],
    answers: string[] = [];
  const w = { ...world, ask: async () => answers.shift() ?? null, say: (line: string) => void said.push(line) };
  const run = (command: string, ...typed: string[]) => (answers.splice(0, 99, ...typed), cloud(command.split(" "), w));

  try {
    // Said no: nothing is made.
    expect(await run("install", "n")).toBe(1);
    expect([is.there, existsSync(w.recordFile)]).toEqual([false, false]);

    // Cloudflare does not take the sign-ins. The next install goes on from there, and asks for nothing but those.
    is.refuses = "not now";
    expect(await run("install", "y", CLAUDE, "", "y", "acme/shop")).toBe(1);
    is.refuses = "";
    expect(await run("install", CLAUDE, "", "y")).toBe(0);
    expect(is.commands.filter((c) => c.startsWith("deploy "))).toHaveLength(1);
    expect(is.secrets).toEqual({
      KEY: expect.any(String),
      CLAUDE_TOKEN: CLAUDE,
      CLAUDE_ENDS: expect.stringMatching(/^20\d\d-/),
      GITHUB_TOKEN: GITHUB,
    });
    expect([is.projects, is.called]).toEqual([["acme/shop"], true]);
    expect(said.join("\n")).toContain("/hypha link ABCD-EFGH");

    // An API key in place of the subscription, but not under work that runs on that: the machine holds one of the two.
    expect([await run("signin claude", API), is.secrets.CLAUDE_TOKEN]).toEqual([1, CLAUDE]);
    is.on = false;
    expect(await run("signin claude", API)).toBe(0);
    expect(is.secrets).toEqual({ KEY: expect.any(String), ANTHROPIC_API_KEY: API, GITHUB_TOKEN: GITHUB });
    // None for GitHub takes away the one it has.
    expect(await run("signin github", "n", "")).toBe(0);
    expect(is.secrets).toEqual({ KEY: expect.any(String), ANTHROPIC_API_KEY: API });
    // Codex beside it, on the person's ChatGPT plan. Not signed in at OpenAI's page, nothing changes. Then the host is
    // prepared again, which brings Codex, and a key takes the plan's place.
    is.approves = false;
    expect([await run("signin codex", "chatgpt"), is.chatgpt]).toEqual([1, null]);
    is.approves = true;
    const prepared = is.prepared;
    expect([await run("signin codex", "chatgpt"), is.chatgpt, is.prepared]).toEqual([0, CHATGPT, prepared + 1]);
    expect([await run("lead codex"), is.lead]).toEqual([0, "codex"]);
    expect(await run("signin codex", OPENAI)).toBe(0);
    expect([is.secrets.OPENAI_API_KEY, is.chatgpt]).toEqual([OPENAI, null]);
    is.on = true;
    // On, it goes on with the kind it has.
    expect([await run("signin codex", "chatgpt"), is.chatgpt]).toEqual([1, null]);

    // No sign-in is said, given on a command line, or kept here.
    const seen = [...said, ...is.commands, readFileSync(w.recordFile, "utf8")].join("\n");
    for (const secret of [CLAUDE, API, OPENAI, GITHUB, ...Object.values(CHATGPT)]) expect(seen).not.toContain(secret);

    // Of an earlier release, its Worker is brought to this one, but not under work that goes on there.
    const kept = JSON.parse(readFileSync(w.recordFile, "utf8"));
    writeFileSync(w.recordFile, JSON.stringify({ ...kept, release: "0.1.0" }));
    const deploys = () => is.commands.filter((c) => c.startsWith("deploy ")).length;
    expect([await run("update"), deploys()]).toEqual([0, 1]);
    is.on = false;
    expect([await run("update"), deploys()]).toEqual([0, 2]);
    expect(JSON.parse(readFileSync(w.recordFile, "utf8"))).toEqual(kept);

    // Another name than the machine's deletes nothing.
    expect(await run("remove", "yes")).toBe(1);
    expect(is.there).toBe(true);
    expect(await run("remove", "cloud")).toBe(0);
    expect([is.there, is.container, existsSync(w.recordFile)]).toEqual([false, false, false]);
  } finally {
    gone();
  }
});
