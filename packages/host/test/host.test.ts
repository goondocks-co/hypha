import { afterEach, describe, expect, it, jest, spyOn } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxItem, Result } from "@hypha/protocol";
import { defaults, type Config } from "../src/config";
import type { Driver } from "../src/drivers";
import { host, leadName, serve, type Deps, type Host } from "../src/host";
import { remotes } from "../src/remotes";
import type { Outcome, Run, Settings } from "../src/runner";
import type { Sandbox } from "../src/sandbox";
import { put } from "../src/secrets";
import { VERSION } from "../src/version";
import * as record from "../src/record";
import { asked, heldRefused } from "./held";

const driver = (name: string) =>
  ({
    name,
    bin: name,
    key: { secret: `${name.toUpperCase()}_KEY`, host: `api.${name}.example.test`, env: `${name.toUpperCase()}_KEY` },
  }) as Driver;
/** A folder of secrets with a made-up key for each named harness, lent to every project unless `projects` says otherwise. */
function keys(names: string[], projects: string[] | null = null) {
  const dir = join(mkdtempSync(join(tmpdir(), "hypha-host-")), "secrets");
  for (const n of names)
    put(dir, { name: `${n.toUpperCase()}_KEY`, host: `api.${n}.example.test`, value: "made-up-key", projects });
  return dir;
}
const box = { name: "seatbelt" } as Sandbox;
const offer = (taskId: string, id = 1): InboxItem => ({ id, agent: "mac", kind: "offer", taskId, body: {}, at: 0 });

/** The rest of what is written down of a copy, which these tests do not look at. */
const copied = {
  task: "T-1",
  resumed: false,
  hostGit: "h",
  branch: "b",
  base: "main",
  baseAt: "c",
  from: [],
  shared: {},
};
function setup(over: Partial<Deps> = {}, cfg: Partial<Config> = {}, tasks: Record<string, object> = {}) {
  const calls: { tool: string; args: any }[] = [],
    started: {
      taskId: string;
      settings: Settings;
      finish(o?: Partial<Outcome>): void;
      got: InboxItem[];
      abandoned?: string;
      /** What had been kept of the task, when it is one taken up again and not one begun. */
      waited?: boolean;
    }[] = [],
    logs: string[] = [];
  const starts = new Map<string, () => void>(),
    declared = new Map<number, () => void>();
  const d: Deps = {
    // Confinement of the owner's own work on, as an owner who chose it has it: most of these are about that.
    cfg: {
      ...defaults(),
      name: "mac",
      available: true,
      ...cfg,
      confine: { ...defaults().confine, on: true, ...cfg.confine },
    },
    hub: {
      close: async () => {},
      call: async (tool: string, args: any = {}): Promise<Result<any>> => {
        calls.push({ tool, args });
        asked(tool, args);
        if (tool === "declare") declared.get(calls.filter((c) => c.tool === "declare").length)?.();
        if (tool === "agents")
          return {
            ok: true,
            agents: [
              { name: "owner-session", owner: "UOWNER" },
              { name: "their-agent", owner: "USOMEONE" },
            ],
          };
        if (tool === "get_task")
          return {
            ok: true,
            task: {
              id: args.task_id,
              contextId: args.task_id,
              state: "submitted",
              project: "acme/app",
              createdBy: "person:UOWNER",
              ...tasks[args.task_id],
            },
          };
        return { ok: true };
      },
    } as Deps["hub"],
    hubUrl: "https://hub.example.test/mcp",
    workspace: "T1",
    owner: "UOWNER",
    sandbox: box,
    cannotConfine: null,
    projects: async () => [
      { name: "acme/app", path: "/code/app", remote: "git@example.test:acme/app.git" },
      { name: "acme/site", path: "/code/site", remote: "git@example.test:acme/site.git" },
    ],
    leads: () => [driver("claude"), driver("codex")],
    start(settings, taskId, waited): Run {
      let finish!: (o?: Partial<Outcome>) => void;
      const got: InboxItem[] = [],
        entry = {
          taskId,
          settings,
          got,
          finish: (o: Partial<Outcome> = {}) => finish(o),
          ...(waited && { waited }),
        } as (typeof started)[number];
      started.push(entry);
      starts.get(taskId)?.();
      return {
        task: taskId,
        acknowledged: Promise.resolve(true),
        deliver: (i) => got.push(i),
        info: () => ({ harness: settings.driver.name }),
        abandon: (why) => {
          entry.abandoned = why;
          finish({ ended: "lost" });
        },
        done: new Promise<Outcome>((r) => {
          finish = (o = {}) => r({ task: taskId, ended: "completed", detail: "done", ...o });
        }),
      };
    },
    tasksDir: "/state/tasks",
    secretsDir: "/home/secrets",
    env: { PATH: "/usr/bin", HOME: "/home/owner" },
    log: (t) => logs.push(t),
    ...over,
  };
  return {
    h: host(d),
    d,
    calls,
    started,
    logs,
    whenStarted: (id: string) => new Promise<void>((r) => starts.set(id, r)),
    whenDeclared: (n: number) => new Promise<void>((r) => declared.set(n, r)),
    declined: () => calls.filter((c) => c.tool === "decline").map((c) => c.args.reason as string),
  };
}

// Every call these tests make to their stand-in hub is one the oldest hub the program is held to work with takes.
afterEach(() => expect(heldRefused()).toEqual([]));

describe("a host", () => {
  it("says what it is and takes", async () => {
    const s = setup({}, { projects: ["acme/app"], harnesses: ["codex"] });
    await s.h.declare();
    expect(s.calls[0]).toMatchObject({
      tool: "declare",
      args: {
        agent: "mac",
        kind: "host",
        available: true,
        card: {
          projects: ["acme/app"],
          harnesses: ["codex"],
          tasks: { limit: 2, running: 0, waiting: 0 },
          canConfine: true,
        },
      },
    });
  });

  it("says, once, that it is not listed when its name is someone else's agent, and stops saying so when it is", async () => {
    let taken = true;
    const s = setup({
      hub: {
        close: async () => {},
        call: async (): Promise<Result<any>> =>
          taken
            ? { ok: false, error: "not_yours", message: "The name mac belongs to someone else's agent." }
            : { ok: true },
      } as Deps["hub"],
    });
    expect(s.h.unlisted()).toBeNull();
    await s.h.declare();
    await s.h.declare();
    expect(s.h.unlisted()).toContain("the name mac is already someone else's agent");
    expect(s.logs.filter((l) => l.includes("not listed"))).toHaveLength(1);
    taken = false;
    await s.h.declare();
    expect(s.h.unlisted()).toBeNull();
  });

  it("dispatches other mail and a second offer while a checkpoint is still being prepared", async () => {
    const gate = Promise.withResolvers<boolean>();
    const checkpoint = { branch: "save/app", commit: "a".repeat(40), taken: false };
    const s = setup(
      {},
      { limits: { ...defaults().limits, tasks: 3 } },
      { "T-1": { checkpoint }, "T-2": { checkpoint } },
    );
    const start = s.d.start;
    s.d.start = (settings, id, waited) => {
      const r = start(settings, id, waited);
      return id === "T-1" ? { ...r, acknowledged: gate.promise } : r;
    };
    await s.h.take([offer("T-3", 3)]);
    const mail = { ...offer("T-3", 4), kind: "answer" as const };
    const first = offer("T-1", 1);
    const here = { ...offer("T-1", 5), kind: "message" as const };
    try {
      const read = s.h.take([first, offer("T-2", 2), mail, here]);
      const ack = await Promise.race([read, Bun.sleep(500).then(() => null)]);
      expect(ack).toContain(4);
      expect(ack).not.toContain(1);
      expect(ack).not.toContain(5);
      expect(s.started.map((r) => r.taskId)).toEqual(["T-3", "T-1", "T-2"]);
      expect(s.started[0]!.got).toEqual([mail]);
      expect(await s.h.take([first, here])).toEqual([]);
    } finally {
      gate.resolve(true);
    }
    await Promise.resolve();
    expect(await s.h.take([first, here])).toEqual([1, 5]);
    expect(s.started[1]!.got).toEqual([here]);
  });

  it("keeps mail that came before a reoffer until its run can read it", async () => {
    const s = setup({}, {}, { "T-1": { assignee: "mac" }, "T-2": { assignee: "mac", state: "completed" } });
    const mail: InboxItem = { ...offer("T-1", 1), kind: "message", body: { text: "During the outage." } };
    expect(await s.h.take([mail])).toEqual([]);
    expect(await s.h.take([mail, offer("T-1", 2)])).toEqual([2, 1]);
    expect(await s.h.take([{ ...mail, taskId: "T-2", id: 3 }])).toEqual([3]);
    expect(s.started[0]!.got).toEqual([mail]);
  });

  it("takes an offer for a project it has, with its default lead, confined", async () => {
    const s = setup();
    expect(await s.h.take([offer("T-1", 7)])).toEqual([7]);
    expect(s.started).toHaveLength(1);
    expect(s.started[0]!.settings).toMatchObject({
      host: "mac",
      lead: leadName("mac"),
      project: { name: "acme/app" },
      sandbox: box,
    });
    expect(s.started[0]!.settings.driver.name).toBe("claude");
    expect(s.h.running()).toEqual(["T-1"]);
  });

  it("says no, with the reason, to a project it does not have", async () => {
    const s = setup({}, {}, { "T-1": { project: "other/thing" } });
    await s.h.take([offer("T-1")]);
    expect(s.started).toHaveLength(0);
    expect(s.declined()[0]).toContain("has no checkout of other/thing");
    expect(s.declined()[0]).toContain("acme/app, acme/site");
  });

  it("says no to a task that names no project when it has more than one, and takes it when it has one", async () => {
    const many = setup({}, {}, { "T-1": { project: null } });
    await many.h.take([offer("T-1")]);
    expect(many.declined()[0]).toContain("names no project");
    const one = setup({}, { projects: ["acme/site"] }, { "T-1": { project: null } });
    await one.h.take([offer("T-1")]);
    expect(one.started[0]!.settings.project.name).toBe("acme/site");
  });

  it("says no when it has no harness it may lead with", async () => {
    const s = setup({}, { harnesses: ["something-else"] });
    await s.h.take([offer("T-1")]);
    expect(s.declined()[0]).toContain("no harness");
  });

  describe("what the machine cannot do now", () => {
    const project = (name: string) => ({ name, path: `/code/${name}`, remote: `https://github.com/${name}.git` });
    /** The checks of remotes.ts with made-up answers: only acme/site would not take a push. */
    const tried = async (answers: { git?: string | null; gh?: string | null } = {}) => {
      const cannot = remotes({
        projects: async () => [project("acme/app"), project("acme/site")],
        ask: async () => null,
        push: async (p) => (p.name === "acme/site" ? "made-up refusal by the remote" : null),
        git: async () => answers.git ?? null,
        gh: async () => answers.gh ?? null,
      });
      await cannot.check();
      return cannot;
    };

    it("hands a task's push to the one place that holds it, and tells the task what was found beforehand", async () => {
      const cannot = await tried({ gh: "made-up reason gh cannot be used" }),
        s = setup({ cannot });
      await s.h.take([offer("T-1")]);
      const { settings } = s.started[0]!;
      expect(settings.cannotPush!()).toBeNull();
      expect(settings.noPullRequest!()).toBeNull(); // the fixture's remote is not on GitHub
      settings.pushed!("made-up refusal of a task's push");
      expect(cannot.unpushed().find((x) => x.project === "acme/app")?.why).toBe("made-up refusal of a task's push");
      expect(settings.cannotPush!()).toBe("made-up refusal of a task's push");
      settings.pushed!(null);
      expect(settings.cannotPush!()).toBeNull();
      // A host that was given no checks says nothing and takes the task as before.
      const bare = setup();
      await bare.h.take([offer("T-1")]);
      expect(bare.started[0]!.settings.cannotPush!()).toBeNull();
      expect(() => bare.started[0]!.settings.pushed!("made-up")).not.toThrow();
    });

    it("asks about a task's own project when it takes the task, before the task is told what was found", async () => {
      const cannot = await tried(),
        sure: string[] = [];
      const s = setup({
        cannot: {
          ...cannot,
          // What an hourly look no longer asks of every project is asked of this one now.
          sure: async (name) => {
            sure.push(name);
            cannot.pushed(name, "made-up refusal found when the task was taken");
          },
        },
      });
      await s.h.take([offer("T-1")]);
      expect(sure).toEqual(["acme/app"]);
      expect(s.started[0]!.settings.cannotPush!()).toBe("made-up refusal found when the task was taken");
    });

    it("still takes a task for a project it cannot push, and says in its card which those are", async () => {
      const s = setup({ cannot: await tried() }, {}, { "T-1": { project: "acme/site" } });
      await s.h.declare();
      expect(s.calls[0]!.args.card.cannotPush).toEqual(["acme/site"]);
      expect(s.calls[0]!.args.card.description).toContain("Cannot push: acme/site.");
      await s.h.take([offer("T-1")]);
      expect(s.started).toHaveLength(1);
      expect(s.started[0]!.settings.cannotPush!()).toBe("made-up refusal by the remote");
      // One it does not take work for is not in the card.
      const other = setup({ cannot: await tried() }, { projects: ["acme/app"] });
      await other.h.declare();
      expect(other.calls[0]!.args.card.cannotPush).toEqual([]);
      expect(other.calls[0]!.args.card.description).not.toContain("Cannot push");
    });

    it("takes no work without git, and says that to whoever asked and in its card", async () => {
      const s = setup({ cannot: await tried({ git: "no `git` program was found on this host's PATH" }) });
      await s.h.declare();
      expect(s.calls[0]!.args.card.description).toBe(
        "Takes no work now: it cannot run git (no `git` program was found on this host's PATH).",
      );
      await s.h.take([offer("T-1")]);
      expect(s.started).toHaveLength(0);
      expect(s.declined()[0]).toBe(
        "`mac` cannot run git, which every task begins with: no `git` program was found on this host's PATH",
      );
    });

    it("tells a task on GitHub why its lead cannot open a pull request as the owner", async () => {
      const s = setup({
        cannot: await tried({ gh: "made-up reason gh cannot be used" }),
        projects: async () => [project("acme/app")],
      });
      await s.h.take([offer("T-1")]);
      expect(s.started[0]!.settings.noPullRequest!()).toBe("made-up reason gh cannot be used");
    });
  });

  describe("the accounts of a harness the owner ticked", () => {
    const account = (name: string, dir: string | null) => ({ harness: "claude", name, dir, signedIn: true });
    const work = account("work", "/Users/pat/.claude-work"),
      first = account("default", null);
    const on = (s: ReturnType<typeof setup>) => s.started.map((x) => x.settings.account?.name);

    it("runs the owner's tasks across them in turn, so two at once are on two accounts, and a task keeps its own", async () => {
      const s = setup(
        { accounts: (h) => (h === "claude" ? [first, work] : []) },
        { limits: { ...defaults().limits, tasks: 4 } },
      );
      await s.h.take([offer("T-1", 1)]);
      await s.h.take([offer("T-2", 2)]);
      expect(on(s)).toEqual(["default", "work"]);
      expect(s.started[1]!.settings.account).toEqual({ name: "work", dir: "/Users/pat/.claude-work" });
      // The first ends: the next begins on the account with nothing on it, and the one after on the other.
      s.started[0]!.finish();
      await Promise.resolve();
      await s.h.take([offer("T-3", 3)]);
      await s.h.take([offer("T-4", 4)]);
      expect(on(s)).toEqual(["default", "work", "default", "work"]);
      // With as many on each, the account that began a task longest ago takes the next.
      s.started[2]!.finish();
      s.started[3]!.finish();
      await Promise.resolve();
      await s.h.take([offer("T-5", 5)]);
      expect(on(s).at(-1)).toBe("default");
      // What a run asks of the trial names its account's folder.
      const asked: (string | null | undefined)[] = [];
      const t = setup({ accounts: () => [work], narrow: (_h, dir) => (asked.push(dir), true) });
      await t.h.take([offer("T-1")]);
      t.started[0]!.settings.narrow!("/Users/pat/.claude-work");
      expect(asked).toEqual(["/Users/pat/.claude-work"]);
    });

    it("gives a task that waited for room the account that is free when it begins", async () => {
      const s = setup({ accounts: () => [first, work] }, { limits: { ...defaults().limits, tasks: 1 } });
      await s.h.take([offer("T-1", 1)]);
      await s.h.take([offer("T-2", 2)]);
      expect(on(s)).toEqual(["default"]);
      s.started[0]!.finish();
      await Promise.resolve();
      expect(on(s)).toEqual(["default", "work"]);
    });

    it("runs nobody else's work on any of them", async () => {
      const s = setup(
        { accounts: () => [first, work], secretsDir: keys(["claude"]) },
        {},
        { "T-1": { createdBy: "person:USOMEONE" } },
      );
      await s.h.take([offer("T-1")]);
      expect(s.started[0]!.settings.guest).toBe(true);
      expect(s.started[0]!.settings.account).toBeUndefined();
    });

    it("leads the owner's work with a harness that has one, and says so when none has", async () => {
      const s = setup({ accounts: (h) => (h === "codex" ? [{ ...first, harness: "codex" }] : []) });
      await s.h.take([offer("T-1")]);
      expect(s.started[0]!.settings.driver.name).toBe("codex");
      const none = setup({ accounts: () => [] });
      await none.h.take([offer("T-1")]);
      expect(none.started).toHaveLength(0);
      expect(none.declined()[0]).toBe(
        "`mac` has no account of claude or codex to run your work on: none is ticked on its page.",
      );
      // Confined, a key lent to the project will do in place of an account.
      const lent = setup({ accounts: () => [], secretsDir: keys(["codex"]) });
      await lent.h.take([offer("T-1")]);
      expect(lent.started[0]!.settings.driver.name).toBe("codex");
    });

    it("leads a task that was cut off at work here with the harness and on the account its session is on", async () => {
      const tasksDir = join(mkdtempSync(join(tmpdir(), "hypha-host-")), "tasks");
      // What a run that was cut off left here: its folder, and where its session is.
      const left = (task: string, harness: string, at: { name: string; dir: string | null }) => {
        const root = join(tasksDir, task),
          dir = join(root, "work");
        mkdirSync(dir, { recursive: true });
        record
          .open(tasksDir, task, () => {})
          .must({
            stands: "work",
            epoch: 1,
            harness,
            session: "s-7",
            account: at,
            work: { ...copied, task, root, dir } as never,
          });
      };
      const codex = (name: string, dir: string | null) => ({ ...account(name, dir), harness: "codex" });
      const accounts = (h: string) =>
        h === "claude" ? [first, work] : [codex("default", null), codex("spare", "/Users/pat/.codex-spare")];
      const session = (host: string) => ({ session: { harness: "codex", id: "s-7", host } });
      for (const t of ["T-1", "T-2", "T-3"]) left(t, "codex", { name: "spare", dir: "/Users/pat/.codex-spare" });
      left("T-4", "gone", { name: "default", dir: null });
      const s = setup(
        { accounts, tasksDir },
        { limits: { ...defaults().limits, tasks: 8 }, confine: { ...defaults().confine, on: false } },
        // The hub has the first's session on this host, the second's on another, and none for the third.
        { "T-1": session("mac"), "T-2": session("another-host"), "T-3": { session: null }, "T-4": session("mac") },
      );
      await s.h.take([offer("T-1", 1)]);
      const by = (i: number) => [s.started[i]!.settings.driver.name, s.started[i]!.settings.account?.name];
      // Not the harness this host leads with first, and not the account whose turn it is: the session's own.
      expect(by(0)).toEqual(["codex", "spare"]);
      // One another host has worked on since, or whose session the hub does not have here, begins as any task does.
      await s.h.take([offer("T-2", 2)]);
      await s.h.take([offer("T-3", 3)]);
      expect([by(1), by(2)]).toEqual([
        ["claude", "default"],
        ["claude", "work"],
      ]);
      // And one whose harness is no longer here is led by another, in a new session.
      await s.h.take([offer("T-4", 4)]);
      expect(by(3)[0]).toBe("claude");
      expect(s.declined()).toEqual([]);
      // A hub that says who had it last is gone by for that, and not by whose session it has.
      for (const t of ["T-5", "T-6"]) left(t, "codex", { name: "spare", dir: "/Users/pat/.codex-spare" });
      const says = setup(
        { accounts, tasksDir },
        { limits: { ...defaults().limits, tasks: 8 }, confine: { ...defaults().confine, on: false } },
        {
          "T-5": { session: null, last: { holder: "mac", since: 1 } },
          "T-6": { ...session("mac"), last: { holder: "another-host", since: 2 } },
        },
      );
      for (const [i, t] of ["T-5", "T-6"].entries()) await says.h.take([offer(t, 5 + i)]);
      expect(says.started.map((x) => x.settings.driver.name)).toEqual(["codex", "claude"]);
      // An account that is no longer ticked is not gone back to: the task goes on with one that is.
      const fewer = setup(
        { accounts: (h) => accounts(h).slice(0, 1), tasksDir },
        { confine: { ...defaults().confine, on: false } },
        { "T-1": session("mac") },
      );
      await fewer.h.take([offer("T-1", 1)]);
      expect([fewer.started[0]!.settings.driver.name, fewer.started[0]!.settings.account?.name]).toEqual([
        "codex",
        "default",
      ]);
      heldRefused(); // nothing these hubs were asked is new: a task's session is read, not said
    });

    it("gives each task the default account, unnamed, on a host that was told of no accounts", async () => {
      const s = setup();
      await s.h.take([offer("T-1")]);
      expect(s.started[0]!.settings.account).toBeUndefined();
    });
  });

  it("tells a run whether its harness's tasks are held to their own sessions here, as that stands when the run asks, and passes on what a run found", async () => {
    let proven = false;
    const told: string[][] = [];
    const s = setup({
      narrow: (name) => proven && name === "claude",
      widen: (name, why) => void told.push([name, why]),
    });
    await s.h.take([offer("T-1")]);
    const { settings } = s.started[0]!;
    expect(settings.narrow!()).toBe(false);
    proven = true; // the trial ends after the task was taken
    expect(settings.narrow!()).toBe(true);
    settings.widen!("made-up reason");
    expect(told).toEqual([["claude", "made-up reason"]]);
    // A host that was told nothing narrows nothing.
    const plain = setup();
    await plain.h.take([offer("T-2")]);
    expect(plain.started[0]!.settings.narrow!()).toBe(false);
  });

  it("does not say it leads with a harness that cannot start inside its sandbox, and leads confined work with another", async () => {
    const unfit = (name: string) =>
      name === "claude" ? "made-up: its program is in a folder the sandbox shuts" : null;
    const s = setup({ unfit });
    await s.h.declare();
    expect(s.calls[0]!.args.card.harnesses).toEqual(["codex"]);
    expect(s.h.harnesses()).toEqual(["codex"]);
    await s.h.take([offer("T-1")]);
    expect(s.started[0]!.settings.driver.name).toBe("codex"); // not the default lead, which cannot start there

    // With none that can, the task is refused with what the harness or the sandbox said.
    const none = setup({ unfit, leads: () => [driver("claude")] });
    await none.h.take([offer("T-2")]);
    expect(none.started).toHaveLength(0);
    expect(none.declined()[0]).toBe(
      "`mac` cannot start claude inside its sandbox, so it can lead no sandboxed task: made-up: its program is in a folder the sandbox shuts",
    );

    // The owner's own work, unconfined, starts it outside any sandbox, where it runs: it still leads that.
    const off = setup({ unfit }, { confine: { ...defaults().confine, on: false } });
    await off.h.declare();
    expect(off.calls[0]!.args.card.harnesses).toEqual(["claude", "codex"]);
    await off.h.take([offer("T-3")]);
    expect(off.started[0]!.settings).toMatchObject({ driver: { name: "claude" }, sandbox: null });
  });

  it("leads with another harness while the one set to lead says it is signed out, runs on that one when it is all there is, and asks again after a task that failed", async () => {
    const account = (harness: string, signedIn: boolean | null) => [{ harness, name: "default", dir: null, signedIn }],
      own = { confine: { ...defaults().confine, on: false }, lead: "claude" };
    // Claude Code, set to lead, has said its sign-in is gone; Codex is signed in. As a host is whose owner's
    // sign-in ran out while it was away: the default account is still returned, since it may be all there is.
    const asked: (boolean | undefined)[] = [];
    let claude: boolean | null = false;
    const s = setup(
      {
        accounts: (h) => account(h, h === "claude" ? claude : true),
        accountsAsked: async (again) => void asked.push(again),
      },
      own,
    );
    await s.h.declare();
    expect(s.calls[0]!.args.card.harnesses).toEqual(["claude", "codex"]);
    await s.h.take([offer("T-1")]);
    expect(s.started[0]!.settings).toMatchObject({ driver: { name: "codex" }, sandbox: null });
    expect(s.logs).toContain("T-1 is led by codex: claude says it is signed out");
    // It ends well: nobody is asked anything.
    s.started[0]!.finish();
    await Bun.sleep(0);
    expect(asked).toEqual([]);

    // Signed in again, or never asked: the harness set to lead leads, and nothing is said.
    for (const now of [true, null]) {
      claude = now;
      const n = s.started.length;
      await s.h.take([offer(`T-${n + 1}`, n + 1)]);
      expect(s.started[n]!.settings.driver.name).toBe("claude");
      expect(s.logs.filter((l) => l.includes("is led by"))).toHaveLength(1);
    }
    // A task that fails may have found a sign-in gone: each harness is asked again now, not at the next hour.
    s.started[1]!.finish({
      ended: "failed",
      detail: "The lead (claude) stopped with an error: Failed to authenticate",
    });
    await Bun.sleep(0);
    expect(asked).toEqual([true]);

    // A task waiting for a place had its lead chosen before the failure: it is chosen again once the
    // harnesses have answered. Nothing waits on the answer, so the task that takes the freed place at once
    // begins as it was chosen; a failure while the harnesses are being asked asks once more after.
    const answers: (() => void)[] = [];
    claude = null;
    const q = setup(
      {
        accounts: (h) => account(h, h === "claude" ? claude : true),
        accountsAsked: () => new Promise<void>((r) => answers.push(r)),
      },
      { ...own, limits: { ...defaults().limits, tasks: 1 } },
    );
    for (const n of [1, 2, 3, 4]) await q.h.take([offer(`T-${n}`, n)]);
    const led = () => q.started.map((x) => [x.taskId, x.settings.driver.name]);
    expect(led()).toEqual([["T-1", "claude"]]);
    claude = false;
    q.started[0]!.finish({ ended: "failed", detail: "Failed to authenticate" });
    await Bun.sleep(0);
    q.started[1]!.finish({ ended: "failed", detail: "Failed to authenticate" });
    await Bun.sleep(0);
    // Each took the freed place as it was chosen: no answer has come yet.
    expect(led()).toEqual([
      ["T-1", "claude"],
      ["T-2", "claude"],
      ["T-3", "claude"],
    ]);
    expect(answers).toHaveLength(1);
    answers[0]!();
    await Bun.sleep(5);
    expect(q.logs).toContain("T-4 will be led by codex, not claude");
    expect(answers).toHaveLength(2); // the failure that came while asking: asked once more
    q.started[2]!.finish({ ended: "failed", detail: "Failed to authenticate" });
    await Bun.sleep(0);
    expect(led()[3]).toEqual(["T-4", "codex"]);

    // Every harness signed out: the one set to lead runs, and says itself what is wrong.
    const none = setup({ accounts: (h) => account(h, false) }, own);
    await none.h.take([offer("T-1")]);
    expect(none.started[0]!.settings.driver.name).toBe("claude");
    expect(none.logs.filter((l) => l.includes("is led by"))).toEqual([]);

    // A key lent to the project is what a confined task of the owner's runs on: the sign-in is not asked about.
    const lent = setup(
      { accounts: (h) => account(h, h !== "claude"), secretsDir: keys(["claude"]) },
      { lead: "claude" },
    );
    await lent.h.take([offer("T-1")]);
    expect(lent.started[0]!.settings).toMatchObject({ driver: { name: "claude" } });
    expect(lent.started[0]!.settings.sandbox).not.toBeNull();
  });

  it("leads with a harness that runs on its owner's sign-in alone only that owner's own work, outside the sandbox, while it is signed in", async () => {
    // As every harness led over the Agent Client Protocol is: no key it could run on, and not started in a sandbox.
    const open = { name: "opencode", bin: "opencode", open: true } as Driver,
      leads = () => [driver("claude"), open],
      off = { confine: { ...defaults().confine, on: false }, lead: "opencode" },
      on = (harness: string) => [{ harness, name: "default", dir: null, signedIn: true }];
    const s = setup({ leads, accounts: on }, off);
    await s.h.declare();
    expect(s.calls[0]!.args.card.harnesses).toEqual(["claude", "opencode"]);
    await s.h.take([offer("T-1")]);
    expect(s.started[0]!.settings).toMatchObject({ driver: { name: "opencode" }, sandbox: null, guest: false });

    // Signed out, it has nothing to run on: it is not on the card, and another harness leads.
    const out = setup({ leads, accounts: (h) => (h === "opencode" ? [] : on(h)) }, off);
    await out.h.declare();
    expect(out.calls[0]!.args.card.harnesses).toEqual(["claude"]);
    await out.h.take([offer("T-1")]);
    expect(out.started[0]!.settings.driver.name).toBe("claude");

    // Where the owner's own work is confined it leads none, and the host says why.
    const confined = setup({ leads: () => [open], accounts: on }, { lead: "opencode" });
    await confined.h.declare();
    expect(confined.calls[0]!.args.card.harnesses).toEqual([]);
    await confined.h.take([offer("T-1")]);
    expect(confined.declined()[0]).toBe(
      "`mac` cannot start opencode inside its sandbox, so it can lead no sandboxed task: Hypha does not start opencode inside a sandbox yet",
    );

    // And it never leads anyone else's work, which runs only on a key: the host names the keys it could keep.
    const theirs = setup({ leads, accounts: on }, off, { "T-1": { createdBy: "person:USOMEONE" } });
    await theirs.h.take([offer("T-1")]);
    expect(theirs.started).toHaveLength(0);
    expect(theirs.declined()[0]).toEndWith(
      "Its owner can add one on the host's page: `CLAUDE_KEY` for api.claude.example.test.",
    );
  });

  it("runs its owner's work unconfined unless the owner chose the sandbox for it, and nobody else's", async () => {
    expect(defaults().confine.on).toBe(false);
    const s = setup(
      { secretsDir: keys(["claude"]) },
      { confine: defaults().confine, limits: { ...defaults().limits, tasks: 4 } },
      {
        "T-2": { createdBy: "person:USOMEONE" },
        "T-3": { createdBy: "agent:owner-session" },
        "T-4": { createdBy: "agent:their-agent" },
      },
    );
    await s.h.take([offer("T-1"), offer("T-2"), offer("T-3"), offer("T-4")]);
    const by = Object.fromEntries(s.started.map((x) => [x.taskId, x.settings.sandbox]));
    expect(by).toEqual({ "T-1": null, "T-2": box, "T-3": null, "T-4": box });
    expect(Object.fromEntries(s.started.map((x) => [x.taskId, x.settings.guest]))).toEqual({
      "T-1": false,
      "T-2": true,
      "T-3": false,
      "T-4": true,
    });
  });

  it("takes other people's work only with a harness it keeps a key for, lent to that project", async () => {
    const someone = { "T-1": { createdBy: "person:USOMEONE" } };
    const none = setup({}, {}, someone);
    await none.h.take([offer("T-1")]);
    expect(none.started).toHaveLength(0);
    expect(none.declined()[0]).toContain("only on a key its owner has lent");
    expect(none.declined()[0]).toContain(
      "`CLAUDE_KEY` for api.claude.example.test, or `CODEX_KEY` for api.codex.example.test",
    );

    const elsewhere = setup({ secretsDir: keys(["claude"], ["acme/site"]) }, {}, someone);
    await elsewhere.h.take([offer("T-1")]);
    expect(elsewhere.declined()[0]).toContain("keeps none for acme/app");

    // The default lead has no key here, so the harness that has one leads.
    const codexOnly = setup({ secretsDir: keys(["codex"]) }, {}, someone);
    await codexOnly.h.take([offer("T-1")]);
    expect(codexOnly.started[0]!.settings).toMatchObject({ guest: true, sandbox: box });
    expect(codexOnly.started[0]!.settings.driver.name).toBe("codex");
  });

  it("treats a part of someone else's work as theirs, even when its own lead opened the part", async () => {
    const s = setup(
      { secretsDir: keys(["claude"]) },
      { confine: { ...defaults().confine, on: false } },
      {
        "T-1": { createdBy: "person:USOMEONE" },
        "T-2": { createdBy: "agent:owner-session", contextId: "T-1" },
        "T-3": { createdBy: "agent:their-agent", contextId: "T-9" },
        "T-9": {},
      },
    );
    await s.h.take([offer("T-2"), offer("T-3")]);
    expect(Object.fromEntries(s.started.map((x) => [x.taskId, x.settings.guest]))).toEqual({
      "T-2": true,
      "T-3": false,
    });
    expect(s.started[0]!.settings.sandbox).toBe(box);
  });

  it("as a pool's host says so, and runs even its owner's work confined and only on a key kept here", async () => {
    const none = setup({}, { pool: true, confine: { ...defaults().confine, on: false } });
    await none.h.declare();
    expect(none.calls[0]!.args.card).toMatchObject({ pool: true, confined: true });
    await none.h.take([offer("T-1")]);
    expect(none.started).toEqual([]);
    expect(none.declined()[0]).toContain("only on a key kept here for its pool");
    const kept = setup({ secretsDir: keys(["codex"]) }, { pool: true, confine: { ...defaults().confine, on: false } });
    await kept.h.take([offer("T-1")]);
    expect(kept.started[0]!.settings).toMatchObject({ guest: true, sandbox: box });
    expect(kept.started[0]!.settings.driver.name).toBe("codex");
  });

  it("tells the hub how much is running here whenever that changes", async () => {
    const s = setup({}, { limits: { ...defaults().limits, tasks: 1 } });
    const loads = () =>
      s.calls.filter((c) => c.tool === "declare").map((c) => [c.args.card.tasks.running, c.args.card.tasks.waiting]);
    const two = s.whenDeclared(2);
    await s.h.take([offer("T-1", 1), offer("T-2", 2)]);
    await two;
    expect(loads()).toEqual([
      [1, 0],
      [1, 1],
    ]);
    const three = s.whenDeclared(3);
    s.started[0]!.finish();
    await three;
    expect(loads().at(-1)).toEqual([1, 0]);
  });

  it("says no to other people's work when it cannot confine", async () => {
    const s = setup(
      { sandbox: null, cannotConfine: "bubblewrap is not installed", secretsDir: keys(["claude"]) },
      { confine: { ...defaults().confine, on: false } },
      { "T-2": { createdBy: "person:USOMEONE" } },
    );
    await s.h.take([offer("T-1"), offer("T-2")]);
    expect(s.started.map((x) => x.taskId)).toEqual(["T-1"]);
    expect(s.declined()[0]).toContain("bubblewrap is not installed");
  });

  it("holds work beyond its limit and starts it when there is room", async () => {
    const s = setup({}, { limits: { ...defaults().limits, tasks: 1 } });
    await s.h.take([offer("T-1", 1), offer("T-2", 2), offer("T-2", 2)]);
    expect([s.h.running(), s.h.waiting()]).toEqual([["T-1"], ["T-2"]]);
    const next = s.whenStarted("T-2");
    s.started[0]!.finish();
    await next;
    expect([s.h.running(), s.h.waiting()]).toEqual([["T-2"], []]);
    s.started[1]!.finish();
    await s.h.idle();
  });

  // What a host asks itself before it stops to move to a newer program (auto.ts).
  it("is quiet only when nothing is running, waiting, or being decided at that moment", async () => {
    const asked = Promise.withResolvers<void>(),
      answer = Promise.withResolvers<void>();
    const s = setup({}, { limits: { ...defaults().limits, tasks: 1 } });
    const call = s.d.hub.call as (tool: string, args: any) => Promise<Result<any>>;
    s.d.hub.call = (async (tool: string, args: any) => {
      if (tool === "get_task") {
        asked.resolve();
        await answer.promise;
      }
      return call(tool, args);
    }) as Deps["hub"]["call"];
    expect(s.h.quiet()).toBe(true);
    // An offer that has arrived and is still being looked at is neither running nor waiting yet.
    const taking = s.h.take([offer("T-1", 1), offer("T-2", 2)]);
    await asked.promise;
    expect([s.h.running(), s.h.waiting(), s.h.quiet()]).toEqual([[], [], false]);
    answer.resolve();
    await taking;
    expect([s.h.running(), s.h.waiting(), s.h.quiet()]).toEqual([["T-1"], ["T-2"], false]);
    const next = s.whenStarted("T-2");
    s.started[0]!.finish();
    await next;
    expect([s.h.waiting(), s.h.quiet()]).toEqual([[], false]);
    s.started[1]!.finish();
    await s.h.idle();
    expect(s.h.quiet()).toBe(true);
  });

  it("says in its card that it can start a task from other tasks' branches, and how many tasks are parked", async () => {
    const s = setup();
    await s.h.declare();
    expect(s.calls[0]!.args.card).toMatchObject({
      startsFrom: true,
      tasks: { limit: 2, running: 0, waiting: 0, parked: 0 },
    });
  });

  it("says in its card which release of the program runs here, and each harness's own version", async () => {
    // Read where its owner looks at their hosts from somewhere else: nobody signs in to a machine to learn it.
    const s = setup();
    await s.h.declare();
    expect(s.calls[0]!.args.card.version).toBe(VERSION);
    expect(VERSION).toMatch(/^\d+\.\d+\.\d+/);
    expect(s.calls[0]!.args.card.harnessVersions).toEqual({}); // no harness has said its own yet
    // And each harness's own, where it has said, for the harnesses the card lists and no other.
    const told = setup({ harnessVersion: (name) => ({ claude: "2.1.339", cursor: "9.9.9" })[name] ?? null });
    await told.h.declare();
    expect(told.calls[0]!.args.card.harnesses).toEqual(["claude", "codex"]);
    expect(told.calls[0]!.args.card.harnessVersions).toEqual({ claude: "2.1.339" });
  });

  it("keeps a short ask and project while a task runs, waits for room, or parks", async () => {
    const ask = "a".repeat(199) + "🌱",
      s = setup(
        {},
        { limits: { ...defaults().limits, tasks: 1 } },
        {
          "T-1": { ask: ask + " Leave this part out." },
          "T-2": { ask: "Review the docs." },
        },
      );
    await s.h.take([offer("T-1", 1), offer("T-2", 2)]);
    expect(s.h.tasks()).toMatchObject([{ task: "T-1", parked: false, project: "acme/app", ask }]);
    expect(s.h.waitingTasks()).toEqual([{ task: "T-2", project: "acme/app", ask: "Review the docs." }]);
    const second = s.whenStarted("T-2");
    s.started[0]!.settings.place.leave();
    await second;
    expect(s.h.tasks()).toMatchObject([
      { task: "T-1", parked: true, project: "acme/app", ask },
      { task: "T-2", parked: false, project: "acme/app", ask: "Review the docs." },
    ]);
    expect(s.h.waitingTasks()).toEqual([]);
  });

  it("gives a parked run's place to work that was held, and lets the run back before what is still held", async () => {
    const s = setup({}, { limits: { ...defaults().limits, tasks: 1 } });
    const load = () => {
      const { running, waiting, parked } = s.calls.filter((c) => c.tool === "declare").at(-1)!.args.card.tasks;
      return [running, waiting, parked];
    };
    const settled = () => Bun.sleep(0); // let a declaration that was started be made
    await s.h.take([offer("T-1", 1), offer("T-2", 2), offer("T-3", 3)]);
    expect([s.h.running(), s.h.waiting(), s.h.parked()]).toEqual([["T-1"], ["T-2", "T-3"], []]);
    // T-1 waits for a person: it is still here, and the first task that was held has its place.
    const second = s.whenStarted("T-2");
    s.started[0]!.settings.place.leave();
    await second;
    await settled();
    expect([s.h.running(), s.h.waiting(), s.h.parked()]).toEqual([["T-1", "T-2"], ["T-3"], ["T-1"]]);
    expect(load()).toEqual([1, 1, 1]); // one place taken of one: the hub sends nothing more here yet
    expect(s.logs).toContain("T-1 parked: its place is free while it waits");
    // A parked run does not keep a host from stopping to move to a new program: it is written down (record.ts),
    // and taken up again after. The task that has its place does.
    expect(s.h.quiet()).toBe(false);
    // The answer has come and there is no room: T-1 waits, ahead of T-3.
    let back = false;
    void s.started[0]!.settings.place.take().then(() => (back = true));
    await settled();
    expect([back, s.h.parked()]).toEqual([false, ["T-1"]]);
    expect(s.logs).toContain("T-1 waits to go on: 1 of 1 tasks are running");
    s.started[1]!.finish();
    await settled();
    expect([back, s.h.running(), s.h.waiting(), s.h.parked()]).toEqual([true, ["T-1"], ["T-3"], []]);
    expect(s.started.map((x) => x.taskId)).toEqual(["T-1", "T-2"]);
    const third = s.whenStarted("T-3");
    s.started[0]!.finish();
    await third;
    s.started[2]!.finish();
    await s.h.idle();
    expect(s.h.quiet()).toBe(true);
  });

  it("gives a run that left its place one again at once when there is room, and one that never left has nothing to wait for", async () => {
    const s = setup();
    await s.h.take([offer("T-1")]);
    const { place } = s.started[0]!.settings;
    await place.take();
    place.leave();
    place.leave(); // said twice, it is still one run parked
    expect(s.h.parked()).toEqual(["T-1"]);
    await place.take();
    expect([s.h.running(), s.h.parked()]).toEqual([["T-1"], []]);
  });

  it("forgets a run that ends while it is parked, or while it waits for room to go on", async () => {
    const s = setup({}, { limits: { ...defaults().limits, tasks: 1 } });
    await s.h.take([offer("T-1", 1), offer("T-2", 2)]);
    s.started[0]!.settings.place.leave(); // T-2 starts in its place
    // Stopped by a person: T-1 ends parked. Its place was T-2's already, so nothing more starts.
    s.started[0]!.finish({ ended: "failed" });
    await Bun.sleep(0);
    expect([s.h.running(), s.h.parked()]).toEqual([["T-2"], []]);
    expect(await s.h.take([offer("T-3", 3)])).toEqual([]);
    expect(s.h.waiting()).toEqual(["T-3"]);
    // T-2 parks and T-3 runs; T-2 has its answer and waits for room, and is stopped while it waits.
    s.started[1]!.settings.place.leave();
    void s.started[1]!.settings.place.take();
    expect(s.started.map((x) => x.taskId)).toEqual(["T-1", "T-2", "T-3"]);
    s.started[1]!.finish({ ended: "canceled" });
    await Bun.sleep(0);
    expect([s.h.running(), s.h.parked()]).toEqual([["T-3"], []]);
    // The place T-3 leaves is not kept for a run that is gone.
    await s.h.take([offer("T-4", 4)]);
    const fourth = s.whenStarted("T-4");
    s.started[2]!.finish();
    await fourth;
    expect([s.h.running(), s.h.waiting()]).toEqual([["T-4"], []]);
  });

  it("gives how a task ended to the run of the task it was opened under", async () => {
    const s = setup();
    await s.h.take([offer("T-1", 1), offer("T-5", 2)]);
    const result = (id: number, body: Record<string, unknown>): InboxItem => ({
      id,
      agent: leadName("mac"),
      kind: "result",
      taskId: "T-5",
      body: { state: "completed", result: "Made the part.", ...body },
      at: 0,
    });
    // T-5 was opened under T-1 by T-1's lead and has ended: T-1's run hears, and T-5's own, still clearing up, does not.
    const mine = result(3, { parent: "T-1" });
    expect(await s.h.take([mine])).toEqual([3]);
    expect([s.started[0]!.got, s.started[1]!.got]).toEqual([[mine], []]);
    // One for a task that is not running here, and one from a hub before 0.7.0, which does not say what the
    // task was opened under: there is nobody to tell, and each is dealt with all the same.
    expect(await s.h.take([result(4, { parent: "T-404" }), result(5, {})])).toEqual([4, 5]);
    expect([s.started[0]!.got, s.started[1]!.got]).toEqual([[mine], []]);
  });

  /** What a host keeps of a task that waits for a person: here made up, with no folder behind it. */
  const keepWait = (tasksDir: string, id: string, more: record.Change = {}) =>
    record
      .open(tasksDir, id, () => {})
      .must({
        stands: "wait",
        epoch: 3,
        harness: "codex",
        session: "s-9",
        work: { root: `/state/tasks/${id}`, dir: `/state/tasks/${id}/work`, ...copied } as record.Rec["work"],
        wait: {
          task: {
            id,
            contextId: id,
            project: "acme/app",
            createdBy: "person:UOWNER",
          } as unknown as record.Wait["task"],
          for: "answer",
          question: "Which one?",
          summary: "",
          told: [],
        },
        ...more,
      });
  const answerFor = (taskId: string, id: number): InboxItem => ({
    id,
    agent: "mac",
    kind: "answer",
    taskId,
    body: { by: "person:UOWNER", text: "The first." },
    at: 0,
  });

  it("takes up again what waited here when it starts: parked, led by the harness its session is in, before anything is read to it", async () => {
    const tasksDir = join(mkdtempSync(join(tmpdir(), "hypha-host-")), "tasks");
    keepWait(tasksDir, "T-9");
    const s = setup({ tasksDir }, { limits: { ...defaults().limits, tasks: 1 } });
    // An answer read before the task is here again is not said to be read: it stays at the hub. Reading it
    // sets the host to taking the task up, so what is waited for is the task begun, not a turn of the loop.
    const begun = s.whenStarted("T-9");
    expect(await s.h.take([answerFor("T-9", 5)])).toEqual([]);
    await begun;
    await s.h.restore();
    expect(s.started).toMatchObject([{ taskId: "T-9", waited: true }]);
    // This machine would lead a new task with Claude Code. The session is Codex's, so Codex goes on with it.
    expect([s.d.cfg.lead, s.started[0]!.settings.driver.name]).toEqual(["claude", "codex"]);
    // It takes no place and holds nothing up: an offer starts beside it, and the host could stop.
    expect([s.h.running(), s.h.parked(), s.h.quiet()]).toEqual([["T-9"], ["T-9"], true]);
    expect(s.h.tasks()).toEqual([{ task: "T-9", parked: true, harness: "codex", project: "acme/app" }]);
    expect(await s.h.take([answerFor("T-9", 5), offer("T-1", 6)])).toEqual([5, 6]);
    expect([s.started[0]!.got.map((i) => i.id), s.h.running()]).toEqual([[5], ["T-9", "T-1"]]);
    // Asked again, it leaves alone what it has already taken up.
    await s.h.restore();
    expect(s.started).toHaveLength(2);
    expect(s.calls.filter((c) => c.tool === "claim" || c.tool === "decline")).toEqual([]);
  });

  it("takes a waiting task up on the account its session began on, and on another in a new session only when that one may not be used", async () => {
    const account = (name: string, dir: string | null) => ({ harness: "codex", name, dir, signedIn: true });
    const work = account("work", "/Users/pat/.codex-work"),
      first = account("default", null),
      on = { name: "work", dir: "/Users/pat/.codex-work" };
    const kept = (usable: ReturnType<typeof account>[], cfg: Partial<Config> = {}) => {
      const tasksDir = join(mkdtempSync(join(tmpdir(), "hypha-host-")), "tasks");
      keepWait(tasksDir, "T-9", { account: on });
      let asked = 0;
      const s = setup(
        {
          tasksDir,
          accounts: (h) => (h === "codex" ? usable : [first]),
          accountsAsked: async () => void asked++,
        },
        cfg,
      );
      return { s, asked: () => asked, kept: () => record.look(tasksDir, "T-9") };
    };
    // Both may be used. In turn it would be the default one's; the session is on the work account, and stays.
    const both = kept([first, work]);
    await both.s.h.restore();
    expect(both.asked()).toBe(1); // only the default account is known until each harness has been asked
    expect(both.s.started[0]).toMatchObject({ settings: { account: on }, waited: true });
    expect(both.kept()).toMatchObject({ session: "s-9", account: on });
    expect(both.s.h.tasks()).toEqual([{ task: "T-9", parked: true, harness: "codex", project: "acme/app" }]);
    // It counts as that account's: the next task of the owner's begins on the other, though the work one is
    // the first found and nothing else is on either.
    const counted = kept([work, first], { lead: "codex" });
    await counted.s.h.restore();
    await counted.s.h.take([offer("T-1", 2)]);
    expect(counted.s.started[1]!.settings).toMatchObject({ driver: { name: "codex" }, account: { name: "default" } });

    // The work account was unticked, or is signed out: the task goes on with one that may be used, and its
    // session, which is in the other's folder, is not continued.
    const other = kept([first]);
    await other.s.h.restore();
    expect(other.s.started[0]!.settings.account).toEqual({ name: "default", dir: null });
    expect(other.kept()).toMatchObject({ wait: { question: "Which one?" }, account: { name: "default" } });
    expect(other.kept()!.session).toBeUndefined();
    expect(other.s.logs.join("\n")).toContain(
      "T-9 waited on codex's work account, which is not ticked or not signed in now: it goes on in a new session on the default account",
    );

    // None may be used: it keeps its own, and the harness says what is wrong when the turn is made.
    const none = kept([]);
    await none.s.h.restore();
    expect(none.s.started[0]).toMatchObject({ settings: { account: on }, waited: true });
    expect(none.kept()).toMatchObject({ session: "s-9" });
    expect(none.s.calls.filter((c) => c.tool === "complete")).toEqual([]);
  });

  it("declines a task an earlier version left here in a way that cannot be used, and leaves an offer it cannot write down", async () => {
    const tasksDir = join(mkdtempSync(join(tmpdir(), "hypha-host-")), "tasks"),
      old = join(tasksDir, "T-1", "going.json");
    mkdirSync(join(tasksDir, "T-1"), { recursive: true });
    writeFileSync(old, '{"v":1}');
    const s = setup({ tasksDir });
    for (let n = 0; n < 2; n++) await s.h.restore();
    expect(s.logs.filter((l) => l.includes("T-1 is not run here"))).toHaveLength(1);
    expect(await s.h.take([offer("T-1", 1)])).toEqual([1]);
    expect(s.started).toEqual([]);
    expect(s.calls.find((c) => c.tool === "decline")?.args.reason).toContain(
      "cannot use what is written down of it there",
    );
    expect(readFileSync(old, "utf8")).toBe('{"v":1}');
    // Nothing is known to be wrong with what is there, and it cannot be read at this moment.
    mkdirSync(join(tasksDir, "T-2.json"));
    expect(await s.h.take([offer("T-2", 2)])).toEqual([]);
    expect([s.started.length, s.calls.filter((c) => c.tool === "decline").length]).toEqual([0, 1]);
  });

  it("ends a task it still holds and cannot go on with, so that nobody waits for it", async () => {
    const tasksDir = join(mkdtempSync(join(tmpdir(), "hypha-host-")), "tasks");
    mkdirSync(tasksDir);
    for (const n of [1, 2, 3]) writeFileSync(join(tasksDir, `T-${n}.json`), "{");
    const lease = (holder: string) => ({ lease: { holder, epoch: 4 } });
    const s = setup(
      { tasksDir },
      {},
      {
        "T-1": { state: "input-required", ...lease("mac") },
        "T-2": { state: "working", ...lease("other") },
        "T-3": { state: "completed", ...lease("mac") },
      },
    );
    // The hub that does not say how it stands is asked again.
    const call = s.d.hub.call;
    s.d.hub.call = (async () => ({ ok: false, error: "invalid", message: "not now" })) as never;
    await s.h.restore();
    s.d.hub.call = call;
    for (let n = 0; n < 2; n++) await s.h.restore();
    expect(s.calls.filter((c) => c.tool === "complete").map((c) => c.args)).toEqual([
      expect.objectContaining({
        task_id: "T-1",
        epoch: 4,
        state: "failed",
        result: expect.stringContaining("cannot use what is written down of it there"),
      }),
    ]);
    expect([s.started.length, readFileSync(join(tasksDir, "T-1.json"), "utf8")]).toEqual([0, "{"]);
  });

  it("keeps all there is of a task that waited here when the hub does not say that it has ended", async () => {
    for (const error of ["not_yours", "not_found", "stale_epoch"] as const) {
      const tasksDir = join(mkdtempSync(join(tmpdir(), "hypha-host-")), "tasks"),
        mail = [{ id: 4, agent: "mac", kind: "message", taskId: "T-9", body: { text: "Hi." }, at: 0 }];
      keepWait(tasksDir, "T-9", { mail: mail as never });
      const s = setup({ tasksDir, leads: () => [driver("claude")] }),
        call = s.d.hub.call.bind(s.d.hub);
      s.d.hub.call = (async (tool: string, args: any) =>
        tool === "complete" ? { ok: false, error, message: "no" } : call(tool as any, args)) as never;
      await s.h.restore();
      expect(record.look(tasksDir, "T-9")?.stands).not.toBe("over");
      expect(record.look(tasksDir, "T-9")).toMatchObject({ work: { root: "/state/tasks/T-9" }, mail });
    }
  });

  it("says so, and keeps the folder, when a task that waited here cannot go on as the machine now is", async () => {
    const tasksDir = join(mkdtempSync(join(tmpdir(), "hypha-host-")), "tasks");
    keepWait(tasksDir, "T-9");
    const s = setup({ tasksDir, leads: () => [driver("claude")] });
    await s.h.restore();
    expect(s.started).toEqual([]);
    expect(s.calls.filter((c) => c.tool === "complete")).toEqual([
      {
        tool: "complete",
        args: {
          agent: "mac",
          task_id: "T-9",
          epoch: 3,
          state: "failed",
          result:
            "This task waited on `mac`, which cannot go on with it now: `mac` no longer leads with codex, which this task's session was begun in.",
        },
      },
    ]);
    expect(record.look(tasksDir, "T-9")).toMatchObject({ stands: "over", work: { root: "/state/tasks/T-9" } });
    expect(s.logs.join("\n")).toContain("Its folder is kept: /state/tasks/T-9");
  });

  it("looks for what waited here before it reads what has arrived", async () => {
    const tasksDir = join(mkdtempSync(join(tmpdir(), "hypha-host-")), "tasks");
    keepWait(tasksDir, "T-9");
    const stop = new AbortController(),
      begun: number[] = [];
    const s = setup({
      tasksDir,
      hub: {
        close: async () => {},
        call: async (tool: string) => {
          if (tool !== "inbox") return { ok: true };
          begun.push(s.started.length);
          stop.abort();
          return { ok: true, items: [] };
        },
      } as Deps["hub"],
    });
    await serve(s.h, s.d, stop.signal);
    expect(begun[0]).toBe(1);
  });

  /** Work a run was cut off from, as it is written down (record.ts). */
  const cutOff = (tasksDir: string, id: string, more: record.Change = {}) => {
    const root = join(tasksDir, id),
      dir = join(root, "work");
    mkdirSync(dir, { recursive: true });
    record
      .open(tasksDir, id, () => {})
      .must({
        stands: "work",
        epoch: 4,
        harness: "codex",
        session: `s-${id}`,
        work: { root, dir, ...copied } as record.Rec["work"],
        ...more,
      });
  };
  const mine = (epoch: number) => ({ state: "working", lease: { holder: "mac", epoch, expires: 0 }, stopBy: null });

  it("asks at once for work it was cut off from and still holds, by the epoch the hub has it by", async () => {
    const tasksDir = join(mkdtempSync(join(tmpdir(), "hypha-host-")), "tasks");
    for (const id of ["T-1", "T-2", "T-3", "T-4", "T-6", "T-7", "T-8"]) cutOff(tasksDir, id);
    // Stopped as it asked the hub for this one, and so with no work and no epoch written down.
    record.open(tasksDir, "T-5", () => {}).must({ stands: "copying" });
    keepWait(tasksDir, "T-6", {
      work: { root: join(tasksDir, "T-6"), dir: join(tasksDir, "T-6", "work"), ...copied } as never,
    });
    const s = setup(
      { tasksDir },
      {},
      {
        "T-1": mine(4),
        // Claimed again, and stopped before that was written down.
        "T-2": { ...mine(5), last: { holder: "mac", since: 4 } },
        "T-3": { state: "submitted", lease: null, stopBy: null }, // offered again already: the offer is on its way
        "T-4": { state: "working", lease: { holder: "vm", epoch: 4, expires: 0 }, stopBy: null },
        "T-5": mine(1),
        "T-6": { ...mine(3), state: "input-required" },
        "T-7": { ...mine(4), stopBy: 1 },
        "T-8": { state: "completed", lease: null, stopBy: null },
      },
    );
    s.d.hub.takes = async (tool, field) => tool === "claim" && field === "epoch";
    let looked = 0;
    s.d.accountsAsked = async () => void looked++;
    await s.h.restore();
    // The wait is taken up as a wait. Of the rest, those the hub still has as this host's are asked for, by the
    // epoch it has them by; each is led by the harness its session is in.
    expect(s.started.map((x) => [x.taskId, x.settings.again, !!x.waited])).toEqual([
      ["T-6", undefined, true],
      ["T-1", 4, false],
      ["T-2", 5, false],
    ]);
    expect(s.h.waiting()).toEqual(["T-5"]); // for room
    expect([s.d.cfg.lead, s.started[1]!.settings.driver.name]).toEqual(["claude", "codex"]);
    expect(looked).toBe(0); // on the default account, which is known before any other is looked for
    expect(s.logs.filter((l) => l.includes("is asked for now"))[0]).toBe(
      "T-1 was cut off here and is still this host's: it is asked for now",
    );
    // Each is looked at once: a task the hub has otherwise is dealt with as it always was.
    const looks = () => s.calls.filter((c) => c.tool === "get_task" && c.args.task_id !== "T-6").length;
    const before = looks();
    await s.h.restore();
    expect([looks(), s.started.length]).toEqual([before, 3]);
    // And an offer for it that the hub made meanwhile is one that was taken.
    expect(await s.h.take([offer("T-1", 7)])).toEqual([7]);
    expect(s.started).toHaveLength(3);
  });

  it("is led by the harness of its session only when nobody else had the task since", async () => {
    const tasksDir = join(mkdtempSync(join(tmpdir(), "hypha-host-")), "tasks");
    for (const id of ["T-1", "T-2"]) cutOff(tasksDir, id);
    const s = setup(
      { tasksDir },
      {},
      {
        "T-1": { ...mine(6), last: { holder: "mac", since: 3 } },
        "T-2": { ...mine(6), last: { holder: "mac", since: 6 } }, // another had it by the fifth
      },
    );
    s.d.hub.takes = async () => true;
    await s.h.restore();
    expect(s.started.map((x) => [x.taskId, x.settings.driver.name])).toEqual([
      ["T-1", "codex"],
      ["T-2", "claude"],
    ]);
  });

  it("asks again for work it was cut off from when the run could not begin, and keeps what arrives until it does", async () => {
    const tasksDir = join(mkdtempSync(join(tmpdir(), "hypha-host-")), "tasks");
    cutOff(tasksDir, "T-1");
    const s = setup({ tasksDir }, {}, { "T-1": { ...mine(4), assignee: "mac" } });
    s.d.hub.takes = async () => true;
    const start = s.d.start;
    s.d.start = (...a) => ({
      ...start(...a),
      acknowledged: Promise.resolve(false),
      done: Promise.resolve({ task: "T-1", ended: "not-claimed", detail: "its file could not be read" }),
    });
    await s.h.restore();
    expect([s.started.length, s.h.running()]).toEqual([1, []]);
    // Nobody is there to be told. While either is unread the hub offers the task to nobody, so neither is left
    // there: the answer is written down for the next run, once, and that asks for the end of what it opened.
    const answer = answerFor("T-1", 5),
      result: InboxItem = {
        ...answer,
        id: 6,
        kind: "result",
        taskId: "T-2",
        body: { parent: "T-1", state: "completed" },
      };
    expect(await s.h.take([answer, result, answer])).toEqual([5, 6, 5]);
    expect(record.look(s.d.tasksDir, "T-1")!.mail).toEqual([answer]);
    s.d.start = start;
    await s.h.restore();
    expect(s.started.map((x) => x.settings.again)).toEqual([4, 4]);
    const more = answerFor("T-1", 7);
    expect(await s.h.take([more])).toEqual([7]);
    expect(s.started[1]!.got).toEqual([more]);
  });

  it("asks for nothing a hub would not give: one that takes no claim by its epoch, a host taking no work, a full host", async () => {
    const tasksDir = join(mkdtempSync(join(tmpdir(), "hypha-host-")), "tasks");
    for (const id of ["T-1", "T-2"]) cutOff(tasksDir, id);
    const held = { "T-1": mine(4), "T-2": mine(4) };
    // The hub of a release before this: it lists no such field, so nothing is sent that it would refuse, and
    // the task comes back as it always did, offered again when the lease has run out.
    for (const takes of [undefined, async () => false]) {
      const old = setup({ tasksDir }, {}, held);
      if (takes) old.d.hub.takes = takes;
      await old.h.restore();
      expect([old.started, old.calls.filter((c) => c.tool === "claim")]).toEqual([[], []]);
    }
    const off = setup({ tasksDir }, { available: false }, held);
    off.d.hub.takes = async () => true;
    await off.h.restore();
    expect(off.started).toEqual([]);
    // One place: the second waits for it as an offer would, and is asked for by its epoch when there is room.
    const one = setup({ tasksDir }, { limits: { ...defaults().limits, tasks: 1 } }, held);
    one.d.hub.takes = async () => true;
    await one.h.restore();
    expect([one.started.map((x) => x.taskId), one.h.waiting()]).toEqual([["T-1"], ["T-2"]]);
    const next = one.whenStarted("T-2");
    one.started[0]!.finish();
    await next;
    expect(one.started[1]!.settings.again).toBe(4);
    // One whose session is on an account other than the default waits for the accounts to be looked for.
    const acc = join(mkdtempSync(join(tmpdir(), "hypha-host-")), "tasks");
    cutOff(acc, "T-1", { epoch: 4, account: { name: "work", dir: "/accounts/work" } });
    const other = setup({ tasksDir: acc }, {}, held);
    other.d.hub.takes = async () => true;
    const order: string[] = [];
    other.d.accountsAsked = async () => void order.push("accounts");
    const begun = other.whenStarted("T-1").then(() => order.push("begun"));
    await other.h.restore();
    await begun;
    expect(order).toEqual(["accounts", "begun"]);
    // A hub that could not be reached is asked again the next time round.
    const away = setup({ tasksDir }, {}, held);
    away.d.hub.takes = async () => true;
    const call = away.d.hub.call;
    away.d.hub.call = async () => {
      throw new Error("offline");
    };
    await away.h.restore();
    expect(away.started).toEqual([]);
    expect(away.logs.filter((l) => l.includes("the hub could not be asked for it yet"))).toHaveLength(2);
    away.d.hub.call = call;
    await away.h.restore();
    expect(away.started.map((x) => [x.taskId, x.settings.again])).toEqual([
      ["T-1", 4],
      ["T-2", 4],
    ]);
  });

  it("keeps an offer of a task whose run is still here until that run has its claim back, or has ended", async () => {
    const tasks: Record<string, { state: string }> = { "T-1": { state: "submitted" } };
    const s = setup({}, {}, tasks);
    expect(await s.h.take([offer("T-1", 1)])).toEqual([1]);
    // The machine slept past its lease, and the hub offered the task again: to this host, whose run is intact.
    expect(await s.h.take([offer("T-1", 2)])).toEqual([]);
    expect(s.started).toHaveLength(1);
    // The run renewed, and the hub gave it its claim back: the offer is one that was taken.
    tasks["T-1"]!.state = "working";
    expect(await s.h.take([offer("T-1", 2)])).toEqual([2]);
    // A hub that refuses the renewal ends the run: the offer is then for what comes after it.
    tasks["T-1"]!.state = "submitted";
    expect(await s.h.take([offer("T-1", 3)])).toEqual([]);
    const again = s.whenStarted("T-1");
    s.started[0]!.finish({ ended: "lost" });
    await Bun.sleep(0);
    expect(await s.h.take([offer("T-1", 3)])).toEqual([3]);
    await again;
    expect([s.started.length, s.declined()]).toEqual([2, []]);
  });

  it("takes nothing more once it is stopping, so what arrived then stays at the hub for when it is back", async () => {
    const stop = new AbortController(),
      inbox = Promise.withResolvers<Result<any>>();
    const s = setup({
      hub: {
        close: async () => {},
        call: async (tool: string) => (tool === "inbox" ? inbox.promise : { ok: true }),
      } as Deps["hub"],
    });
    const serving = serve(s.h, s.d, stop.signal);
    await Bun.sleep(10);
    stop.abort();
    inbox.resolve({ ok: true, items: [offer("T-1")] });
    await serving;
    expect([s.started, s.h.running(), s.h.quiet()]).toEqual([[], [], true]);
  });

  it("leaves a queued offer in the hub for a restart", async () => {
    const cfg = { limits: { ...defaults().limits, tasks: 1 } };
    const first = setup({}, cfg);
    const offered = [offer("T-1", 1), offer("T-2", 2)];
    const acknowledged = await first.h.take(offered);
    expect(acknowledged).toEqual([1]);
    const restarted = setup({}, cfg);
    expect(await restarted.h.take(offered.filter((o) => !acknowledged.includes(o.id)))).toEqual([2]);
    expect(restarted.started.map((r) => r.taskId)).toEqual(["T-2"]);
  });

  it("leaves an offer unread when a decline is refused temporarily", async () => {
    const s = setup({}, {}, { "T-1": { project: "another/project" } });
    const call = s.d.hub.call.bind(s.d.hub);
    let first = true;
    s.d.hub.call = async (tool, args) => {
      if (tool === "decline" && first) {
        first = false;
        return { ok: false, error: "signed_out", message: "Try again." };
      }
      return call(tool, args);
    };
    expect(await s.h.take([offer("T-1")])).toEqual([]);
    expect(await s.h.take([offer("T-1")])).toEqual([1]);
  });

  it("matches the configured project and the offered name regardless of casing", async () => {
    const s = setup({}, { projects: ["Acme/App"] }, { "T-1": { project: "ACME/APP" } });
    await s.h.take([offer("T-1")]);
    expect(s.started.map((r) => r.settings.project.name)).toEqual(["acme/app"]);
  });

  it("passes what arrives for a running task to it, and leaves an offer that was taken elsewhere", async () => {
    const tasksDir = mkdtempSync(join(tmpdir(), "hypha-host-"));
    const s = setup({ tasksDir }, {}, { "T-9": { state: "working" } });
    await s.h.take([offer("T-1")]);
    const answer: InboxItem = { id: 2, agent: "mac", kind: "answer", taskId: "T-1", body: { text: "yes" }, at: 0 };
    expect(await s.h.take([answer, { ...answer, id: 3, taskId: "T-404" }, offer("T-9", 4)])).toEqual([2, 3, 4]);
    expect(s.started[0]!.got).toEqual([answer]);
    expect(s.started).toHaveLength(1);
    expect(s.declined()).toEqual([]);
  });

  it("logs a declaration failure from a settings change", async () => {
    const log = Promise.withResolvers<string>();
    const s = setup({ log: log.resolve });
    s.d.hub.call = async () => {
      throw new Error("offline");
    };
    s.h.changed();
    expect(await log.promise).toContain("declare: Error: offline");
  });

  it("removes an abort listener when a service sleep ends normally", async () => {
    const stop = new AbortController();
    const removed = spyOn(stop.signal, "removeEventListener");
    const sleeping = Promise.withResolvers<void>(),
      add = stop.signal.addEventListener.bind(stop.signal);
    const added = spyOn(stop.signal, "addEventListener").mockImplementation((...args: Parameters<typeof add>) => {
      add(...args);
      sleeping.resolve();
    });
    const inbox = Promise.withResolvers<Result<any>>();
    const s = setup({ hub: { close: async () => {}, call: async () => inbox.promise } });
    const second = Promise.withResolvers<void>();
    let declared = 0;
    const h: Host = {
      ...s.h,
      declare: async () => {
        if (++declared === 2) second.resolve();
      },
    };
    jest.useFakeTimers();
    const serving = serve(h, s.d, stop.signal);
    try {
      await sleeping.promise;
      jest.advanceTimersByTime(60_000);
      await second.promise;
      expect(removed).toHaveBeenCalledTimes(1);
    } finally {
      stop.abort();
      inbox.resolve({ ok: true, items: [] });
      await serving;
      jest.useRealTimers();
      removed.mockRestore();
      added.mockRestore();
    }
  });

  it("drops its tasks without reporting when it is going away", async () => {
    const s = setup({}, { limits: { ...defaults().limits, tasks: 1 } });
    await s.h.take([offer("T-1"), offer("T-2")]);
    await s.h.leave("this host was stopped");
    expect(s.started[0]!.abandoned).toBe("this host was stopped");
    expect([s.h.running(), s.h.waiting()]).toEqual([[], []]);
  });
});
