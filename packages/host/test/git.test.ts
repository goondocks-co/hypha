import { type TaskState } from "@hypha/protocol";
import { describe, expect, it } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  bringAlong,
  branchOf,
  collect,
  handBack,
  prepare,
  pushable,
  remember,
  share,
  sweep,
  unattended,
} from "../src/git";
import { repositories } from "./lead";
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
  return sh(dir, "rev-parse", "HEAD");
};

describe("git with nobody present", () => {
  it("lets nothing ask a question, and leaves the owner's own choice of ssh as it is", () => {
    const env = unattended({ PATH: "/usr/bin", GIT_TERMINAL_PROMPT: "1", GCM_INTERACTIVE: "always" }, "");
    expect(env).toMatchObject({ GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" });
    expect(env.GIT_SSH_COMMAND).toContain("BatchMode=yes");
    // Theirs, wherever they said it: nothing is put in its place or added to it.
    expect(unattended({ GIT_SSH_COMMAND: "ssh -i ~/.ssh/work" }, "").GIT_SSH_COMMAND).toBe("ssh -i ~/.ssh/work");
    expect(unattended({ GIT_SSH: "/usr/local/bin/my-ssh" }, "").GIT_SSH_COMMAND).toBeUndefined();
    expect(unattended({}, "ssh -F ~/.ssh/other").GIT_SSH_COMMAND).toBeUndefined();
  });
});

describe("trying, before a task needs it, what a task needs of git", () => {
  it("asks a remote whether it would take a push, and sends and leaves nothing", async () => {
    const w = repositories(),
      scratch = join(w.top, "state", "push-check.git"),
      refs = (dir: string) => sh(dir, "for-each-ref", "--format=%(refname) %(objectname)"),
      before = { remote: refs(w.remote), checkout: refs(w.checkout), config: sh(w.checkout, "config", "--list") };
    expect(await pushable(w.project, scratch)).toBeNull();
    // Nothing reached the remote, and the person's checkout was not gone into.
    expect(refs(w.remote)).toBe(before.remote);
    expect(refs(w.checkout)).toBe(before.checkout);
    expect(sh(w.checkout, "config", "--list")).toBe(before.config);
    expect(sh(w.checkout, "status", "--porcelain")).toBe("");
    // One that is not there says so in git's words.
    expect(await pushable({ ...w.project, remote: join(w.top, "no-such.git") }, scratch)).toMatch(
      /repository|does not exist|not found/i,
    );
  });
});

describe("a task's copy", () => {
  it("shares its branch and its workers' branches with the remote, and nothing else", async () => {
    const w = repositories(),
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

  it("puts an earlier run's copy back as it was when the new copy cannot be made", async () => {
    const w = repositories(),
      root = join(w.top, "tasks", "T-49"),
      first = await prepare(w.project, "T-49", root);
    commit(first.dir, "unshared.txt", "x");
    // The task comes back while the remote cannot be reached.
    const away = { ...w.project, remote: join(w.top, "nowhere.git") };
    await expect(prepare(away, "T-49", root)).rejects.toThrow();
    expect(existsSync(join(root, "work", "unshared.txt"))).toBe(true);
    expect(existsSync(`${root}.before`)).toBe(false);
    // And again when it can: what was committed and never shared is still brought in.
    const again = await prepare(w.project, "T-49", root);
    expect(again.resumed).toBe(true);
    expect(existsSync(join(again.dir, "unshared.txt"))).toBe(true);
    expect((await share(again)).ahead).toBe(1);
    expect(existsSync(`${root}.before`)).toBe(false);
  });

  it("does not overwrite what another machine has put on the branch since", async () => {
    const w = repositories(),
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

  it("goes on top of its own push when that one arrives late, and never over another machine's", async () => {
    const w = repositories(),
      work = await prepare(w.project, "T-3", join(w.top, "tasks", "T-3"));
    commit(work.dir, "a.txt", "a\n");
    let sent = "";
    const cut = () => {
      sent = JSON.stringify(work);
      throw new Error("the run has ended");
    };
    await expect(share(work, undefined, cut)).rejects.toThrow("has ended");
    // The next run looks, and only then does what the one before had sent arrive.
    const next = JSON.parse(sent) as typeof work;
    commit(next.dir, "b.txt", "b\n");
    const [late] = next.sent!["hypha/t-3"]!;
    let looked = 0;
    await share(next, undefined, () => {
      if (!looked++) sh(next.hostGit, "push", "-q", w.remote, `${late}:refs/heads/hypha/t-3`);
    });
    expect(sh(w.remote, "log", "--format=%s", "-2", "hypha/t-3")).toBe("add b.txt\nadd a.txt");
    // Another machine's is still another machine's.
    commit(next.dir, "c.txt", "c\n");
    sh(w.remote, "update-ref", "refs/heads/hypha/t-3", "refs/heads/main");
    await expect(share(next)).rejects.toThrow("stale info");
  });

  it("gives the person's checkout the branch without touching their work tree", async () => {
    const w = repositories(),
      work = await prepare(w.project, "T-16", join(w.top, "tasks", "T-16"));
    commit(work.dir, "b.txt", "b");
    await collect(work);
    expect(await handBack(w.project, work)).toBe(true);
    expect(sh(w.checkout, "log", "--format=%s", "-1", branchOf("T-16"))).toBe("add b.txt");
    expect(sh(w.checkout, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
    expect(existsSync(join(w.checkout, "b.txt"))).toBe(false);
  });

  // A finished task's branch, with one commit, as the machine that ran it left it: on the remote when that
  // machine shares, otherwise in the person's checkout.
  async function ended(w: ReturnType<typeof repositories>, task: string, file: string, shared = true) {
    const work = await prepare(w.project, task, join(w.top, "tasks", task));
    commit(work.dir, file, task);
    if (shared) await share(work);
    else {
      await collect(work);
      expect(await handBack(w.project, work)).toBe(true);
    }
    return sh(work.hostGit, "rev-parse", `refs/heads/${work.branch}`);
  }

  it("takes a branch to start from as the remote has it, and from the person's checkout when the remote has none", async () => {
    const w = repositories(),
      local = await ended(w, "T-43", "local.txt", false);
    expect(sh(w.remote, "branch", "--list", "hypha/t-43")).toBe("");
    const work = await prepare(w.project, "T-44", join(w.top, "tasks", "T-44"), ["hypha/t-43"]);
    expect(work.baseAt).toBe(local);
    expect(existsSync(join(work.dir, "local.txt"))).toBe(true);
    // The checkout holds an older copy of a branch that has since moved on at the remote: the remote's is used.
    const other = join(w.top, "other");
    sh(w.top, "clone", "-q", "--branch", "hypha/t-43", w.checkout, other);
    sh(other, "config", "user.name", "O");
    sh(other, "config", "user.email", "o@example.test");
    commit(other, "later.txt", "x");
    sh(other, "push", "-q", w.remote, "hypha/t-43");
    const next = await prepare(w.project, "T-45", join(w.top, "tasks", "T-45"), ["hypha/t-43"]);
    expect(next.baseAt).toBe(sh(other, "rev-parse", "HEAD"));
    expect(existsSync(join(next.dir, "later.txt"))).toBe(true);
  });

  /** A task that changes finished work, whose branches are these, the latest first. */
  const change = (w: ReturnType<typeof repositories>, task: string, branches: string[], here = false) =>
    prepare(w.project, task, join(w.top, "tasks", task), [], undefined, undefined, undefined, {
      branches: branches.map((x) => `hypha/${x}`),
      here,
    });
  const at = (repo: string, ref: string) => sh(repo, "rev-parse", ref);

  /** What became of the finished work's branches. */
  const along = async (w: Awaited<ReturnType<typeof change>>) => {
    const { at: _, refused, ...is } = await bringAlong(w);
    return { ...is, ...(refused.length && { refused }) };
  };
  /** Somebody else adds a commit to a branch at the remote. */
  const review = (w: ReturnType<typeof repositories>, branch: string) => {
    sh(w.checkout, "fetch", "-q", "origin", `+${branch}:review`);
    sh(w.checkout, "switch", "-q", "review");
    const theirs = commit(w.checkout, "theirs.txt", "t");
    sh(w.checkout, "push", "-q", "origin", `review:${branch}`);
    sh(w.checkout, "switch", "-q", "main");
    return theirs;
  };

  it("leaves alone what somebody added meanwhile, and gives it to the next change to merge", async () => {
    const w = repositories();
    await ended(w, "T-50", "one.txt");
    const begun = await change(w, "T-51", ["t-50"]);
    commit(begun.dir, "two.txt", "2");
    await share(begun);
    const theirs = review(w, "hypha/t-50");
    expect(await along(begun)).toEqual({ moved: [], left: ["hypha/t-50"] });
    expect(at(w.remote, "hypha/t-50")).toBe(theirs);
    // The next change has both: what it does not start from is there to be merged.
    const next = await change(w, "T-52", ["t-51", "t-50"]);
    expect(next.from).toEqual(["hypha/t-51", "hypha/t-50"]);
    sh(next.dir, "merge", "-q", "--no-edit", "origin/hypha/t-50");
    await share(next);
    expect(await along(next)).toEqual({ moved: ["hypha/t-50", "hypha/t-51"], left: [] });
  });

  it("does not run what the lead's copy tells git to run", async () => {
    const w = repositories(),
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
  // Both branches are on the remote. The lead may have left the only new commit on its helper's branch.
  async function done(task: string, helperOnly?: "ordinary" | "handoff") {
    const w = repositories();
    const checkpoint =
      helperOnly === "handoff"
        ? { branch: "save/storage", commit: sh(w.checkout, "rev-parse", "HEAD"), taken: false }
        : undefined;
    if (checkpoint) sh(w.checkout, "push", "-q", "origin", "HEAD:refs/heads/save/storage");
    const work = await prepare(w.project, task, join(w.top, "tasks", task), [], undefined, undefined, checkpoint),
      ledger = join(w.top, "tasks", "shared");
    if (helperOnly) sh(work.dir, "switch", "-qc", `${work.branch}.helper`);
    commit(work.dir, "feature.txt", "x\n");
    if (!helperOnly) sh(work.dir, "branch", `${work.branch}.helper`);
    await share(work);
    remember(ledger, w.project, work);
    const problems: string[] = [];
    const run = (state: TaskState, o: { age?: number; running?: boolean; handoff?: "open" | "over" } = {}) =>
      sweep(ledger, {
        log: (p) => problems.push(p),
        stateOf: async () => ({
          state,
          updatedAt: Date.now() - (o.age ?? 0),
          ...(checkpoint && { handoff: o.handoff ?? "open" }),
        }),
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

  it("keeps the only copy of a helper's work when the task branch never advanced", async () => {
    const t = await done("T-35", "ordinary"),
      helper = t.work.branch + ".helper";
    expect(await t.run("completed")).toEqual([]);
    expect(heads(t.remote)).toContain(helper);
    commit(t.checkout, "feature.txt", "x\n");
    sh(t.checkout, "push", "-q", "origin", "main");
    expect((await t.run("completed"))[0]?.branches).toEqual([t.work.branch, helper]);
  });

  it("keeps the branches listed for handback until the owner takes back or closes the handoff", async () => {
    const t = await done("T-36", "handoff");
    commit(t.checkout, "feature.txt", "x\n");
    sh(t.checkout, "push", "-q", "origin", "main");
    expect(await t.run("completed")).toEqual([]);
    expect(await t.run("failed", { age: 8 * 86_400_000 })).toEqual([]);
    expect((await t.run("completed", { handoff: "over" }))[0]?.branches).toContain(t.work.branch + ".helper");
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

it("takes exactly the handoff commit on the remote branch, even after a later push", async () => {
  const w = repositories();
  sh(w.checkout, "switch", "-qc", "save/storage");
  commit(w.checkout, "storage", "first");
  const checkpoint = { branch: "save/storage", commit: sh(w.checkout, "rev-parse", "HEAD"), taken: false };
  const take = () => prepare(w.project, "T-1", join(w.top, "task"), [], undefined, undefined, checkpoint);
  await expect(take()).rejects.toThrow("remote branch save/storage");
  sh(w.checkout, "push", "-q", "origin", "HEAD:refs/heads/other");
  sh(w.checkout, "push", "-q", "origin", "main:refs/heads/save/storage");
  await expect(take()).rejects.toThrow(checkpoint.commit);
  commit(w.checkout, "storage", "later");
  sh(w.checkout, "push", "-q", "origin", "HEAD");
  const work = await take();
  expect(sh(work.dir, "rev-parse", "HEAD")).toBe(checkpoint.commit);
  expect(sh(work.dir, "branch", "--show-current")).toBe("hypha/t-1");
  expect((await collect(work)).log).toEqual([]);
  // The host made the copy, but the claim never reached the hub. The same offer comes again.
  expect(sh((await take()).dir, "rev-parse", "HEAD")).toBe(checkpoint.commit);
  sh(w.checkout, "push", "-q", "origin", "HEAD:refs/heads/hypha/t-1");
  await expect(take()).rejects.toThrow("already exists");
});
