// An agent that runs only when called: its person says where, and the hub calls when something arrives.
import { env, runInDurableObject } from "cloudflare:test";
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
});
