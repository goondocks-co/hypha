// An agent that runs only when called: its person says where, and the hub calls when something arrives.
import { env, runInDurableObject, SELF } from "cloudflare:test";
import { used } from "./used";
import { describe, expect, it } from "vitest";
import type { Ctx } from "../src/db";
import * as people from "../src/people";
import * as tasks from "../src/tasks";
import * as wake from "../src/wake";

let n = 0;
type Call = { url: string; key: string; body: any };
async function world<T>(
  fn: (w: { c: Ctx; calls: Call[]; post: wake.Post; clock: { at: number }; answer: { status: number } }) => Promise<T>,
): Promise<T> {
  return runInDurableObject(await used(env.HUB.getByName(`wake-${++n}`)), (_o, state) => {
    const calls: Call[] = [],
      clock = { at: 1_800_000_000_000 },
      answer = { status: 200 };
    const post: wake.Post = async (url, key, body) => {
      calls.push({ url, key, body });
      if (!answer.status) throw new Error("unreachable");
      return answer.status;
    };
    return fn({ c: { sql: state.storage.sql, now: () => clock.at }, calls, post, clock, answer });
  });
}
const ADDRESS = "https://routines.example.test/r/abc";

describe("an agent that runs only when called", () => {
  it("retries an unread wake when a call after acceptance is temporarily refused", () =>
    world(async ({ c, calls, post, clock, answer }) => {
      people.declare(c, "U1", { name: "bot-ann", kind: "cloud" });
      wake.set(c, "U1", "bot-ann", ADDRESS, "made-up-key");
      clock.at += 1;
      tasks.deliver(c, "bot-ann", "message", null, {});
      await wake.knock(c, post);
      clock.at += wake.WAKE_AGAIN_MS;
      answer.status = 503;
      await wake.knock(c, post);
      expect(calls).toHaveLength(2);
      expect(wake.nextDue(c)).toBe(clock.at + wake.WAKE_GAP_MS);
      clock.at += wake.WAKE_GAP_MS;
      answer.status = 200;
      await wake.knock(c, post);
      clock.at += wake.WAKE_AGAIN_MS;
      await wake.knock(c, post);
      expect(calls).toHaveLength(4);
      expect(wake.nextDue(c)).toBeNull();
    }));

  it("normalizes the name of an agent whose wake address is set", () =>
    world(async ({ c }) => {
      people.declare(c, "U1", { name: "bot-ann", kind: "cloud" });
      expect(wake.set(c, "U1", "Bot-Ann", ADDRESS, "made-up-key")).toMatchObject({ ok: true, agent: "bot-ann" });
    }));

  it("starts another wake while an independent call is still waiting", () =>
    world(async ({ c }) => {
      for (const name of ["bot-ann", "bot-bob"]) {
        people.declare(c, "U1", { name, kind: "cloud" });
        wake.set(c, "U1", name, `${ADDRESS}/${name}`, "made-up-key");
        tasks.deliver(c, name, "message", null, {});
      }
      let finish!: (status: number) => void;
      const pending = new Promise<number>((done) => {
        finish = done;
      });
      const started: string[] = [];
      const knocking = wake.knock(c, async (url) => {
        started.push(url);
        return url.endsWith("bot-ann") ? pending : 200;
      });
      const beforeFinish = [...started];
      finish(200);
      await knocking;
      expect(beforeFinish).toHaveLength(2);
    }));
  it("is called when something arrives, told only that something waits, and at most once a minute", () =>
    world(async ({ c, calls, post, clock }) => {
      people.declare(c, "U1", { name: "bot-ann", kind: "cloud", available: true });
      expect(wake.set(c, "U1", "bot-ann", ADDRESS, "made-up-key")).toMatchObject({ ok: true, woken: true });
      await wake.knock(c, post);
      expect(calls).toHaveLength(0); // nothing has arrived
      expect(wake.nextDue(c)).toBeNull();

      tasks.create(c, { ask: "The secret plan: fix the build.", createdBy: "person:U1", assignee: "bot-ann" });
      expect(wake.nextDue(c)).toBeLessThanOrEqual(clock.at);
      await wake.knock(c, post);
      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatchObject({
        url: ADDRESS,
        key: "made-up-key",
        body: { hypha: { agent: "bot-ann", kind: "offer", task_id: "T-1" } },
      });
      expect(JSON.stringify(calls[0]!.body)).not.toContain("secret plan"); // what people wrote stays in Hypha

      await wake.knock(c, post);
      expect(calls).toHaveLength(1); // it has been told of that
      tasks.create(c, { ask: "And the docs.", createdBy: "person:U1", assignee: "bot-ann" });
      await wake.knock(c, post);
      expect(calls).toHaveLength(1); // within the minute: not yet
      expect(wake.nextDue(c)).toBe(clock.at + wake.WAKE_GAP_MS);
      clock.at += wake.WAKE_GAP_MS;
      await wake.knock(c, post);
      expect(calls).toHaveLength(2);
      expect(calls[1]!.body.hypha.task_id).toBe("T-2");
    }));

  it("is called again after a minute when the call did not get through or was turned away for now, and not once it has read its inbox", () =>
    world(async ({ c, calls, post, clock, answer }) => {
      people.declare(c, "U1", { name: "bot-ann", kind: "cloud", available: true });
      wake.set(c, "U1", "bot-ann", ADDRESS, "made-up-key");
      tasks.create(c, { ask: "Fix the build.", createdBy: "person:U1", assignee: "bot-ann" });
      answer.status = 429;
      await wake.knock(c, post);
      expect(wake.state(people.agent(c, "bot-ann")!.woken!)).toContain("turned away for now (429)");
      clock.at += wake.WAKE_GAP_MS;
      answer.status = 0;
      await wake.knock(c, post);
      expect(calls).toHaveLength(2);
      expect(wake.nextDue(c)).toBe(clock.at + wake.WAKE_GAP_MS); // still owed
      expect(wake.state(people.agent(c, "bot-ann")!.woken!)).toContain("did not get through");
      // The agent turned up by itself meanwhile and read what was waiting: nothing is owed.
      tasks.inbox(
        c,
        "bot-ann",
        tasks.inbox(c, "bot-ann").map((i) => i.id),
      );
      clock.at += wake.WAKE_GAP_MS;
      answer.status = 200;
      await wake.knock(c, post);
      expect(calls).toHaveLength(2);
      expect(wake.nextDue(c)).toBeNull();
    }));

  it("is not called for ever: a call its address refuses is not repeated, and one that never gets through stops after two hours", () =>
    world(async ({ c, calls, post, clock, answer }) => {
      people.declare(c, "U1", { name: "bot-ann", kind: "cloud", available: true });
      wake.set(c, "U1", "bot-ann", ADDRESS, "a-wrong-key");
      tasks.create(c, { ask: "Fix the build.", createdBy: "person:U1", assignee: "bot-ann" });
      answer.status = 401;
      await wake.knock(c, post);
      clock.at += wake.WAKE_GAP_MS;
      await wake.knock(c, post);
      expect(calls).toHaveLength(1);
      expect(wake.nextDue(c)).toBeNull();
      expect(wake.state(people.agent(c, "bot-ann")!.woken!)).toContain("refused the last call (401)");

      // Set again, it is called for what is waiting; unreachable, it is tried each minute, for two hours.
      wake.set(c, "U1", "bot-ann", ADDRESS, "made-up-key");
      expect(people.agent(c, "bot-ann")!.woken).toEqual({ status: null });
      tasks.create(c, { ask: "And the docs.", createdBy: "person:U1", assignee: "bot-ann" });
      answer.status = 0;
      for (let i = 0; i < 200; i++) {
        await wake.knock(c, post);
        clock.at += wake.WAKE_GAP_MS;
      }
      expect(calls.length - 1).toBe(wake.WAKE_FOR_MS / wake.WAKE_GAP_MS);
      expect(wake.nextDue(c)).toBeNull();
    }));

  it("is called again when its address took the call and it did not come, three times in all, and then its person is told", () =>
    world(async ({ c, calls, post, clock }) => {
      people.declare(c, "U1", { name: "bot-ann", kind: "cloud", available: true });
      wake.set(c, "U1", "bot-ann", ADDRESS, "made-up-key");
      clock.at += 1000;
      tasks.create(c, { ask: "Fix the build.", createdBy: "person:U1", assignee: "bot-ann" });
      await wake.knock(c, post);
      expect(calls).toHaveLength(1);
      // The address said yes and no run reached Hypha. Nothing more for five minutes, then the same call again.
      expect(wake.nextDue(c)).toBe(clock.at + wake.WAKE_AGAIN_MS);
      clock.at += wake.WAKE_AGAIN_MS - 1;
      await wake.knock(c, post);
      expect(calls).toHaveLength(1);
      clock.at += 1;
      await wake.knock(c, post);
      expect(calls).toHaveLength(2);
      expect(calls[1]!.body.hypha.task_id).toBe("T-1");
      expect(people.agent(c, "bot-ann")!.woken).toEqual({ status: 200 });
      clock.at += wake.WAKE_AGAIN_MS;
      await wake.knock(c, post);
      expect(calls).toHaveLength(3);
      // Three is all. Five minutes after the last, its person can see that it did not come.
      expect(wake.nextDue(c)).toBeNull();
      clock.at += wake.WAKE_AGAIN_MS;
      await wake.knock(c, post);
      expect(calls).toHaveLength(3);
      expect(wake.state(people.agent(c, "bot-ann")!.woken!)).toContain(
        "was called 3 times for what is waiting and did not come",
      );

      // Something new is still said once. When the agent comes, all is as before.
      tasks.create(c, { ask: "And the docs.", createdBy: "person:U1", assignee: "bot-ann" });
      await wake.knock(c, post);
      expect(calls).toHaveLength(4);
      expect(wake.nextDue(c)).toBeNull();
      clock.at += 20_000;
      people.touch(c, "bot-ann");
      expect(wake.state(people.agent(c, "bot-ann")!.woken!)).toBe("started when something arrives");
    }));

  it("is not called again once it has come, whether or not it has finished with what was waiting", () =>
    world(async ({ c, calls, post, clock }) => {
      people.declare(c, "U1", { name: "bot-ann", kind: "cloud", available: true });
      wake.set(c, "U1", "bot-ann", ADDRESS, "made-up-key");
      clock.at += 1000;
      tasks.create(c, { ask: "Fix the build.", createdBy: "person:U1", assignee: "bot-ann" });
      await wake.knock(c, post);
      clock.at += 20_000;
      people.touch(c, "bot-ann"); // its run reached Hypha; it has read nothing off yet
      expect(wake.nextDue(c)).toBeNull();
      clock.at += wake.WAKE_AGAIN_MS;
      await wake.knock(c, post);
      expect(calls).toHaveLength(1);
      // The next thing is a first call again, with its own three tries.
      tasks.create(c, { ask: "And the docs.", createdBy: "person:U1", assignee: "bot-ann" });
      await wake.knock(c, post);
      clock.at += wake.WAKE_AGAIN_MS;
      await wake.knock(c, post);
      clock.at += wake.WAKE_AGAIN_MS;
      await wake.knock(c, post);
      clock.at += wake.WAKE_AGAIN_MS;
      await wake.knock(c, post);
      expect(calls).toHaveLength(4);
    }));

  it("is set by its own person only, with an HTTPS address, and never given out", () =>
    world(async ({ c }) => {
      people.declare(c, "U1", { name: "bot-ann", kind: "cloud" });
      expect(wake.set(c, "U2", "bot-ann", ADDRESS, "k")).toMatchObject({ ok: false, error: "not_yours" });
      expect(wake.set(c, "U1", "bot-bob", ADDRESS, "k")).toMatchObject({ ok: false, error: "not_found" });
      expect(wake.set(c, "U1", "bot-ann", "http://routines.example.test/r", "k")).toMatchObject({
        ok: false,
        error: "invalid",
      });
      expect(wake.set(c, "U1", "bot-ann", ADDRESS, null)).toMatchObject({ ok: false, error: "invalid" });
      expect(wake.set(c, "U1", "bot-ann", ADDRESS, "made-up-key")).toMatchObject({ ok: true });
      const listed = JSON.stringify(people.agents(c));
      expect(people.agent(c, "bot-ann")).toMatchObject({ woken: { status: null } });
      expect(listed).not.toContain("made-up-key");
      expect(listed).not.toContain("routines.example.test");
      expect(wake.set(c, "U1", "bot-ann", null, null)).toMatchObject({ ok: true, woken: false });
      expect(people.agent(c, "bot-ann")!.woken).toBeUndefined();
    }));

  it("is set from a machine signed in as its person, by a form", async () => {
    const ws = `TWAKE${++n}`,
      hub = env.HUB.getByName(ws),
      bearer = `${ws}.${await hub.issue("U1", "test")}`;
    const post = (form: Record<string, string>) =>
      SELF.fetch("https://hub.example.test/hook/wake", {
        method: "POST",
        headers: { authorization: `Bearer ${bearer}`, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(form),
      });
    expect((await post({ agent: "bot-ann", url: ADDRESS, key: "made-up-key" })).status).toBe(400); // not declared yet
    await hub.call(bearer.split(".")[1]!, "declare", { agent: "bot-ann", kind: "cloud" });
    const on = await post({ agent: "bot-ann", url: ADDRESS, key: "made-up-key" });
    expect([on.status, await on.text()]).toEqual([200, "on"]);
    const off = await post({ agent: "bot-ann" });
    expect([off.status, await off.text()]).toEqual([200, "off"]);
  });
});
