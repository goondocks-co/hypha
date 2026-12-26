import { describe, expect, it } from "bun:test";
import type { Project } from "../src/git";
import { remotes } from "../src/remotes";

const project = (name: string, remote = `git@example.test:${name}.git`): Project => ({
  name,
  path: `/code/${name}`,
  remote,
});

describe("trying ahead of time what a task needs of the machine", () => {
  /** A host's checks with made-up answers that a test changes, and a clock it moves. */
  function machine(here: Project[] = [project("acme/app"), project("acme/site")]) {
    const said = { git: null as string | null, gh: null as string | null },
      read: Record<string, string | null> = {},
      push: Record<string, string | null> = {},
      asked: string[] = [],
      logs: string[] = [];
    let at = 1_000_000,
      changes = 0;
    const r = remotes({
      projects: async () => here,
      ask: async (p) => (asked.push(`read ${p.name}`), read[p.name] ?? null),
      push: async (p) => (asked.push(`push ${p.name}`), push[p.name] ?? null),
      git: async () => (asked.push("git"), said.git),
      gh: async () => (asked.push("gh"), said.gh),
      changed: () => void changes++,
      now: () => at,
      log: (t) => logs.push(t),
    });
    return { r, said, read, push, asked, logs, later: (ms: number) => void (at += ms), changes: () => changes };
  }

  it("asks whether each remote would take a push, says which would not, and takes a task's own push as the answer", async () => {
    const m = machine();
    m.push["acme/site"] = "fatal: could not read Username for 'https://example.test': terminal prompts disabled";
    await m.r.check();
    expect(m.asked.filter((a) => a.startsWith("push")).toSorted()).toEqual(["push acme/app", "push acme/site"]);
    expect(m.r.unpushed()).toEqual([{ project: "acme/site", why: m.push["acme/site"] }]);
    expect(m.r.cannotPush("acme/site")).toBe(m.push["acme/site"]);
    expect(m.r.cannotPush("acme/app")).toBeNull();
    expect(m.r.cannotPush("acme/unknown")).toBeNull();
    // A task's push that the remote took clears it; one it refused says so, each once.
    m.r.pushed("acme/site", null);
    expect(m.r.unpushed()).toEqual([]);
    m.r.pushed("acme/app", "git push: made-up refusal");
    expect(m.r.unpushed()).toEqual([{ project: "acme/app", why: "git push: made-up refusal" }]);
  });

  it("never keeps a name or password that a remote's address holds", async () => {
    const m = machine([project("acme/app")]);
    m.push["acme/app"] =
      "fatal: unable to access 'https://example-user:made-up-password@example.test/acme/app.git/': The requested URL returned error: 403";
    await m.r.check();
    m.r.pushed("acme/site", "git push: fatal: 'https://made-up-token@example.test/acme/site.git' refused");
    const all = JSON.stringify([m.r.unpushed(), m.logs]);
    expect(all).not.toContain("made-up-password");
    expect(all).not.toContain("made-up-token");
    expect(m.r.cannotPush("acme/app")).toBe(
      "fatal: unable to access 'https://example.test/acme/app.git/': The requested URL returned error: 403",
    );
  });
});
