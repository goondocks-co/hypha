import { afterEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxItem, Result } from "@hypha/protocol";
import { defaults, type Config } from "../src/config";
import type { Driver } from "../src/drivers";
import { host, leadName, type Deps } from "../src/host";
import type { Outcome, Run, Settings } from "../src/runner";
import type { Sandbox } from "../src/sandbox";
import { put } from "../src/secrets";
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
    leads: () => [{ ...driver("claude"), browser: true }, driver("codex")],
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

    // And it never leads anyone else's work, which runs only on a key: the host names the keys it could keep.
    const theirs = setup({ leads, accounts: on }, off, { "T-1": { createdBy: "person:USOMEONE" } });
    await theirs.h.take([offer("T-1")]);
    expect(theirs.started).toHaveLength(0);
    expect(theirs.declined()).toHaveLength(1);
  });

  it("runs its owner's work unconfined unless the owner chose the sandbox for it, and nobody else's", async () => {
    expect(defaults().confine.on).toBe(false);
    const s = setup(
      { secretsDir: keys(["claude"]) },
      { browser: true, confine: defaults().confine, limits: { ...defaults().limits, tasks: 4 } },
      {
        "T-2": { createdBy: "person:USOMEONE" },
        "T-3": { createdBy: "agent:owner-session" },
        "T-4": { createdBy: "agent:their-agent" },
      },
    );
    await s.h.take([offer("T-1"), offer("T-2"), offer("T-3"), offer("T-4")]);
    const by = Object.fromEntries(s.started.map((x) => [x.taskId, x.settings.sandbox]));
    expect(by).toEqual({ "T-1": null, "T-2": box, "T-3": null, "T-4": box });
    // The owner's browser goes with their own work, and is offered to their other agents.
    const browser = Object.fromEntries(s.started.map((x) => [x.taskId, x.settings.browser]));
    expect(browser).toEqual({ "T-1": true, "T-2": false, "T-3": true, "T-4": false });
    await s.h.declare();
    expect(s.calls.findLast((x) => x.tool === "declare")!.args.card).toMatchObject({ capabilities: ["browser"] });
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
    const none = setup({}, { pool: true, browser: true, confine: { ...defaults().confine, on: false } });
    await none.h.declare();
    expect(none.calls[0]!.args.card).toMatchObject({ pool: true, confined: true, capabilities: [] });
    await none.h.take([offer("T-1")]);
    expect(none.started).toEqual([]);
    expect(none.declined()[0]).toContain("only on a key kept here for its pool");
    const kept = setup({ secretsDir: keys(["codex"]) }, { pool: true, confine: { ...defaults().confine, on: false } });
    await kept.h.take([offer("T-1")]);
    expect(kept.started[0]!.settings).toMatchObject({ guest: true, sandbox: box });
    expect(kept.started[0]!.settings.driver.name).toBe("codex");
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
    expect(await s.h.take([answerFor("T-9", 5), offer("T-1", 6)])).toEqual([5, 6]);
    expect([s.started[0]!.got.map((i) => i.id), s.h.running()]).toEqual([[5], ["T-9", "T-1"]]);
    // Asked again, it leaves alone what it has already taken up.
    await s.h.restore();
    expect(s.started).toHaveLength(2);
    expect(s.calls.filter((c) => c.tool === "claim" || c.tool === "decline")).toEqual([]);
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
    // And an offer for it that the hub made meanwhile is one that was taken.
    expect(await s.h.take([offer("T-1", 7)])).toEqual([7]);
    expect(s.started).toHaveLength(3);
  });

  it("passes what arrives for a running task to it, and leaves an offer that was taken elsewhere", async () => {
    const tasksDir = mkdtempSync(join(tmpdir(), "hypha-host-"));
    const held = { ...mine(4), assignee: "mac" };
    const s = setup({ tasksDir }, {}, { "T-9": { state: "working" }, "T-5": held, "T-6": { ...held, checkpoint: {} } });
    await s.h.take([offer("T-1")]);
    const answer: InboxItem = { id: 2, agent: "mac", kind: "answer", taskId: "T-1", body: { text: "yes" }, at: 0 };
    expect(await s.h.take([answer, { ...answer, id: 3, taskId: "T-404" }, offer("T-9", 4)])).toEqual([2, 3, 4]);
    expect(s.started[0]!.got).toEqual([answer]);
    expect(s.started).toHaveLength(1);
    expect(s.declined()).toEqual([]);
    // For work that was cut off and is yet to go on, what was said is kept beside the answer to it. Work that was moved
    // here leaves it unread: it goes back with the work.
    for (const id of ["T-5", "T-6"]) cutOff(tasksDir, id);
    const said = (id: number, taskId: string): InboxItem => ({ ...answerFor(taskId, id), kind: "message" });
    const arrived = [said(5, "T-5"), answerFor("T-5", 6), said(7, "T-6"), answerFor("T-6", 8)];
    expect(await s.h.take(arrived)).toEqual([5, 6, 8]);
    expect(["T-5", "T-6"].map((id) => record.look(tasksDir, id)?.mail.map((x) => x.id))).toEqual([[5, 6], [8]]);
  });
});
