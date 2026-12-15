import { describe, expect, it } from "bun:test";
import type { Project } from "../src/git";
import { remotes } from "../src/remotes";

const project = (name: string, remote = `git@example.test:${name}.git`): Project => ({
  name,
  path: `/code/${name}`,
  remote,
});

describe("asking each project's remote when the host starts", () => {
  it("asks each once, shows the ones that failed with git's line, and asks those again only when told to", async () => {
    let here = [project("acme/app"), project("acme/site"), project("acme/docs")];
    const answers: Record<string, string | null> = { "acme/site": "git@example.test: Permission denied (publickey)." };
    const asked: string[] = [],
      logs: string[] = [];
    const r = remotes({
      projects: async () => here,
      ask: async (p) => {
        asked.push(p.name);
        return answers[p.name] ?? null;
      },
      log: (t) => logs.push(t),
    });
    expect(r.failing()).toEqual([]);
    await r.check();
    expect(asked.toSorted()).toEqual(["acme/app", "acme/docs", "acme/site"]);
    expect(r.failing()).toEqual([{ project: "acme/site", why: "git@example.test: Permission denied (publickey)." }]);
    expect(logs).toEqual([
      "acme/site: this machine could not read its remote with nobody present: git@example.test: Permission denied (publickey).",
    ]);

    // The minute's look: nothing is new, so nothing is asked.
    await r.check();
    expect(asked).toHaveLength(3);

    // The owner fixed it and saved the page: only the one that failed is asked again.
    answers["acme/site"] = null;
    await r.check(true);
    expect(asked.slice(3)).toEqual(["acme/site"]);
    expect(r.failing()).toEqual([]);
    expect(logs.at(-1)).toBe("acme/site: its remote can be read again");

    // A project found since, and one whose remote changed, are asked; one that is gone is forgotten.
    answers["acme/new"] = "made-up last line";
    here = [project("acme/app", "https://example.test/acme/app.git"), project("acme/site"), project("acme/new")];
    await r.check();
    expect(asked.slice(4).toSorted()).toEqual(["acme/app", "acme/new"]);
    expect(r.failing()).toEqual([{ project: "acme/new", why: "made-up last line" }]);
    here = [project("acme/app", "https://example.test/acme/app.git")];
    await r.check();
    expect(r.failing()).toEqual([]);
  });

  it("is not stopped by a question that throws, or by projects that cannot be listed", async () => {
    const r = remotes({
      projects: async () => [project("acme/app")],
      ask: async () => {
        throw new Error("made-up failure");
      },
    });
    await r.check();
    expect(r.failing()).toEqual([{ project: "acme/app", why: "made-up failure" }]);
    const none = remotes({
      projects: async () => {
        throw new Error("made-up failure");
      },
    });
    await none.check();
    expect(none.failing()).toEqual([]);
  });
});
