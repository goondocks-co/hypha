import type { TaskState } from "@hypha/protocol";
import { describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  branchOf,
  collect,
  found,
  git,
  handBack,
  hostOf,
  nameOf,
  prepare,
  projects,
  reachable,
  remember,
  share,
  sweep,
  unattended,
} from "../src/git";
import { inSh } from "./shell";

const sh = (cwd: string, ...args: string[]) => {
  const r = Bun.spawnSync(["git", "-C", cwd, ...args], {
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "T",
      GIT_AUTHOR_EMAIL: "t@example.test",
      GIT_COMMITTER_NAME: "T",
      GIT_COMMITTER_EMAIL: "t@example.test",
    },
  });
  if (r.exitCode) throw new Error(r.stderr.toString());
  return r.stdout.toString().trim();
};
const commit = (dir: string, file: string, text: string) => {
  writeFileSync(join(dir, file), text);
  sh(dir, "add", "-A");
  sh(dir, "commit", "-q", "-m", `add ${file}`);
};

/** A remote (a bare repository standing in for one), and a person's checkout of it. */
function world() {
  const top = mkdtempSync(join(tmpdir(), "hypha-git-")),
    remote = join(top, "remotes", "acme", "app.git"),
    checkout = join(top, "code", "app");
  sh(top, "init", "-q", "--bare", "-b", "main", remote);
  sh(top, "clone", "-q", remote, checkout);
  sh(checkout, "config", "user.name", "Pat Example");
  sh(checkout, "config", "user.email", "pat@example.test");
  commit(checkout, "README.md", "hello\n");
  sh(checkout, "push", "-q", "origin", "main");
  return { top, remote, checkout, project: { name: "acme/app", path: checkout, remote } };
}

describe("projects", () => {
  it("names a project from its remote, whatever the address looks like", () => {
    for (const r of [
      "git@example.test:acme/app.git",
      "https://example.test/acme/app",
      "ssh://git@example.test/acme/app.git/",
      "/srv/git/acme/app.git",
    ])
      expect(nameOf(r)).toBe("acme/app");
  });
  it("finds the checkouts under a folder", async () => {
    const w = world();
    expect(await projects([join(w.top, "code")])).toEqual([w.project]);
  });
  it("says which folder it could not look in and why, and still finds the projects in the others", async () => {
    const w = world(),
      file = join(w.top, "notes.txt");
    writeFileSync(file, "not a folder\n");
    const r = await found([file, join(w.top, "gone"), "code", join(w.top, "code")]);
    expect(r.projects).toEqual([w.project]);
    expect(r.unread).toEqual([
      { folder: file, why: "it is a file, not a folder" },
      { folder: join(w.top, "gone"), why: "there is no such folder" },
      { folder: "code", why: "give the folder's full path, from the top" },
    ]);
    expect(await projects([file, join(w.top, "code")])).toEqual([w.project]);
  });
});

describe("git with nobody present", () => {
  it("lets nothing ask a question, and leaves the owner's own choice of ssh as it is", () => {
    expect(unattended({ PATH: "/usr/bin" }, "")).toEqual({
      PATH: "/usr/bin",
      GIT_SSH_COMMAND: "ssh -o BatchMode=yes",
      GIT_TERMINAL_PROMPT: "0",
      GCM_INTERACTIVE: "never",
    });
    // Theirs, wherever they said it: nothing is put in its place or added to it.
    expect(unattended({ GIT_SSH_COMMAND: "ssh -i ~/.ssh/work" }, "").GIT_SSH_COMMAND).toBe("ssh -i ~/.ssh/work");
    expect(unattended({ GIT_SSH: "/usr/local/bin/my-ssh" }, "").GIT_SSH_COMMAND).toBeUndefined();
    expect(unattended({}, "ssh -F ~/.ssh/other").GIT_SSH_COMMAND).toBeUndefined();
    expect(unattended({ GIT_TERMINAL_PROMPT: "1", GCM_INTERACTIVE: "always" }, "x")).toMatchObject({
      GIT_TERMINAL_PROMPT: "0",
      GCM_INTERACTIVE: "never",
    });
  });

  it("knows which machine a remote is on, and that a folder is on none", () => {
    expect(hostOf("git@example.test:acme/app.git")).toBe("example.test");
    expect(hostOf("example.test:acme/app.git")).toBe("example.test");
    expect(hostOf("ssh://git@example.test:2222/acme/app.git")).toBe("example.test");
    expect(hostOf("https://someone:made-up-password@example.test/acme/app.git")).toBe("example.test");
    expect(hostOf("https://[2001:db8::1]:8443/acme/app.git")).toBe("[2001:db8::1]");
    for (const folder of ["/code/app.git", "./app.git", "C:\\code\\app.git", "C:/code/app.git", "file:///code/app.git"])
      expect(hostOf(folder)).toBeNull();
  });

  describe("when the remote never answers", () => {
    // An ssh that waits, as a real one waits for a passphrase nobody is there to type. It outlives git, and
    // holds git's output open while it does: a call that waited for that output would wait as long.
    const waiting = { GIT_SSH_COMMAND: 'sh -c "sleep 6"' };
    const withEnv = async <T>(vars: Record<string, string>, body: () => Promise<T>): Promise<T> => {
      const before = Object.keys(vars).map((k) => [k, process.env[k]] as const);
      Object.assign(process.env, vars);
      try {
        return await body();
      } finally {
        for (const [k, v] of before) {
          if (v === undefined) delete process.env[k];
          else process.env[k] = v;
        }
      }
    };

    it("says it ran out of time and which machine it was waiting for, not that git ended with a number", async () => {
      const w = world();
      sh(w.checkout, "remote", "set-url", "origin", "ssh://git@example.test/acme/app.git");
      const began = Date.now();
      const said = await withEnv(waiting, () =>
        git(w.checkout, ["ls-remote", "--symref", "origin", "HEAD"], 1_000).then(
          () => "it answered",
          (e) => String(e.message),
        ),
      );
      expect(said).toBe("git ls-remote: timed out after 1 s waiting for example.test");
      expect(Date.now() - began).toBeLessThan(5_000); // not the six seconds its ssh went on for
    }, 20_000);

    it("says the same of a project whose remote is asked when the host starts, and nothing of one that answers", async () => {
      const w = world();
      expect(await reachable(w.project)).toBeNull();
      const far = { ...w.project, remote: "git@example.test:acme/app.git" };
      expect(await withEnv(waiting, () => reachable(far, 1_000))).toBe(
        "it did not answer within 1 seconds (example.test)",
      );
      // One that answers no: git's own last line.
      expect(await reachable({ ...w.project, remote: join(w.top, "no-such.git") })).toMatch(
        /repository|does not exist|not found/i,
      );
    }, 20_000);
  });
});

describe("a task's copy", () => {
  it("starts on its own branch from the project's base, in the owner's name, apart from their checkout", async () => {
    const w = world(),
      work = await prepare(w.project, "T-12", join(w.top, "tasks", "T-12"));
    expect(work).toMatchObject({ branch: "hypha/t-12", base: "main", resumed: false });
    expect(sh(work.dir, "rev-parse", "--abbrev-ref", "HEAD")).toBe("hypha/t-12");
    expect(sh(work.dir, "config", "user.name")).toBe("Pat Example");
    expect(sh(work.dir, "remote", "get-url", "origin")).toBe(w.remote);
    expect(existsSync(join(work.dir, "README.md"))).toBe(true);
    expect(await collect(work)).toMatchObject({ ahead: 0, log: [] });
  });

  it("gives a URL remote in the task copy a credential-free display address", async () => {
    const w = world();
    const display = "https://example.test/acme/app.git";
    const remote = "https://example-user:placeholder@example.test/acme/app.git";
    const previous = {
      count: process.env.GIT_CONFIG_COUNT,
      key: process.env.GIT_CONFIG_KEY_0,
      value: process.env.GIT_CONFIG_VALUE_0,
    };
    try {
      process.env.GIT_CONFIG_COUNT = "1";
      process.env.GIT_CONFIG_KEY_0 = `url.${w.remote}.insteadOf`;
      process.env.GIT_CONFIG_VALUE_0 = remote;
      const work = await prepare({ ...w.project, remote }, "T-20", join(w.top, "tasks", "T-20"));
      expect(sh(work.dir, "config", "remote.origin.url")).toBe(display);
      expect(sh(work.hostGit, "config", "remote.origin.url")).toBe(remote);
    } finally {
      for (const [key, value] of [
        ["GIT_CONFIG_COUNT", previous.count],
        ["GIT_CONFIG_KEY_0", previous.key],
        ["GIT_CONFIG_VALUE_0", previous.value],
      ] as const) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it("starts from what the remote has, not what the checkout happens to hold", async () => {
    const w = world(),
      other = join(w.top, "other");
    sh(w.top, "clone", "-q", w.remote, other);
    sh(other, "config", "user.name", "O");
    sh(other, "config", "user.email", "o@example.test");
    commit(other, "later.txt", "x");
    sh(other, "push", "-q", "origin", "main");
    const work = await prepare(w.project, "T-13", join(w.top, "tasks", "T-13"));
    expect(existsSync(join(work.dir, "later.txt"))).toBe(true);
  });

  it("shares its branch and its workers' branches with the remote, and nothing else", async () => {
    const w = world(),
      work = await prepare(w.project, "T-14", join(w.top, "tasks", "T-14"));
    commit(work.dir, "a.txt", "a");
    sh(work.dir, "branch", "hypha/t-14.api");
    sh(work.dir, "branch", "something-else");
    const now = await share(work);
    expect(now.ahead).toBe(1);
    expect(now.log[0]).toEndWith("add a.txt");
    expect(sh(w.remote, "for-each-ref", "--format=%(refname:short)").split("\n").sort()).toEqual([
      "hypha/t-14",
      "hypha/t-14.api",
      "main",
    ]);
  });

  it("is picked up where it was left, on another machine", async () => {
    const w = world(),
      first = await prepare(w.project, "T-15", join(w.top, "tasks", "one"));
    commit(first.dir, "half.txt", "half");
    await share(first);
    const second = await prepare(w.project, "T-15", join(w.top, "tasks", "two"));
    expect(second.resumed).toBe(true);
    expect(existsSync(join(second.dir, "half.txt"))).toBe(true);
    expect((await collect(second)).ahead).toBe(1);
  });

  it("keeps what an earlier run on this machine committed and never shared", async () => {
    const w = world(),
      root = join(w.top, "tasks", "T-19"),
      first = await prepare(w.project, "T-19", root);
    commit(first.dir, "unshared.txt", "x");
    const again = await prepare(w.project, "T-19", root); // the host died and the task came back
    expect(again.resumed).toBe(true);
    expect(existsSync(join(again.dir, "unshared.txt"))).toBe(true);
    expect((await share(again)).ahead).toBe(1);
    expect(existsSync(`${root}.before`)).toBe(false);
  });

  it("does not overwrite what another machine has put on the branch since", async () => {
    const w = world(),
      first = await prepare(w.project, "T-18", join(w.top, "tasks", "one"));
    commit(first.dir, "mine.txt", "1");
    await share(first);
    const second = await prepare(w.project, "T-18", join(w.top, "tasks", "two"));
    commit(second.dir, "theirs.txt", "2");
    await share(second);
    commit(first.dir, "late.txt", "3"); // the first machine was only cut off, and comes back
    await expect(share(first)).rejects.toThrow();
    expect(sh(w.remote, "log", "--format=%s", "-1", "hypha/t-18")).toBe("add theirs.txt");
    commit(second.dir, "more.txt", "4");
    expect((await share(second)).ahead).toBe(3);
  });

  it("gives the person's checkout the branch without touching their work tree", async () => {
    const w = world(),
      work = await prepare(w.project, "T-16", join(w.top, "tasks", "T-16"));
    commit(work.dir, "b.txt", "b");
    await collect(work);
    expect(await handBack(w.project, work)).toBe(true);
    expect(sh(w.checkout, "log", "--format=%s", "-1", branchOf("T-16"))).toBe("add b.txt");
    expect(sh(w.checkout, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
    expect(existsSync(join(w.checkout, "b.txt"))).toBe(false);
  });

  it("does not run what the lead's copy tells git to run", async () => {
    const w = world(),
      work = await prepare(w.project, "T-17", join(w.top, "tasks", "T-17")),
      mark = join(w.top, "ran");
    commit(work.dir, "c.txt", "c");
    // Settings and hooks in the lead's copy that would run a program if the host used git inside it.
    for (const key of [
      "core.fsmonitor",
      "core.sshCommand",
      "core.pager",
      "uploadpack.packObjectsHook",
      "credential.helper",
    ])
      sh(work.dir, "config", key, `touch ${inSh(mark)}; false`);
    for (const hook of ["pre-push", "post-checkout", "reference-transaction", "pre-auto-gc"]) {
      writeFileSync(join(work.dir, ".git", "hooks", hook), `#!/bin/sh\ntouch ${inSh(mark)}\n`, { mode: 0o755 });
    }
    expect((await share(work)).ahead).toBe(1);
    expect(await handBack(w.project, work)).toBe(true);
    expect(existsSync(mark)).toBe(false);
  });
});

describe("clearing up", () => {
  const heads = (remote: string) =>
    sh(remote, "for-each-ref", "--format=%(refname:short)", "refs/heads").split("\n").filter(Boolean).sort();
  // A task with one commit on its branch and one on a worker's, both on the remote, and noted.
  async function done(task: string) {
    const w = world(),
      work = await prepare(w.project, task, join(w.top, "tasks", task)),
      ledger = join(w.top, "tasks", "shared");
    commit(work.dir, "feature.txt", "x\n");
    sh(work.dir, "branch", `${work.branch}.helper`);
    await share(work);
    remember(ledger, w.project, work);
    const problems: string[] = [];
    const run = (state: TaskState, o: { age?: number; running?: boolean } = {}) =>
      sweep(ledger, {
        log: (p) => problems.push(p),
        stateOf: async () => ({ state, updatedAt: Date.now() - (o.age ?? 0) }),
        running: () => !!o.running,
        keepMs: 7 * 86_400_000,
        scratch: join(w.top, "sweep"),
      });
    return { ...w, work, ledger, run, problems };
  }

  it("leaves a completed task's branches until its work is in the default branch, then removes them", async () => {
    const t = await done("T-30");
    expect(await t.run("completed")).toEqual([]);
    expect(heads(t.remote)).toEqual(["hypha/t-30", "hypha/t-30.helper", "main"]);
    // Squashed in, as a pull request often is: a different commit, the same content.
    commit(t.checkout, "feature.txt", "x\n");
    sh(t.checkout, "push", "-q", "origin", "main");
    expect(await t.run("working")).toEqual([]); // not while it is still going somewhere
    expect(await t.run("completed", { running: true })).toEqual([]);
    expect(await t.run("completed")).toEqual([
      { task: "T-30", project: "acme/app", branches: ["hypha/t-30", "hypha/t-30.helper"], why: "merged" },
    ]);
    expect(t.problems).toEqual([]);
    expect(heads(t.remote)).toEqual(["main"]);
    expect(existsSync(join(t.ledger, "T-30.json"))).toBe(false);
    expect(existsSync(join(t.checkout, ".git", "refs", "sweep"))).toBe(false); // the owner's checkout was only read
  });

  it("clears the ledger when the task branches are gone", async () => {
    const t = await done("T-33");
    sh(t.checkout, "push", "-q", "origin", "--delete", t.work.branch, `${t.work.branch}.helper`);
    expect(await t.run("completed")).toEqual([]);
    expect(existsSync(join(t.ledger, "T-33.json"))).toBe(false);
  });

  it("sweeps remaining worker branches after the completed task branch is gone", async () => {
    const t = await done("T-34");
    sh(t.checkout, "push", "-q", "origin", "--delete", t.work.branch);
    expect(await t.run("completed")).toEqual([
      { task: "T-34", project: "acme/app", branches: [`${t.work.branch}.helper`], why: "merged" },
    ]);
    expect(heads(t.remote)).toEqual(["main"]);
    expect(existsSync(join(t.ledger, "T-34.json"))).toBe(false);
  });

  it("keeps a failed task's branches for a while, then removes them", async () => {
    const t = await done("T-31");
    expect(await t.run("failed", { age: 6 * 86_400_000 })).toEqual([]);
    expect((await t.run("canceled", { age: 8 * 86_400_000 }))[0]).toMatchObject({
      why: "expired",
      branches: ["hypha/t-31", "hypha/t-31.helper"],
    });
    expect(heads(t.remote)).toEqual(["main"]);
  });

  it("never removes a branch someone else has moved on, or one it did not put there", async () => {
    const t = await done("T-32"),
      other = join(t.top, "other");
    sh(t.top, "clone", "-q", "--branch", "hypha/t-32", t.remote, other);
    sh(other, "config", "user.name", "Sam Example");
    sh(other, "config", "user.email", "sam@example.test");
    commit(other, "more.txt", "y\n");
    sh(other, "push", "-q", "origin", "hypha/t-32", "hypha/t-32:hypha/t-99");
    expect((await t.run("failed", { age: 30 * 86_400_000 }))[0]!.branches).toEqual(["hypha/t-32.helper"]);
    expect(heads(t.remote)).toEqual(["hypha/t-32", "hypha/t-99", "main"]);
  });
});
