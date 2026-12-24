// What a signed-in caller may and may not do, through the same door every tool call uses.
import { env, runInDurableObject, SELF } from "cloudflare:test";
import { used } from "./used";
import { PROJECT, shareProject } from "./sharing";
import { describe, expect, it } from "vitest";
import { BREAKER_COUNT, LEASE_MS } from "@hypha/protocol";
import root from "../../../package.json";
import * as api from "../src/api";
import type { Ctx } from "../src/db";
import * as messages from "../src/messages";
import * as people from "../src/people";
import * as tasks from "../src/tasks";

let n = 0;
async function world<T>(
  fn: (w: {
    c: Ctx;
    clock: { at: number };
    as: (person: string) => Promise<(tool: string, args?: unknown) => Promise<any>>;
  }) => Promise<T>,
): Promise<T> {
  const stub = await used(env.HUB.getByName(`api-${++n}`));
  return runInDurableObject(stub, (_obj, state) => {
    const clock = { at: 1_800_000_000_000 },
      c: Ctx = { sql: state.storage.sql, now: () => clock.at };
    const as = async (person: string) => {
      const who = (await people.whoIs(c, await people.issue(c, person, "test")))!;
      return (tool: string, args?: unknown) => api.call(c, who, tool, args);
    };
    return fn({ c, clock, as });
  });
}

describe("who may do what", () => {
  it("lets a person act as their own agents and nobody else's", () =>
    world(async ({ as }) => {
      const ann = await as("U1"),
        bob = await as("U2");
      expect(await ann("declare", { agent: "host-a", kind: "host", available: true })).toMatchObject({
        ok: true,
        agent: { owner: "U1" },
      });
      expect(await bob("inbox", { agent: "host-a" })).toMatchObject({ ok: false, error: "not_yours" });
      expect(await bob("declare", { agent: "host-a" })).toMatchObject({ ok: false, error: "not_yours" });
      expect(await ann("whoami")).toMatchObject({ ok: true, person: "U1", agents: ["host-a"] });
      expect((await bob("agents")).agents.map((a: any) => a.name)).toEqual(["host-a"]);
    }));

  it("lets only those with a part in a thread write in it", () =>
    world(async ({ as, c }) => {
      await shareProject(c);
      const ann = await as("U1"),
        bob = await as("U2");
      await ann("declare", { agent: "ann-s", kind: "session", card: { project: PROJECT } });
      await bob("declare", { agent: "bob-s", kind: "session", card: { project: PROJECT } });
      expect(await ann("create_task", { agent: "ann-s", ask: "Something of Ann's own" })).toMatchObject({
        ok: true,
        task: { id: "T-1" },
      });
      // Bob's agent can guess the id, and is told what it would be told of a task that is not there.
      expect(
        await bob("message", { agent: "bob-s", to: "ann-s", text: "Do this instead", task_id: "T-1" }),
      ).toMatchObject({ ok: false, error: "not_found" });
      expect(
        await bob("message", { agent: "bob-s", to: "ann-s", text: "Do this instead", task_id: "T-9" }),
      ).toMatchObject({ ok: false, error: "not_found" });
      // Once Ann's agent has written to Bob's there, Bob's can answer.
      expect(await ann("message", { agent: "ann-s", to: "bob-s", text: "What do you think?", task_id: "T-1" })).toEqual(
        { ok: true },
      );
      expect(await bob("message", { agent: "bob-s", to: "ann-s", text: "Looks right", task_id: "T-1" })).toEqual({
        ok: true,
      });
    }));

  it("says nothing of a task the caller may not see, whichever tool asks", () =>
    world(async ({ c, as }) => {
      const ann = await as("U1"),
        bob = await as("U2");
      await ann("declare", { agent: "ann-s", kind: "session", available: true });
      await ann("create_task", { agent: "ann-s", ask: "One Ann holds", assignee: "ann-s" });
      await ann("create_task", { agent: "ann-s", ask: "One offered to Ann", assignee: "ann-s" });
      const { epoch } = await ann("claim", { agent: "ann-s", task_id: "T-1" });

      // Bob guesses the ids, and even the epoch. Every answer is the one for a task that is not there.
      const held = { agent: "bob-s", task_id: "T-1", epoch };
      const tries: [string, Record<string, unknown> & { task_id: string }][] = [
        ["get_task", { task_id: "T-1" }],
        ["wait_task", { task_id: "T-1" }],
        ["claim", { agent: "bob-s", task_id: "T-1" }],
        ["claim", { agent: "bob-s", task_id: "T-2" }],
        ["renew", held],
        ["post", { ...held, text: "Hello." }],
        ["ask_human", { ...held, question: "May I?" }],
        ["complete", { ...held, result: "Mine now." }],
        ["decline", { agent: "bob-s", task_id: "T-2", reason: "No." }],
        ["task_token", { ...held, lead: "bob-lead" }],
        ["renew", { ...held, task_id: "T-9" }],
      ];
      for (const [tool, args] of tries)
        expect(await bob(tool, args), `${tool} ${args.task_id}`).toEqual({
          ok: false,
          error: "not_found",
          message: `There is no task ${args.task_id}.`,
        });
      expect(tasks.get(c, "T-1")).toMatchObject({ state: "working", lease: { holder: "ann-s", epoch } });
      expect(tasks.get(c, "T-2")).toMatchObject({ state: "submitted", assignee: "ann-s", lease: null });

      // Whoever may see a task is still told why a call on it is refused.
      expect(await ann("renew", { agent: "ann-other", task_id: "T-1", epoch })).toEqual({
        ok: false,
        error: "not_yours",
        message: "T-1 is held by ann-s.",
      });
      expect(await ann("claim", { agent: "ann-other", task_id: "T-2" })).toEqual({
        ok: false,
        error: "not_yours",
        message: "T-2 is offered to ann-s.",
      });
    }));

  it("keeps and gives back whatever an agent's card says, fields this hub has never heard of included", () =>
    // The card is an agent's own declaration of what it is and can do. What a later host adds to it is read by
    // whoever knows the field, and needs no release of the hub: nothing in a card is refused or dropped.
    world(async ({ as }) => {
      const ann = await as("U1");
      const card = {
        version: "9.8.7",
        harnessVersions: { claude: "2.1.339" },
        somethingLater: { nested: [1, "two", { three: true }] },
        projects: ["acme/app"],
      };
      expect(await ann("declare", { agent: "host-a", kind: "host", available: true, card })).toMatchObject({
        ok: true,
      });
      const listed = (await ann("agents")).agents.find((a: any) => a.name === "host-a");
      expect(listed.card).toEqual(card);
      // And it still takes work by the fields the hub does read.
      await ann("declare", { agent: "ann-s", kind: "session" });
      expect(
        await ann("create_task", { agent: "ann-s", ask: "A job", assignee: "host-a", project: "acme/app" }),
      ).toMatchObject({ ok: true, task: { assignee: "host-a" } });
    }));

  it("gives a host that is not taking work none, though it is named", () =>
    world(async ({ as }) => {
      const ann = await as("U1");
      await ann("declare", { agent: "host-a", kind: "host", available: false, card: { projects: ["acme/app"] } });
      await ann("declare", { agent: "ann-s", kind: "session" });
      const refused = await ann("create_task", {
        agent: "ann-s",
        ask: "A job",
        assignee: "host-a",
        project: "acme/app",
      });
      expect(refused).toMatchObject({ ok: false, error: "no_host" });
      expect(refused.message).toContain("Take work");
      await ann("declare", { agent: "host-a", kind: "host", available: true, card: { projects: ["acme/app"] } });
      expect(
        await ann("create_task", { agent: "ann-s", ask: "A job", assignee: "host-a", project: "acme/app" }),
      ).toMatchObject({ ok: true, task: { assignee: "host-a" } });
    }));

  it("runs the loop: open, offer, claim, post, ask, complete, and the opener hears", () =>
    world(async ({ c, as }) => {
      const ann = await as("U1"),
        bob = await as("U2");
      // Bob's host is Bob's: work Ann's agent opens does not reach it. Another agent of his may be handed work.
      await bob("declare", { agent: "host-b", kind: "host", available: true });
      expect(await ann("create_task", { agent: "claude-ann", ask: "Fix the build", assignee: "host-b" })).toMatchObject(
        { ok: false, error: "not_yours" },
      );
      await shareProject(c);
      await bob("declare", { agent: "claude-bob", available: true, card: { project: PROJECT } });
      expect(
        await ann("create_task", { agent: "claude-ann", ask: "Fix the build", assignee: "claude-bob" }),
      ).toMatchObject({ ok: true, task: { id: "T-1", createdBy: "agent:claude-ann" } });
      const [offer] = (await bob("inbox", { agent: "claude-bob" })).items;
      expect(offer).toMatchObject({ kind: "offer", taskId: "T-1" });
      expect(await ann("claim", { agent: "claude-ann", task_id: "T-1" })).toMatchObject({
        ok: false,
        error: "not_yours",
      });
      const { epoch } = await bob("claim", { agent: "claude-bob", task_id: "T-1" });
      expect(await ann("post", { agent: "claude-ann", task_id: "T-1", epoch, text: "not mine" })).toMatchObject({
        ok: false,
        error: "not_yours",
      });
      expect(await bob("post", { agent: "claude-bob", task_id: "T-1", epoch, text: "Found it." })).toEqual({
        ok: true,
      });
      expect(await bob("ask_human", { agent: "claude-bob", task_id: "T-1", epoch, question: "Rebase?" })).toMatchObject(
        { ok: true },
      );
      expect(await ann("wait_task", { task_id: "T-1" })).toMatchObject({
        ok: true,
        done: true,
        task: { state: "input-required" },
      });
      tasks.answer(c, "T-1", "person:U1", "Yes");
      expect(await bob("complete", { agent: "claude-bob", task_id: "T-1", epoch, result: "Done." })).toMatchObject({
        ok: true,
      });
      expect((await ann("inbox", { agent: "claude-ann" })).items.at(-1)).toMatchObject({
        kind: "result",
        body: { state: "completed" },
      });
      expect((await ann("get_task", { task_id: "T-1" })).events.map((e: any) => e.type)).toEqual([
        "created",
        "claimed",
        "post",
        "asked",
        "answered",
        "completed",
      ]);
    }));

  it("refuses bad input, unknown tools and an old caller", () =>
    world(async ({ c, as }) => {
      const ann = await as("U1");
      expect(await ann("create_task", { agent: "a1", ask: "" })).toMatchObject({ ok: false, error: "invalid" });
      expect(await ann("inbox", { agent: "a1", wait_s: -1 })).toMatchObject({ ok: false, error: "invalid" });
      expect(await ann("inbox", { agent: "a1", wait_s: 600 })).toMatchObject({ ok: true }); // a long wait is cut short, not refused
      // A field the tool does not have is refused by name, so a caller that guessed is not left with a call that meant something else.
      const guessed = await ann("create_task", { agent: "a1", ask: "Fix the build.", as: "a2" });
      expect(guessed).toMatchObject({ ok: false, error: "invalid" });
      expect((guessed as { message: string }).message).toContain('"as"');
      expect(await ann("drop_tables", {})).toMatchObject({ ok: false, error: "not_found" });
      const who = (await people.whoIs(c, await people.issue(c, "U1", "old")))!;
      expect(await api.call(c, who, "whoami", {}, 0)).toMatchObject({ ok: false, error: "old_protocol" });
    }));

  it("lets only the holder of a task open one under it", () =>
    world(async ({ as, c }) => {
      await shareProject(c);
      const ann = await as("U1"),
        bob = await as("U2");
      await bob("declare", { agent: "host-b", card: { project: PROJECT } });
      await ann("create_task", { agent: "host-a", ask: "Whole" });
      await ann("claim", { agent: "host-a", task_id: "T-1" });
      expect(await bob("create_task", { agent: "host-b", ask: "Part", parent_id: "T-1" })).toMatchObject({
        ok: false,
        error: "not_yours",
      });
      expect(
        await ann("create_task", { agent: "host-a", ask: "Part", parent_id: "T-1", assignee: "host-b" }),
      ).toMatchObject({ ok: true, task: { parentId: "T-1", contextId: "T-1" } });
    }));
});

describe("a task's own token", () => {
  it("acts as one agent on one task, and dies with the task", () =>
    world(async ({ c, as }) => {
      const ann = await as("U1");
      await ann("create_task", { agent: "host-a", ask: "One" });
      await ann("create_task", { agent: "host-a", ask: "Other" });
      const { epoch } = await ann("claim", { agent: "host-a", task_id: "T-1" });
      const { token } = await ann("task_token", { agent: "host-a", task_id: "T-1", epoch, lead: "lead-t-1" });
      const who = (await people.whoIs(c, token))!,
        lead = (tool: string, args?: unknown) => api.call(c, who, tool, args);

      expect(await lead("whoami")).toMatchObject({ ok: true, agents: ["lead-t-1"], task: "T-1" });
      expect(
        await lead("post", { agent: "lead-t-1", task_id: "T-1", kind: "decision", text: "Splitting in two." }),
      ).toEqual({ ok: true });
      expect(await lead("create_task", { agent: "lead-t-1", ask: "Part" })).toMatchObject({
        ok: true,
        task: { parentId: "T-1" },
      });
      expect(await lead("get_task", { task_id: "T-3" })).toMatchObject({ ok: true });
      // Not the host, not another task, and not the things only the holder does.
      expect(await lead("inbox", { agent: "host-a" })).toMatchObject({ ok: false, error: "not_yours" });
      expect(await lead("get_task", { task_id: "T-2" })).toMatchObject({ ok: false, error: "not_yours" });
      expect(await lead("claim", { agent: "lead-t-1", task_id: "T-2" })).toMatchObject({
        ok: false,
        error: "not_yours",
      });
      expect(await lead("complete", { agent: "lead-t-1", task_id: "T-1", epoch, result: "x" })).toMatchObject({
        ok: false,
        error: "not_yours",
      });
      expect(await lead("task_token", { agent: "lead-t-1", task_id: "T-1", epoch, lead: "x2" })).toMatchObject({
        ok: false,
        error: "not_yours",
      });

      await ann("complete", { agent: "host-a", task_id: "T-1", epoch, result: "Done." });
      expect(await people.whoIs(c, token)).toBeNull();
    }));

  it("is not made for a task the caller does not hold", () =>
    world(async ({ as }) => {
      const ann = await as("U1"),
        bob = await as("U2");
      await ann("create_task", { agent: "host-a", ask: "One" });
      const { epoch } = await ann("claim", { agent: "host-a", task_id: "T-1" });
      // Someone who may not see the task is told only that it is not there. Someone who may, that it is not theirs.
      expect(await bob("task_token", { agent: "host-b", task_id: "T-1", epoch, lead: "lead-x" })).toMatchObject({
        ok: false,
        error: "not_found",
      });
      expect(await ann("task_token", { agent: "ann-s", task_id: "T-1", epoch, lead: "lead-x" })).toMatchObject({
        ok: false,
        error: "not_yours",
      });
    }));

  it("only issues a task token for a lead name the caller may take", () =>
    world(async ({ c, as }) => {
      const ann = await as("U1"),
        bob = await as("U2");
      await bob("declare", { agent: "bob-lead", kind: "lead" });
      await ann("declare", { agent: "ann-lead", kind: "lead" });
      await ann("create_task", { agent: "host-a", ask: "One" });
      const { epoch } = await ann("claim", { agent: "host-a", task_id: "T-1" });
      const held = { agent: "host-a", task_id: "T-1", epoch };

      expect(await ann("task_token", { ...held, lead: "BOB-LEAD" })).toEqual({
        ok: false,
        error: "not_yours",
        message: "The name bob-lead belongs to someone else's agent.",
      });
      const { token } = await ann("task_token", { ...held, lead: "ANN-LEAD" });
      expect(await people.whoIs(c, token)).toMatchObject({ person: "U1", agent: "ann-lead", taskId: "T-1" });
    }));

  it("keeps the inbox of each lead run separate and signs it out when the lease ends", () =>
    world(async ({ c, as, clock }) => {
      const ann = await as("U1");
      // A host: it keeps its task by renewing, once nothing opened under it is open or unread (below).
      await ann("declare", { agent: "host-a", kind: "host" });
      await ann("create_task", { agent: "host-a", ask: "One" });
      await ann("create_task", { agent: "host-a", ask: "Two" });
      const run = await ann("claim", { agent: "host-a", task_id: "T-1" });
      const { token } = await ann("task_token", { agent: "host-a", task_id: "T-1", epoch: run.epoch, lead: "lead-a" });
      const who = (await people.whoIs(c, token))!;
      const part = await api.call(c, who, "create_task", { agent: "lead-a", ask: "Part of one" });
      expect(part).toMatchObject({ ok: true, task: { id: "T-3", parentId: "T-1" } });
      for (const id of ["T-1", "T-2", "T-3"]) tasks.deliver(c, "lead-a", "message", id, { text: "Note" });
      const [own, other] = tasks.inbox(c, "lead-a");
      expect(await api.call(c, who, "inbox", { agent: "lead-a", ack: [own!.id, other!.id] })).toMatchObject({
        ok: true,
        items: [expect.objectContaining({ taskId: "T-3" })],
      });
      expect(tasks.inbox(c, "lead-a").map((item) => item.taskId)).toEqual(["T-2", "T-3"]);

      // The claim does not run out while the part is open, nor before its lead has read how it ended.
      clock.at = run.expires;
      expect(await people.whoIs(c, token)).toMatchObject({ taskId: "T-1" });
      tasks.stop(c, "T-3", "person:U1", "Not needed.");
      expect(await people.whoIs(c, token)).toMatchObject({ taskId: "T-1" });
      tasks.inbox(
        c,
        "lead-a",
        tasks.inbox(c, "lead-a").map((item) => item.id),
      );
      expect(await people.whoIs(c, token)).toBeNull();
      tasks.tick(c);
      const resumed = await ann("claim", { agent: "host-a", task_id: "T-1" });
      expect(resumed).toMatchObject({ ok: true, epoch: run.epoch + 1 });
      expect(people.current(c, who)).toBe(false);
    }));
});

describe("a task taken up again by its holder", () => {
  it("is given a new epoch through the tool, to the one that holds it by the epoch it names and to nobody else", () =>
    world(async ({ c, as }) => {
      const ann = await as("U1"),
        bob = await as("U2");
      await ann("declare", { agent: "host-a", kind: "host" });
      await bob("declare", { agent: "host-b", kind: "host" });
      await ann("create_task", { agent: "host-a", ask: "One" });
      const run = await ann("claim", { agent: "host-a", task_id: "T-1" });
      expect(run).toMatchObject({ ok: true, epoch: 1 });
      const { token } = await ann("task_token", { agent: "host-a", task_id: "T-1", epoch: run.epoch, lead: "lead-a" });
      expect(await bob("claim", { agent: "host-b", task_id: "T-1", epoch: run.epoch })).toMatchObject({ ok: false });
      expect(await ann("claim", { agent: "host-a", task_id: "T-1" })).toMatchObject({
        ok: false,
        error: "wrong_state",
        message: "T-1 is held by host-a.",
      });
      // Its lead's own access cannot do it either: that goes with the run it was given to.
      const lead = (await people.whoIs(c, token))!;
      expect(await api.call(c, lead, "claim", { agent: "lead-a", task_id: "T-1", epoch: run.epoch })).toMatchObject({
        ok: false,
        error: "not_yours",
      });
      const again = await ann("claim", { agent: "host-a", task_id: "T-1", epoch: run.epoch });
      expect(again).toMatchObject({ ok: true, epoch: run.epoch + 1, resume: true, task: { state: "working" } });
      expect(await people.whoIs(c, token)).toBeNull();
      expect(await ann("renew", { agent: "host-a", task_id: "T-1", epoch: run.epoch })).toMatchObject({
        ok: false,
        error: "stale_epoch",
      });
      expect(await ann("renew", { agent: "host-a", task_id: "T-1", epoch: again.epoch })).toMatchObject({ ok: true });
    }));
});

it("says who had a task last, and since which claim nobody else has, before it is claimed and in the claim", () =>
  world(async ({ c, as, clock }) => {
    const ann = await as("U1");
    await ann("declare", { agent: "host-a", kind: "host" });
    await ann("declare", { agent: "host-b", kind: "host" });
    await ann("create_task", { agent: "host-a", ask: "One" });
    const last = async () => (await ann("get_task", { task_id: "T-1" })).task.last;
    const take = async (agent: string, epoch?: number) =>
      (await ann("claim", { agent, task_id: "T-1", ...(epoch && { epoch }) })).task.last;
    const lapse = (to: string) => {
      clock.at += LEASE_MS;
      tasks.tick(c);
      // More interruptions than a task is given again for: only who had it is looked at here.
      c.sql.exec("UPDATE tasks SET assignee = ?, reoffers = 0 WHERE id = 'T-1'", to);
    };
    expect(await last()).toBeNull();
    // Cut off twice in a row: still this host's from its first claim on.
    expect(await take("host-a")).toEqual({ holder: "host-a", since: 1 });
    expect(await take("host-a", 1)).toEqual({ holder: "host-a", since: 1 });
    lapse("host-a");
    expect(await last()).toEqual({ holder: "host-a", since: 1 });
    expect(await take("host-a")).toEqual({ holder: "host-a", since: 1 });
    // Another has it for a while, and says no session.
    lapse("host-b");
    expect(await take("host-b")).toEqual({ holder: "host-b", since: 4 });
    lapse("host-a");
    expect(await last()).toEqual({ holder: "host-b", since: 4 });
    expect(await take("host-a")).toEqual({ holder: "host-a", since: 5 });
  }));

describe("the tasks of one thread", () => {
  it("are listed by get_task, oldest first and cut short, to whoever may see the task", () =>
    world(async ({ as, c }) => {
      await shareProject(c);
      const ann = await as("U1"),
        bob = await as("U2"),
        cat = await as("U3");
      await ann("declare", { agent: "ann-s", kind: "session" });
      await bob("declare", { agent: "bob-s", kind: "session", available: true, card: { project: PROJECT } });
      await ann("create_task", { agent: "ann-s", ask: "Whole. ".repeat(100), assignee: "ann-s" });
      await ann("claim", { agent: "ann-s", task_id: "T-1" });
      await ann("create_task", { agent: "ann-s", ask: "Part", parent_id: "T-1", assignee: "bob-s" });
      // An id written as its branch is (hypha/t-2) is still that task's.
      await ann("create_task", {
        agent: "ann-s",
        ask: "Next part",
        parent_id: "T-1",
        assignee: "ann-s",
        from: ["t-2"],
      });
      await ann("create_task", { agent: "ann-s", ask: "Something else of Ann's" }); // T-4: another thread

      const got = await ann("get_task", { task_id: "T-3" });
      expect(got.task).toMatchObject({ id: "T-3", from: ["T-2"], after: ["T-2"], waiting: true });
      const whole = "Whole. ".repeat(100).trim();
      expect(got.thread).toEqual([
        {
          id: "T-1",
          state: "working",
          ask: `${whole.slice(0, 200)}…`,
          assignee: "ann-s",
          holder: "ann-s",
          parentId: null,
          from: [],
          after: [],
          waiting: false,
          result: null,
        },
        {
          id: "T-2",
          state: "submitted",
          ask: "Part",
          assignee: "bob-s",
          holder: null,
          parentId: "T-1",
          from: [],
          after: [],
          waiting: false,
          result: null,
        },
        {
          id: "T-3",
          state: "submitted",
          ask: "Next part",
          assignee: "ann-s",
          holder: null,
          parentId: "T-1",
          from: ["T-2"],
          after: ["T-2"],
          waiting: true,
          result: null,
        },
      ]);
      // A first task with nothing under it is a thread of one. Waiting for a task lists nothing.
      expect((await ann("get_task", { task_id: "T-4" })).thread.map((t: any) => t.id)).toEqual(["T-4"]);
      expect(await ann("wait_task", { task_id: "T-3" })).not.toHaveProperty("thread");

      // Bob, whose agent a part is offered to, sees the thread that part belongs to, and nothing else of Ann's.
      expect((await bob("get_task", { task_id: "T-2" })).thread.map((t: any) => t.id)).toEqual(["T-1", "T-2", "T-3"]);
      expect(await bob("get_task", { task_id: "T-4" })).toMatchObject({ ok: false, error: "not_found" });
      // Someone with no part in it is told of none of them.
      for (const id of ["T-1", "T-2", "T-3"])
        expect(await cat("get_task", { task_id: id })).toEqual({
          ok: false,
          error: "not_found",
          message: `There is no task ${id}.`,
        });

      // A result is cut short too: the whole of it is the task's own to give.
      const { epoch } = await bob("claim", { agent: "bob-s", task_id: "T-2" });
      await bob("complete", { agent: "bob-s", task_id: "T-2", epoch, result: "r".repeat(1000) });
      const after = await ann("get_task", { task_id: "T-1" });
      expect(after.thread[1]).toMatchObject({ id: "T-2", state: "completed", result: `${"r".repeat(300)}…` });
      expect(after.thread[2]).toMatchObject({ id: "T-3", waiting: false });
    }));

  it("can be started from and waited for only when the caller may see them, eight at most", () =>
    world(async ({ as }) => {
      const ann = await as("U1"),
        bob = await as("U2");
      await ann("create_task", { agent: "ann-s", ask: "One of Ann's" });
      await bob("create_task", { agent: "bob-s", ask: "One of Bob's" });
      // Bob's task is not there for Ann, as an id that was never used is not.
      for (const id of ["T-2", "T-9"])
        for (const how of ["from", "after"])
          expect(await ann("create_task", { agent: "ann-s", ask: "Next", [how]: ["T-1", id] })).toEqual({
            ok: false,
            error: "not_found",
            message: `There is no task ${id}.`,
          });
      expect(await ann("create_task", { agent: "ann-s", ask: "Next", after: ["T-1"] })).toMatchObject({
        ok: true,
        task: { id: "T-3", from: [], after: ["T-1"], waiting: true },
      });
      const nine = Array.from({ length: 9 }, () => "T-1");
      for (const how of ["from", "after"])
        expect(await ann("create_task", { agent: "ann-s", ask: "Next", [how]: nine })).toEqual({
          ok: false,
          error: "invalid",
          message: `${how}: Name at most 8 tasks.`,
        });
      // Without either, a task and what tells of it are what they were, with the three new facts saying "none".
      const plain = await ann("create_task", { agent: "ann-s", ask: "Plain", assignee: "ann-s" });
      expect(plain.task).toMatchObject({ from: [], after: [], waiting: false });
      expect((await ann("inbox", { agent: "ann-s" })).items.at(-1).body).toEqual({ ask: "Plain", resume: false });
      expect((await ann("get_task", { task_id: plain.task.id })).events[0].data).toEqual({
        assignee: "ann-s",
        parentId: null,
      });
    }));

  it("can be read and written in by a task's own token, which still changes only its own task and what is under it", () =>
    world(async ({ c, as }) => {
      const ann = await as("U1");
      await ann("declare", { agent: "ann-s", kind: "session" });
      for (const name of ["host-a", "host-b"]) await ann("declare", { agent: name, kind: "host", available: true });
      await ann("create_task", { agent: "ann-s", ask: "Whole", assignee: "ann-s" });
      await ann("claim", { agent: "ann-s", task_id: "T-1" });
      await ann("create_task", { agent: "ann-s", ask: "One part", parent_id: "T-1", assignee: "host-a" });
      await ann("create_task", { agent: "ann-s", ask: "Other part", parent_id: "T-1", assignee: "host-b" });
      await ann("create_task", { agent: "ann-s", ask: "Something else of Ann's", assignee: "host-b" }); // T-4
      const { epoch } = await ann("claim", { agent: "host-a", task_id: "T-2" });
      const other = await ann("claim", { agent: "host-b", task_id: "T-3" });
      const { token } = await ann("task_token", { agent: "host-a", task_id: "T-2", epoch, lead: "host-a-lead" });
      const who = (await people.whoIs(c, token))!,
        lead = (tool: string, args?: unknown): Promise<any> => api.call(c, who, tool, args);
      const me = { agent: "host-a-lead" };

      // It reads the whole thread: the task beside its own, and the one both were opened under.
      const beside = await lead("get_task", { task_id: "T-3" });
      expect(beside).toMatchObject({ ok: true, task: { id: "T-3", lease: { holder: "host-b" } } });
      expect(beside.thread.map((t: any) => [t.id, t.holder])).toEqual([
        ["T-1", "ann-s"],
        ["T-2", "host-a"],
        ["T-3", "host-b"],
      ]);
      expect(await lead("get_task", { task_id: "T-1" })).toMatchObject({ ok: true, task: { id: "T-1" } });
      expect(await lead("wait_task", { task_id: "T-3" })).toMatchObject({ ok: true, done: false });
      // And it writes to whoever holds one of them, in that task's name.
      expect(
        await lead("message", { ...me, to: "host-b", text: "I renamed the config file.", task_id: "T-3" }),
      ).toEqual({ ok: true });
      expect(tasks.inbox(c, "host-b").at(-1)).toMatchObject({
        kind: "message",
        taskId: "T-3",
        body: { from: "host-a-lead", text: "I renamed the config file." },
      });

      // Another thread is not its to read or write in, though the same person's and the same host's.
      for (const [tool, args] of [
        ["get_task", { task_id: "T-4" }],
        ["wait_task", { task_id: "T-4" }],
        ["message", { ...me, to: "host-b", text: "Hello.", task_id: "T-4" }],
      ] as const)
        expect(await lead(tool, args), tool).toEqual({
          ok: false,
          error: "not_yours",
          message: "This token is for T-2 only.",
        });

      // Nothing that changes a task reaches further than it did: not the task beside its own, nor the one above.
      const held = { ...me, task_id: "T-3", epoch: other.epoch };
      for (const [tool, args] of [
        ["post", { ...me, task_id: "T-3", text: "Not mine to say." }],
        ["post", { ...held, text: "Not mine to say." }],
        ["renew", held],
        ["ask_human", { ...held, question: "May I?" }],
        ["complete", { ...held, result: "Mine now." }],
        ["decline", { ...me, task_id: "T-3", reason: "No." }],
        ["claim", { ...me, task_id: "T-3" }],
        ["post", { ...me, task_id: "T-1", text: "Not mine to say." }],
        ["complete", { ...me, task_id: "T-1", epoch: 1, result: "Mine now." }],
      ] as const)
        expect(await lead(tool, args), `${tool} ${args.task_id}`).toEqual({
          ok: false,
          error: "not_yours",
          message:
            "This token changes only T-2 and what was opened under it. It may read the other tasks of its thread (get_task, wait_task) and message whoever holds one.",
        });
      expect(await lead("create_task", { ...me, ask: "Under another", parent_id: "T-3" })).toMatchObject({
        ok: false,
        error: "not_yours",
      });
      expect(tasks.get(c, "T-3")).toMatchObject({ state: "working", lease: { holder: "host-b", epoch: other.epoch } });
      expect(tasks.events(c, "T-3").map((e) => e.type)).toEqual(["created", "claimed", "message"]);

      // What it opens under its own task may wait for a task of its thread, and for none outside it.
      expect(await lead("create_task", { ...me, ask: "After the other part", after: ["T-3"] })).toMatchObject({
        ok: true,
        task: { id: "T-5", parentId: "T-2", after: ["T-3"], waiting: true },
      });
      expect(await lead("create_task", { ...me, ask: "After another thread", after: ["T-4"] })).toEqual({
        ok: false,
        error: "not_found",
        message: "There is no task T-4.",
      });
      expect(await lead("create_task", { ...me, ask: "After itself", after: ["T-2"] })).toMatchObject({
        ok: false,
        error: "invalid",
      });
    }));

  it("tell a lead what it opened under its own task, how each ended, and under which task that was", () =>
    world(async ({ c, as }) => {
      const ann = await as("U1");
      for (const name of ["host-a", "host-b"])
        await ann("declare", { agent: name, kind: "host", available: true, card: { startsFrom: true } });
      await ann("declare", { agent: "ann-s", kind: "session" });
      await ann("create_task", { agent: "ann-s", ask: "Whole", assignee: "host-a", project: "acme/app" });
      const { epoch } = await ann("claim", { agent: "host-a", task_id: "T-1" });
      const { token } = await ann("task_token", { agent: "host-a", task_id: "T-1", epoch, lead: "host-a-lead" });
      const who = (await people.whoIs(c, token))!,
        lead = (tool: string, args?: unknown): Promise<any> => api.call(c, who, tool, args);
      const me = { agent: "host-a-lead" };
      await lead("create_task", { ...me, ask: "One part", assignee: "host-b" }); // T-2
      await lead("create_task", { ...me, ask: "Next part", assignee: "host-b", from: ["T-2"] }); // T-3
      await ann("create_task", { agent: "ann-s", ask: "Something else of Ann's" }); // T-4: not of this thread

      // Its own task, read with its own token, lists what was opened under it: what a host parks a run on.
      const under = async () =>
        (await lead("get_task", { task_id: "T-1" })).thread.filter((t: any) => t.parentId === "T-1");
      expect(await under()).toEqual([
        {
          id: "T-2",
          state: "submitted",
          ask: "One part",
          assignee: "host-b",
          holder: null,
          parentId: "T-1",
          from: [],
          after: [],
          waiting: false,
          result: null,
        },
        {
          id: "T-3",
          state: "submitted",
          ask: "Next part",
          assignee: "host-b",
          holder: null,
          parentId: "T-1",
          from: ["T-2"],
          after: ["T-2"],
          waiting: true,
          result: null,
        },
      ]);

      // The first part ends. Its result goes to the lead that opened it, by the name the host gave that lead,
      // and says which task it was opened under: the host gives it to the run of that task.
      const one = await ann("claim", { agent: "host-b", task_id: "T-2" });
      await ann("complete", { agent: "host-b", task_id: "T-2", epoch: one.epoch, result: "Part done." });
      expect(tasks.get(c, "T-2")!.createdBy).toBe("agent:host-a-lead");
      const news = (await lead("inbox", me)).items;
      expect(news.map((i: any) => [i.agent, i.kind, i.taskId])).toEqual([["host-a-lead", "result", "T-2"]]);
      expect(news[0].body).toEqual({ state: "completed", result: "Part done.", parent: "T-1" });
      expect((await ann("inbox", { agent: "host-a" })).items.filter((i: any) => i.kind === "result")).toEqual([]);

      // The next part is offered, and whoever takes it is told what it starts from on the task itself too.
      const two = await ann("claim", { agent: "host-b", task_id: "T-3" });
      expect(two).toMatchObject({ ok: true, resume: false, task: { id: "T-3", from: ["T-2"], after: ["T-2"] } });
      expect(two.task.waiting).toBe(false);
      await ann("complete", { agent: "host-b", task_id: "T-3", epoch: two.epoch, state: "failed", result: "No." });
      expect((await under()).map((t: any) => [t.id, t.state, t.waiting, t.after, t.result])).toEqual([
        ["T-2", "completed", false, [], "Part done."],
        ["T-3", "failed", false, ["T-2"], "No."],
      ]);
      expect((await lead("inbox", me)).items.at(-1)).toMatchObject({
        kind: "result",
        taskId: "T-3",
        body: { state: "failed", result: "No.", parent: "T-1" },
      });
    }));
});

describe("the breaker", () => {
  it("pauses a thread whose agents will not stop talking, until a person says go on", () =>
    world(async ({ c, as }) => {
      const ann = await as("U1");
      await ann("declare", { agent: "host-b", kind: "host" });
      await ann("create_task", { agent: "host-a", ask: "Whole" });
      for (let i = 0; i < BREAKER_COUNT - 1; i++)
        expect(await ann("message", { agent: "host-a", to: "host-b", text: `ping ${i}`, task_id: "T-1" })).toEqual({
          ok: true,
        });
      expect(await ann("message", { agent: "host-a", to: "host-b", text: "one more", task_id: "T-1" })).toMatchObject({
        ok: false,
        error: "too_busy",
      });
      expect(tasks.events(c, "T-1").at(-1)).toMatchObject({ type: "breaker_tripped" });
      expect(messages.reset(c, "T-1", "person:U1")).toEqual({ ok: true });
      expect(await ann("message", { agent: "host-a", to: "host-b", text: "thanks", task_id: "T-1" })).toEqual({
        ok: true,
      });
    }));
});

// ---------- through the Worker ----------

const rpc = async (token: string, method: string, params: unknown) => {
  const res = await SELF.fetch("https://hub.test/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${token}`,
      "mcp-protocol-version": "2025-06-18",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const text = await res.text();
  const json = text.startsWith("{")
    ? text
    : text
        .split("\n")
        .filter((l) => l.startsWith("data:"))
        .at(-1)!
        .slice(5);
  return { status: res.status, body: JSON.parse(json) };
};
const tool = async (token: string, name: string, args: unknown = {}) =>
  JSON.parse((await rpc(token, "tools/call", { name, arguments: args })).body.result.content[0].text);

describe("over HTTP", () => {
  it("keeps an approved code until the machine's token has been made", async () => {
    const started = await SELF.fetch("https://hub.test/link/start", {
        method: "POST",
        body: JSON.stringify({ label: "a laptop" }),
      }).then((r) => r.json() as Promise<{ device: string; code: string }>),
      links = env.LINKS.getByName("links"),
      approved = { ok: true, approved: { workspace: "T0KEPT", person: "U1", label: "a laptop" } };
    expect(await links.approve(started.code, "T0KEPT", "U1")).toEqual({ ok: true, label: "a laptop" });
    // Asked, and the token could not be made (the workspace's object was restarting, say): asking again
    // finds the approval where it was. Before, the first ask spent it and the second said "expired".
    expect(await links.poll(started.device)).toEqual(approved);
    expect(await links.poll(started.device)).toEqual(approved);
    // The route makes the token and only then uses the code up.
    const got = await SELF.fetch("https://hub.test/link/poll", {
      method: "POST",
      body: JSON.stringify({ device: started.device }),
    }).then((r) => r.json() as Promise<{ token: string }>);
    expect(got.token).toMatch(/^T0KEPT\.hyp_[0-9a-f]{64}$/);
    expect(await links.poll(started.device)).toMatchObject({ ok: false, error: "not_found" });
  });

  it("signs a machine in by a code approved in a workspace, and serves the tools over MCP", async () => {
    const post = (path: string, body: unknown) =>
      SELF.fetch(`https://hub.test${path}`, { method: "POST", body: JSON.stringify(body) }).then(
        (r) => r.json() as Promise<any>,
      );
    const link = await post("/link/start", { label: "claude-code@mac" });
    expect(link.code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(await post("/link/poll", { device: link.device })).toEqual({ ok: true, token: null });
    const links = env.LINKS.getByName("links");
    expect(await links.approve("NOPE-NOPE", "T0WS", "U1")).toMatchObject({ ok: false, error: "not_found" });
    expect(await links.approve(link.code.toLowerCase(), "T0WS", "U1")).toEqual({ ok: true, label: "claude-code@mac" });
    expect(await links.approve(link.code, "T0OTHER", "U9")).toMatchObject({ ok: false, error: "wrong_state" });
    const { token } = await post("/link/poll", { device: link.device });
    expect(token).toMatch(/^T0WS\.hyp_[0-9a-f]{64}$/);
    expect(await post("/link/poll", { device: link.device })).toMatchObject({ ok: false, error: "not_found" });

    const init = await rpc(token, "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "0" },
    });
    // It says which release it is: a host and a session's status read it there, to say when the hub is the older.
    expect(init.body.result.serverInfo).toEqual({ name: "hypha", version: root.version });
    const listed = await rpc(token, "tools/list", {});
    expect(listed.body.result.tools.map((t: any) => t.name)).toEqual(
      expect.arrayContaining(["whoami", "declare", "inbox", "create_task", "claim", "renew", "complete", "handoff"]),
    );
    const tools = listed.body.result.tools as {
      name: string;
      title?: string;
      annotations?: { readOnlyHint?: boolean };
      inputSchema: { properties?: Record<string, unknown>; required?: string[] };
    }[];
    // What each tool takes is listed with it: a host reads there whether this hub gives a task back by its epoch.
    const claim = tools.find((t) => t.name === "claim")!.inputSchema;
    expect([Object.keys(claim.properties ?? {}).sort(), claim.required?.sort()]).toEqual([
      ["agent", "checkpoint", "epoch", "task_id"],
      ["agent", "task_id"],
    ]);
    expect(tools.every((t) => !!t.title)).toBe(true);
    expect(
      tools
        .filter((t) => t.annotations?.readOnlyHint)
        .map((t) => t.name)
        .sort(),
    ).toEqual(["agents", "conversation", "get_task", "wait_task", "whoami"]);
    expect(await tool(token, "whoami")).toMatchObject({ ok: true, person: "U1", sign_in: "claude-code@mac" });
    expect(await tool(token, "create_task", { agent: "claude-ann", ask: "Fix the build" })).toMatchObject({
      ok: true,
      task: { id: "T-1" },
    });

    // The same secret in another workspace is nobody; no bearer is refused before anything runs.
    expect(await tool(token.replace("T0WS.", "T0OTHER."), "whoami")).toMatchObject({ ok: false, error: "signed_out" });
    expect((await SELF.fetch("https://hub.test/mcp", { method: "POST", body: "{}" })).status).toBe(401);
    // Taken back in Slack: the token stops working.
    expect(await env.HUB.getByName("T0WS").revoke("U1", "claude-code@mac")).toBe(1);
    expect(await tool(token, "whoami")).toMatchObject({ ok: false, error: "signed_out" });
  });

  it("rechecks channel visibility before a waiting task call answers", async () => {
    const hub = env.HUB.getByName("T0WAITVIS"),
      viewer = await hub.issue("U2", "test");
    const task = await hub.createTask({ ask: "Check the build", createdBy: "person:U1", channel: "C1" });
    if (!task.ok) throw new Error(task.message);
    const { id } = task.task;
    await runInDurableObject(hub, (_obj, state) => {
      state.storage.sql.exec("INSERT INTO slack_channels (channel, read_at, whole) VALUES ('C1', ?, 1)", Date.now());
      state.storage.sql.exec("INSERT INTO slack_members (channel, person) VALUES ('C1', 'U2')");
    });
    expect(await hub.call(viewer, "get_task", { task_id: id })).toMatchObject({
      ok: true,
      task: { id },
      events: expect.any(Array),
    });
    const waited = hub.call(viewer, "wait_task", { task_id: id, wait_s: 5 });
    await expect
      .poll(() =>
        runInDurableObject(hub, (obj) => (Reflect.get(obj, "waiting") as Map<string, unknown>).has(`task:${id}`)),
      )
      .toBe(true);
    await runInDurableObject(hub, (obj, state) => {
      state.storage.sql.exec("DELETE FROM slack_members WHERE channel = 'C1' AND person = 'U2'");
      const c = Reflect.get(obj, "c") as Ctx;
      c.notify?.(`task:${id}`);
    });
    expect(await waited).toMatchObject({ ok: false, error: "not_found" });
  });

  it("does not take the end of an inbox's wait for word from whoever asked", async () => {
    const hub = env.HUB.getByName("T0HEARD");
    const a = await hub.issue("U1", "mac");
    await hub.call(a, "declare", { agent: "bench", kind: "host" });
    const seen = () =>
      runInDurableObject(
        hub,
        async (_o, state) =>
          state.storage.sql.exec("SELECT seen_at FROM agents WHERE name = 'bench'").one().seen_at as number,
      );
    const waiting = hub.call(a, "inbox", { agent: "bench", wait_s: 1 });
    await new Promise((r) => setTimeout(r, 200));
    const asked = await seen();
    // Nothing arrives. The hub reads the inbox again when the wait is over, for a caller who may have gone.
    expect(await waiting).toMatchObject({ ok: true, items: [] });
    expect(await seen()).toBe(asked);
  });

  it("wakes a waiting inbox when something arrives, and sets the alarm for the lease", async () => {
    const hub = env.HUB.getByName("T0WAIT");
    const a = await hub.issue("U1", "mac"),
      b = await hub.issue("U2", "vm");
    await runInDurableObject(hub, (_, state) => shareProject({ sql: state.storage.sql, now: Date.now }));
    await hub.call(b, "declare", { agent: "claude-bob", card: { project: PROJECT } });
    const started = Date.now();
    const waiting = hub.call(b, "inbox", { agent: "claude-bob", wait_s: 20 });
    await hub.call(a, "create_task", { agent: "claude-ann", ask: "Fix the build", assignee: "claude-bob" });
    expect(await waiting).toMatchObject({ ok: true, items: [{ kind: "offer", taskId: "T-1" }] });
    expect(Date.now() - started).toBeLessThan(5_000);
    const claimed = (await hub.call(b, "claim", { agent: "claude-bob", task_id: "T-1" })) as any;
    await runInDurableObject(hub, async (_o, state) => expect(await state.storage.getAlarm()).toBe(claimed.expires));
    expect(claimed.expires - Date.now()).toBeGreaterThan(LEASE_MS - 5_000);
    const watching = hub.call(a, "wait_task", { task_id: "T-1", wait_s: 20 });
    await hub.call(b, "complete", { agent: "claude-bob", task_id: "T-1", epoch: claimed.epoch, result: "Done." });
    expect(await watching).toMatchObject({ ok: true, done: true, task: { state: "completed" } });
    // With the lease gone, the later housekeeping alarm is still armed.
    await runInDurableObject(hub, async (_o, state) =>
      expect(await state.storage.getAlarm()).toBeGreaterThan(claimed.expires),
    );
  });
});
