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

  it("says nothing of a task the caller may not see, whichever tool asks", () =>
    world(async ({ c, as }) => {
      const ann = await as("U1"),
        bob = await as("U2");
      await ann("declare", { agent: "ann-s", kind: "session", available: true });
      const given = await ann("create_task", { agent: "ann-s", ask: "One Ann holds", assignee: "ann-s" });
      const next = await ann("create_task", { agent: "ann-s", ask: "One offered to Ann", assignee: "ann-s" });
      const { epoch, task } = await ann("claim", { agent: "ann-s", task_id: "T-1" });
      // The name no other hub has for it is told to who gives it and who takes it, and to no one who only reads it.
      expect(task.uid).toMatch(/^[0-9a-f-]{36}\/T-1$/);
      expect(given.task.uid).toBe(task.uid);
      expect(next.task.uid.split("/")[0]).not.toBe(task.uid.split("/")[0]); // one says nothing of another
      expect(JSON.stringify(await ann("get_task", { task_id: "T-1" }))).not.toContain(task.uid);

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
      // Nor can he write in its thread, or start work from it or behind it.
      for (const id of ["T-1", "T-9"]) {
        const message = { agent: "bob-s", to: "ann-s", text: "Do this instead", task_id: id };
        expect(await bob("message", message)).toMatchObject({ ok: false, error: "not_found" });
        for (const how of ["from", "after"])
          expect(await bob("create_task", { agent: "bob-s", ask: "Next", [how]: [id] })).toMatchObject({
            ok: false,
            error: "not_found",
          });
      }
      expect(tasks.get(c, "T-1")).toMatchObject({ state: "working", lease: { holder: "ann-s", epoch } });
      expect(tasks.get(c, "T-2")).toMatchObject({ state: "submitted", assignee: "ann-s", lease: null });
    }));

  it("lets one person's agent hand work to another's, follow it, and hear how it ended", () =>
    world(async ({ c, as }) => {
      const ann = await as("U1"),
        bob = await as("U2");
      await shareProject(c);
      await bob("declare", { agent: "claude-bob", available: true, card: { project: PROJECT } });
      const asked = { agent: "claude-ann", ask: "Fix the build", assignee: "claude-bob" };
      expect(await ann("create_task", asked)).toMatchObject({ ok: true, task: { createdBy: "agent:claude-ann" } });
      expect((await bob("inbox", { agent: "claude-bob" })).items).toMatchObject([
        { kind: "offer", taskId: "T-1", body: { askedBy: expect.stringMatching(/^an agent of /) } },
      ]);
      expect(await ann("claim", { agent: "claude-ann", task_id: "T-1" })).toMatchObject({ error: "not_yours" });
      const { epoch } = await bob("claim", { agent: "claude-bob", task_id: "T-1" });
      const held = { agent: "claude-bob", task_id: "T-1", epoch };
      expect(await ann("post", { ...held, agent: "claude-ann", text: "not mine" })).toMatchObject({
        error: "not_yours",
      });
      expect(await bob("post", { ...held, text: "Found it." })).toEqual({ ok: true });
      expect(await bob("ask_human", { ...held, question: "Rebase?" })).toMatchObject({ ok: true });
      expect(await ann("wait_task", { task_id: "T-1" })).toMatchObject({
        done: true,
        task: { state: "input-required" },
      });
      tasks.answer(c, "T-1", "person:U1", "Yes");
      expect(await bob("complete", { ...held, result: "Done." })).toMatchObject({ ok: true });
      expect((await ann("inbox", { agent: "claude-ann" })).items.at(-1)).toMatchObject({
        kind: "result",
        body: { state: "completed" },
      });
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
});

describe("the tasks of one thread", () => {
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

      expect((await lead("get_task", { task_id: "T-3" })).thread.map((t: any) => t.id)).toEqual(["T-1", "T-2", "T-3"]);
      expect(await lead("message", { ...me, to: "host-b", text: "I renamed it.", task_id: "T-3" })).toEqual({
        ok: true,
      });

      // Nothing of another thread, though it is the same person's; and in its own thread it changes no other task.
      const held = { ...me, task_id: "T-3", epoch: other.epoch };
      for (const [tool, args] of [
        ["get_task", { task_id: "T-4" }],
        ["wait_task", { task_id: "T-4" }],
        ["message", { ...me, to: "host-b", text: "Hello.", task_id: "T-4" }],
        ["post", { ...held, text: "Not mine to say." }],
        ["renew", held],
        ["ask_human", { ...held, question: "May I?" }],
        ["complete", { ...held, result: "Mine now." }],
        ["decline", { ...me, task_id: "T-3", reason: "No." }],
        ["claim", { ...me, task_id: "T-3" }],
        ["complete", { ...me, task_id: "T-1", epoch: 1, result: "Mine now." }],
        ["create_task", { ...me, ask: "Under another", parent_id: "T-3" }],
      ] as const)
        expect(await lead(tool, args), tool).toMatchObject({ ok: false, error: "not_yours" });
      expect(tasks.get(c, "T-3")).toMatchObject({ state: "working", lease: { holder: "host-b", epoch: other.epoch } });
      expect(await lead("create_task", { ...me, ask: "After another thread", after: ["T-4"] })).toMatchObject({
        ok: false,
        error: "not_found",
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
  return { status: res.status, body: JSON.parse(json), relist: text.includes("tools/list_changed") };
};
const tool = async (token: string, name: string, args: unknown = {}) =>
  JSON.parse((await rpc(token, "tools/call", { name, arguments: args })).body.result.content[0].text);

describe("over HTTP", () => {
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
    expect(init.body.result.serverInfo).toEqual({ name: "hypha", version: root.version }); // a host reads it here
    const listed = await rpc(token, "tools/list", {});
    expect(listed.body.result.tools.map((t: any) => t.name)).toContain("create_task");
    expect(await tool(token, "whoami")).toMatchObject({ ok: true, person: "U1", sign_in: "claude-code@mac" });
    // Each session is told once to read the tools again: it may be open since before the hub was updated.
    const says = (agent: string) => rpc(token, "tools/call", { name: "declare", arguments: { agent } });
    const relists = [await says("one"), await says("one"), await says("two")].map((r) => r.relist);
    expect(relists).toEqual([true, false, true]);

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
