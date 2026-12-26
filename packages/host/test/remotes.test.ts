import { describe, expect, it } from "bun:test";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import type { Project } from "../src/git";
import { ghSignedIn, remotes } from "../src/remotes";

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

describe("trying ahead of time what a task needs of the machine", () => {
  const HOUR = 3_600_000;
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
    expect(m.logs).toEqual([
      `acme/site: this machine could not push to its remote with nobody present, so a task's commits stay here: ${m.push["acme/site"]}`,
    ]);
    expect(m.changes()).toBe(1);

    // A task's push that the remote took clears it; one it refused says so, each once.
    m.r.pushed("acme/site", null);
    expect(m.r.unpushed()).toEqual([]);
    expect(m.logs.at(-1)).toBe("acme/site: its remote takes a push again");
    m.r.pushed("acme/site", null);
    m.r.pushed("acme/app", "git push: made-up refusal");
    m.r.pushed("acme/app", "git push: made-up refusal");
    expect(m.r.unpushed()).toEqual([{ project: "acme/app", why: "git push: made-up refusal" }]);
    expect(m.logs).toHaveLength(3);
    expect(m.changes()).toBe(3);
  });

  it("does not ask one that cannot be read whether it would take a push", async () => {
    const m = machine([project("acme/app")]);
    m.read["acme/app"] = "made-up last line";
    await m.r.check();
    expect(m.asked).toEqual(["git", "read acme/app"]);
    expect(m.r.failing()).toEqual([{ project: "acme/app", why: "made-up last line" }]);
    expect(m.r.unpushed()).toEqual([]);
  });

  it("tries everything again about every hour, and what failed when the owner saves", async () => {
    const m = machine([project("acme/app")]);
    m.push["acme/app"] = "made-up refusal";
    await m.r.check();
    const first = m.asked.length;
    m.later(59 * 60_000);
    await m.r.check();
    expect(m.asked).toHaveLength(first);
    // Saved: what failed is tried again, and it is put right.
    m.push["acme/app"] = null;
    await m.r.check(true);
    expect(m.asked.slice(first)).toEqual(["read acme/app", "push acme/app"]);
    expect(m.r.unpushed()).toEqual([]);
    // An hour on, what worked is tried again too: a sign-in can stop working while the host runs.
    m.push["acme/app"] = "made-up refusal, later";
    m.later(HOUR);
    await m.r.check();
    expect(m.r.unpushed()).toEqual([{ project: "acme/app", why: "made-up refusal, later" }]);
  });

  describe("lightly: a sign-in belongs to a forge, not to a project", () => {
    const thirty = () => Array.from({ length: 30 }, (_, i) => project(`acme/p${String(i).padStart(2, "0")}`));
    const calls = (m: ReturnType<typeof machine>, from = 0) =>
      m.asked.slice(from).filter((a) => a !== "git" && a !== "gh");

    it("speaks to one forge one call at a time, and to two forges side by side", async () => {
      const here = [
          ...thirty().slice(0, 6),
          project("other/a", "https://forge.test/other/a.git"),
          project("other/b", "https://forge.test/other/b.git"),
        ],
        open: Record<string, number> = {},
        most: Record<string, number> = {};
      let together = 0;
      const call = async (p: Project) => {
        const host = p.remote.includes("forge.test") ? "forge.test" : "example.test";
        most[host] = Math.max(most[host] ?? 0, (open[host] = (open[host] ?? 0) + 1));
        together = Math.max(
          together,
          Object.values(open).reduce((a, b) => a + b, 0),
        );
        await Bun.sleep(5);
        open[host]!--;
        return null;
      };
      await remotes({ projects: async () => here, ask: call, push: call }).check();
      expect(most).toEqual({ "example.test": 1, "forge.test": 1 });
      expect(together).toBe(2);
    });

    it("tries every project at the start, then one per forge each hour, the one tried longest ago", async () => {
      const m = machine(thirty());
      await m.r.check();
      expect(calls(m)).toHaveLength(60); // thirty read, thirty asked whether they would take a push
      let from = m.asked.length;
      m.later(59 * 60_000);
      await m.r.check();
      expect(calls(m, from)).toEqual([]);
      m.later(60_000);
      await m.r.check();
      expect(calls(m, from)).toEqual(["read acme/p00", "push acme/p00"]);
      // The minute after: nothing. The hour after: the next one, so each is tried in its turn.
      from = m.asked.length;
      m.later(60_000);
      await m.r.check();
      expect(calls(m, from)).toEqual([]);
      m.later(HOUR);
      await m.r.check();
      expect(calls(m, from)).toEqual(["read acme/p01", "push acme/p01"]);
    });

    it("tries the others that worked on a forge only when the one that speaks for it fails", async () => {
      const m = machine(thirty().slice(0, 4));
      m.push["acme/p03"] = "remote: Permission to acme/p03.git denied to pat.";
      await m.r.check();
      const from = m.asked.length;
      // The sign-in ran out: the forge now says no to every push.
      for (const n of ["acme/p00", "acme/p01", "acme/p02"])
        m.push[n] = "fatal: could not read Username: terminal prompts disabled";
      m.later(HOUR);
      await m.r.check();
      expect(calls(m, from)).toEqual([
        "read acme/p00",
        "push acme/p00",
        "read acme/p01",
        "push acme/p01",
        "read acme/p02",
        "push acme/p02",
      ]);
      expect(m.r.unpushed().map((u) => u.project)).toEqual(["acme/p00", "acme/p01", "acme/p02", "acme/p03"]);
    });

    it("does not ask a forge every hour about a project it said no to, and asks again when the owner saves", async () => {
      const m = machine([project("acme/mine"), project("their/archived"), project("their/gone")]);
      m.push["their/archived"] = "remote: This repository was archived so it is read-only.";
      m.read["their/gone"] = "remote: Repository not found.";
      await m.r.check();
      let from = m.asked.length;
      for (let hour = 0; hour < 24; hour++) {
        m.later(HOUR);
        await m.r.check();
      }
      expect(new Set(calls(m, from))).toEqual(new Set(["read acme/mine", "push acme/mine"]));
      expect(calls(m, from)).toHaveLength(48);
      expect(m.r.unpushed()).toEqual([{ project: "their/archived", why: m.push["their/archived"] }]);
      from = m.asked.length;
      await m.r.check(true);
      expect(calls(m, from)).toEqual(["read their/archived", "push their/archived", "read their/gone"]);
    });

    it("does not make each project wait for a forge that is not answering, and asks them when it is back", async () => {
      const m = machine(thirty().slice(0, 5)),
        silence = "it did not answer within 20 seconds (example.test)";
      for (const p of thirty().slice(0, 5)) m.read[p.name] = silence;
      await m.r.check();
      // One was asked; the others are shown with its answer.
      expect(calls(m)).toEqual(["read acme/p00"]);
      expect(m.r.failing().map((f) => f.why)).toEqual(Array(5).fill(silence));
      expect(m.logs).toHaveLength(5);
      // An hour on it still does not answer: one call, no more.
      let from = m.asked.length;
      m.later(HOUR);
      await m.r.check();
      expect(calls(m, from)).toEqual(["read acme/p00"]);
      // And then it does.
      for (const p of thirty().slice(0, 5)) m.read[p.name] = null;
      from = m.asked.length;
      m.later(HOUR);
      await m.r.check();
      expect(calls(m, from).filter((c) => c.startsWith("read"))).toHaveLength(5);
      expect(m.r.failing()).toEqual([]);
    });

    it("tries the project a task is taken for at that moment, if its own answer is older than an hour", async () => {
      const m = machine(thirty().slice(0, 3));
      await m.r.check();
      let from = m.asked.length;
      await m.r.sure("acme/p02");
      expect(calls(m, from)).toEqual([]);
      // Two hours on, only p00 and p01 have spoken for the forge: p02's own answer is two hours old.
      m.later(HOUR);
      await m.r.check();
      m.later(HOUR);
      await m.r.check();
      m.push["acme/p02"] = "remote: Permission to acme/p02.git denied to pat.";
      from = m.asked.length;
      await m.r.sure("acme/p02");
      expect(calls(m, from)).toEqual(["read acme/p02", "push acme/p02"]);
      expect(m.r.cannotPush("acme/p02")).toBe(m.push["acme/p02"]);
      // And one this host has no checkout of is nothing to try.
      await m.r.sure("acme/unknown");
      expect(calls(m, from)).toHaveLength(2);
    });
  });

  it("does not make a task that is taken wait for the look at every other project", async () => {
    const asked: string[] = [],
      waits: (() => void)[] = [];
    const r = remotes({
      projects: async () => [project("acme/a"), project("acme/b"), project("acme/c")],
      ask: (p) => {
        asked.push(p.name);
        return new Promise((done) => waits.push(() => done(null)));
      },
    });
    const next = async (n: number) => {
      while (waits.length < n) await Bun.sleep(1);
      waits[n - 1]!();
    };
    const look = r.check();
    while (!asked.length) await Bun.sleep(1);
    let sure = false;
    const task = r.sure("acme/c").then(() => (sure = true));
    await next(1);
    await next(2);
    await task;
    // Only the call under way came before it, and the look does not ask it a second time.
    expect([sure, asked]).toEqual([true, ["acme/a", "acme/c", "acme/b"]]);
    await next(3);
    await look;
    expect(asked).toHaveLength(3);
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

  it("says when git does not run, asks nothing else until it does, and looks again every minute", async () => {
    const m = machine([project("acme/app")]);
    m.said.git = "no `git` program was found on this host's PATH";
    await m.r.check();
    expect(m.r.git()).toBe(m.said.git);
    expect(m.asked).toEqual(["git"]);
    expect(m.logs).toEqual([`this machine cannot run git, so it takes no work: ${m.said.git}`]);
    m.later(60_000);
    await m.r.check();
    expect(m.asked).toEqual(["git", "git"]);
    expect(m.logs).toHaveLength(1);
    // Installed since.
    m.said.git = null;
    m.later(60_000);
    await m.r.check();
    expect(m.r.git()).toBeNull();
    expect(m.logs.at(-1)).toBe("git runs again: this machine takes work");
    expect(m.asked.slice(3)).toEqual(["read acme/app", "push acme/app"]);
    // And one that runs is asked again only in an hour.
    m.later(60_000);
    await m.r.check();
    expect(m.asked.filter((a) => a === "git")).toHaveLength(3);
  });

  it("asks whether gh is signed in only for a host with a project on GitHub, and says why a pull request cannot be opened", async () => {
    const elsewhere = machine();
    elsewhere.said.gh = "made-up reason";
    await elsewhere.r.check();
    expect(elsewhere.asked).not.toContain("gh");
    expect(elsewhere.r.gh()).toBeNull();

    const hub = "https://github.com/acme/app.git",
      m = machine([project("acme/app", hub), project("acme/site")]);
    m.said.gh = "`gh` is not signed in to github.com here";
    await m.r.check();
    expect(m.r.gh()).toBe(m.said.gh);
    expect(m.r.noPullRequest(hub)).toBe(m.said.gh);
    expect(m.r.noPullRequest("git@github.com:acme/app.git")).toBe(m.said.gh);
    // Another forge is left alone: nothing is known of how a pull request is opened there.
    expect(m.r.noPullRequest("git@example.test:acme/site.git")).toBeNull();
    expect(m.logs).toEqual([
      `pull requests: a task of the owner's that runs outside the sandbox opens none from here: ${m.said.gh}`,
    ]);
    // It asks the network, so one that failed is asked again when the owner saves or in an hour, not every minute.
    m.later(60_000);
    await m.r.check();
    expect(m.asked.filter((a) => a === "gh")).toHaveLength(1);
    m.said.gh = null;
    await m.r.check(true);
    expect(m.r.noPullRequest(hub)).toBeNull();
    expect(m.logs.at(-1)).toBe("pull requests: `gh` is signed in again");
  });

  it.skipIf(process.platform === "win32")(
    "reads only how gh's status command ends, and says when there is no gh",
    async () => {
      const bin = mkdtempSync(join(tmpdir(), "hypha-gh-")),
        gh = (script: string) => {
          writeFileSync(join(bin, "gh"), `#!/bin/sh\n${script}\n`);
          chmodSync(join(bin, "gh"), 0o755);
        },
        env = { PATH: `${bin}${delimiter}/usr/bin${delimiter}/bin` };
      gh('[ "$1 $2 $3 $4" = "auth status --hostname github.com" ] || exit 9; exit 0');
      expect(await ghSignedIn(env)).toBeNull();
      gh("echo made-up-token; exit 1");
      expect(await ghSignedIn(env)).toBe(
        "`gh` is not signed in to github.com here (`gh auth status --hostname github.com` ended with code 1)",
      );
      gh("sleep 5");
      expect(await ghSignedIn(env, 200)).toBe("`gh auth status` did not answer within 0 seconds");
      expect(await ghSignedIn({ PATH: mkdtempSync(join(tmpdir(), "hypha-none-")) })).toBe(
        "no `gh` program was found on this host's PATH",
      );
    },
  );
});
