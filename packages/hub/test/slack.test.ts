// Slack in both directions, with a stand-in for Slack's API that records what it was asked to post.
import { env, runDurableObjectAlarm, runInDurableObject, SELF } from "cloudflare:test";
import { used } from "./used";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Ctx } from "../src/db";
import * as conversations from "../src/conversations";
import * as forms from "../src/forms";
import * as people from "../src/people";
import * as slack from "../src/slack";
import * as tasks from "../src/tasks";
import { version as RELEASE } from "../../../package.json";

let n = 0;
type Call = { method: string; body: any };
async function world<T>(
  fn: (w: { c: Ctx; calls: Call[]; send: slack.Send; fail: { on: boolean } }) => Promise<T>,
): Promise<T> {
  const stub = await used(env.HUB.getByName(`slack-${++n}`));
  return runInDurableObject(stub, (_obj, state) => {
    const calls: Call[] = [],
      fail = { on: false };
    let ts = 100;
    const send: slack.Send = async (method, body) => {
      if (fail.on) return { ok: false, error: "ratelimited" };
      calls.push({ method, body });
      return { ok: true, ts: `${++ts}.0` };
    };
    return fn({ c: { sql: state.storage.sql, now: () => 1_800_000_000_000 }, calls, send, fail });
  });
}
const mention = (id: string, text: string, over: Record<string, unknown> = {}) => ({
  event_id: id,
  api_app_id: "A1",
  event: { type: "app_mention", user: "U1", channel: "C1", text: `<@UBOT> ${text}`, ts: "50.0", ...over },
});
const opened = (id: string, user: string, tab = "home") => ({
  event_id: id,
  api_app_id: "A1",
  event: { type: "app_home_opened", user, channel: "D1", tab },
});
/** The id of the event in which a task last asked a person something: what its buttons carry. */
const asking = (c: Ctx, id: string) =>
  c.sql.exec("SELECT MAX(id) AS id FROM events WHERE task_id = ? AND type IN ('asked', 'gate_asked')", id).one()
    .id as number;
const texts = (calls: Call[]) => calls.filter((x) => x.method === "chat.postMessage").map((x) => x.body.text);
const later = (c: Ctx, ms = 30_000): Ctx => ({ ...c, now: () => c.now() + ms });

const signed = async (path: string, body: string, type: string, secret = "made-up-signing-secret") => {
  const ts = String(Math.floor(Date.now() / 1000));
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`v0:${ts}:${body}`)));
  return SELF.fetch(`https://hub.test${path}`, {
    method: "POST",
    body,
    headers: {
      "content-type": type,
      "x-slack-request-timestamp": ts,
      "x-slack-signature": `v0=${[...mac].map((b) => b.toString(16).padStart(2, "0")).join("")}`,
    },
  });
};

describe("out: a task's thread", () => {
  it("opens with a card where the person asked, then shows each event once and in order", () =>
    world(async ({ c, calls, send }) => {
      slack.onEvent(c, mention("E1", "fix the build"));
      await slack.project(c, send);
      expect(calls[0]).toMatchObject({
        method: "chat.postMessage",
        body: { channel: "C1", text: "T-1: fix the build", metadata: { event_payload: { task_id: "T-1" } } },
      });
      expect(calls[0]!.body.thread_ts).toBeUndefined();

      const { epoch } = tasks.claim(c, "T-1", "host-a") as any;
      tasks.post(c, "T-1", "host-a", epoch, "progress", "Found it.");
      tasks.ask(c, "T-1", "host-a", epoch, "Delete the old branch?", true);
      await slack.project(c, send);
      await slack.project(c, send); // nothing new: nothing posted twice
      const thread = calls.filter((x) => x.body.thread_ts === "101.0");
      expect(thread.map((x) => x.body.text)).toEqual([
        "`host-a` took this.",
        "`host-a`: Found it.",
        "<@U1> `host-a` needs a yes or no: Delete the old branch?",
      ]);
      expect(thread.at(-1)!.body.blocks[1].elements.map((b: any) => [b.action_id, b.value])).toEqual([
        ["approve", `T-1 ${asking(c, "T-1")}`],
        ["decline", `T-1 ${asking(c, "T-1")}`],
      ]);
      // The card follows the task's state.
      expect(calls.filter((x) => x.method === "chat.update").at(-1)!.body.blocks[0].text.text).toContain(
        "waiting for approval",
      );
    }));

  it("shows what an agent wrote as the Markdown it is, and says who ran a finished task", () =>
    world(async ({ c, calls, send }) => {
      slack.onEvent(c, mention("E1", "count the files"));
      const { epoch } = tasks.claim(c, "T-1", "host-a") as any;
      tasks.complete(c, "T-1", "host-a", epoch, "completed", "There are **11 files**.\n\n1. `a.md`");
      await slack.project(c, send);
      const done = calls.filter((x) => x.method === "chat.postMessage").at(-1)!.body;
      expect(done.text).toBe("<@U1> done (`host-a`): There are **11 files**.\n\n1. `a.md`");
      expect(done.blocks).toEqual([
        { type: "section", text: { type: "mrkdwn", text: "<@U1> done (`host-a`):" } },
        { type: "markdown", text: "There are **11 files**.\n\n1. `a.md`" },
        {
          type: "actions",
          elements: [
            {
              type: "button",
              text: { type: "plain_text", text: "Ask for changes…" },
              action_id: "change",
              value: "T-1",
            },
          ],
        },
      ]);
      expect(calls.filter((x) => x.method === "chat.update").at(-1)!.body.blocks[1].elements[0].text).toBe(
        "Opened by <@U1> · run by `host-a`",
      );
    }));

  it("takes a message sent to Hypha itself as personal work, once, and an answer typed in that conversation", () =>
    world(async ({ c, calls }) => {
      // Slack names the conversation with a person by an id of its own, in events and in what it answers.
      let at = 200;
      const send: slack.Send = async (method, body) => {
        const ts = `${++at}.0`;
        calls.push({ method, body: { ...body, sent_ts: ts } });
        return { ok: true, ts, channel: "D1" };
      };
      const dm = (id: string, text: string, over: Record<string, unknown> = {}) => ({
        event_id: id,
        api_app_id: "A1",
        event: { type: "message", channel_type: "im", user: "U1", channel: "D1", text, ts: "60.0", ...over },
      });
      slack.onEvent(c, dm("E1", "fix the build"));
      slack.onEvent(c, {
        ...dm("E2", "<@UBOT> fix the build"),
        event: { ...dm("E2", "<@UBOT> fix the build").event, type: "app_mention" },
      }); // the same message, told of twice
      expect(tasks.get(c, "T-1")).toMatchObject({ ask: "fix the build", createdBy: "person:U1", channel: null });
      expect(tasks.get(c, "T-2")).toBeFalsy();

      // Work an agent opened is shown to its person by their id; replies come from the conversation's own id.
      people.declare(c, "U1", { name: "claude-u1" });
      tasks.create(c, { ask: "Whole", createdBy: "agent:claude-u1", assignee: "host-a" });
      const { epoch } = tasks.claim(c, "T-2", "host-a") as any;
      tasks.ask(c, "T-2", "host-a", epoch, "Which one?");
      await slack.project(c, send);
      const card = calls.find((x) => x.body.text === "T-2: Whole")!.body;
      expect(card.channel).toBe("U1");
      slack.onEvent(c, dm("E3", "the first", { ts: "61.0", thread_ts: card.sent_ts }));
      expect(tasks.get(c, "T-2")!.state).toBe("working");
      const before = calls.length;
      await slack.project(c, send);
      expect(calls.slice(before).filter((x) => x.method === "chat.postMessage")).toEqual([]); // the answer is not said again
    }));

  it("shows a task an agent opened to the person the agent belongs to, and child tasks in the same thread", () =>
    world(async ({ c, calls, send }) => {
      people.declare(c, "U7", { name: "claude-ann" });
      tasks.create(c, { ask: "Whole", createdBy: "agent:claude-ann", assignee: "host-a" });
      tasks.claim(c, "T-1", "host-a");
      tasks.create(c, { ask: "Part", createdBy: "agent:host-a", parentId: "T-1", assignee: "host-b" });
      await slack.project(c, send);
      expect(calls[0]!.body.channel).toBe("U7");
      expect(texts(calls).at(-1)).toBe("*T-2* opened by `host-a` for `host-b`: Part");
      expect(calls.at(-1)!.body.thread_ts).toBe("101.0");
    }));

  it("says what a task is held back for where it shows that it was opened, and says when it is offered", () =>
    world(async ({ c, calls, send }) => {
      people.declare(c, "U7", { name: "claude-ann" });
      const cardOf = (id: string) => {
        const opened = calls.find((x) => x.method === "chat.postMessage" && x.body.text.startsWith(`${id}: `))!,
          drawn = calls.filter((x) => x.method === "chat.update" && x.body.text.startsWith(`${id}: `)).at(-1);
        return (drawn ?? opened).body.blocks
          .filter((b: any) => b.type !== "actions")
          .map((b: any) => b.text?.text ?? b.elements[0].text);
      };
      const end = (id: string, agent: string) => {
        const { epoch } = tasks.claim(c, id, agent) as any;
        tasks.complete(c, id, agent, epoch, "completed", "Done.");
      };
      tasks.create(c, { ask: "Whole", createdBy: "agent:claude-ann", assignee: "host-a" });
      tasks.claim(c, "T-1", "host-a");
      tasks.create(c, { ask: "Part", createdBy: "agent:host-a", parentId: "T-1", assignee: "host-b" });
      tasks.create(c, { ask: "Next", createdBy: "agent:host-a", parentId: "T-1", assignee: "host-c", after: ["T-2"] });
      // A first task has no line for being opened: its card says what it is held back for.
      tasks.create(c, { ask: "Afterwards", createdBy: "agent:claude-ann", assignee: "host-d", after: ["T-2", "T-3"] });
      await slack.project(c, send);
      expect(texts(calls)).toEqual([
        "T-1: Whole",
        "`host-a` took this.",
        "*T-2* opened by `host-a` for `host-b`: Part", // one that waits for nothing says nothing more than it did
        "*T-3* opened by `host-a` for `host-c`, to be offered once T-2 is completed: Next",
        "T-4: Afterwards",
      ]);
      expect(cardOf("T-4")).toEqual([
        "*T-4* · waiting for T-2 and T-3\nAfterwards",
        "Opened by `claude-ann` · for `host-d`",
      ]);
      expect(cardOf("T-1")).toEqual(["*T-1* · being worked on\nWhole", "Opened by `claude-ann` · held by `host-a`"]);

      end("T-2", "host-b");
      await slack.project(c, send);
      expect(texts(calls).slice(-3)).toEqual([
        "*T-2* `host-b` took this.",
        "*T-2* done (`host-b`): Done.",
        "*T-3* T-2 is completed: offered to `host-c`.",
      ]);
      // One named for nobody is its person's own to take, and says so when it may be taken.
      tasks.create(c, { ask: "Anyone's", createdBy: "agent:host-a", parentId: "T-1", after: ["T-3"] });
      end("T-3", "host-c");
      await slack.project(c, send);
      expect(texts(calls).slice(-2)).toEqual([
        "T-2 and T-3 are completed: offered to `host-d`.",
        "*T-5* T-3 is completed: this can be taken now.",
      ]);
      expect(cardOf("T-4")).toEqual([
        "*T-4* · waiting to be taken\nAfterwards",
        "Opened by `claude-ann` · offered to `host-d`",
      ]);

      // Its Home says the same of it while it waits.
      tasks.create(c, { ask: "Last of all", createdBy: "agent:claude-ann", assignee: "host-d", after: ["T-4"] });
      expect(JSON.stringify(slack.homeView(c, "U7").blocks)).toContain(
        "*T-6* · waiting for T-4 · for `host-d`\\nLast of all",
      );
    }));

  it("keeps its place when Slack refuses, and carries on later", () =>
    world(async ({ c, calls, send, fail }) => {
      slack.onEvent(c, mention("E1", "fix the build"));
      await slack.project(c, send);
      const { epoch } = tasks.claim(c, "T-1", "host-a") as any;
      tasks.post(c, "T-1", "host-a", epoch, "progress", "One.");
      fail.on = true;
      await slack.project(c, send);
      tasks.post(c, "T-1", "host-a", epoch, "progress", "Two.");
      fail.on = false;
      await slack.project(later(c), send);
      expect(texts(calls).slice(1)).toEqual(["`host-a` took this.", "`host-a`: One.", "`host-a`: Two."]);
    }));
});

describe("out: when Slack will not take a post", () => {
  it("lets a second conversation through while the first is rate limited", () =>
    world(async ({ c }) => {
      const destinations: string[] = [];
      let down = true;
      for (const [channel, user] of [
        ["C111", "U1"],
        ["C222", "U2"],
      ]) {
        const t = tasks.create(c, { ask: "Check the build", createdBy: `person:${user}`, channel: channel! });
        if (!t.ok) throw new Error(t.message);
        c.sql.exec("INSERT INTO slack_threads (context_id, channel) VALUES (?, ?)", t.task.id, channel!);
      }
      const send: slack.Send = async (method, body) => {
        if (method === "chat.postMessage") destinations.push(String(body.channel));
        if (down && body.channel === "C111") return { ok: false, error: "ratelimited", retryAfterMs: 90_000 };
        return { ok: true, ts: "1.0" };
      };
      await slack.project(c, send);
      down = false;
      expect(slack.nextDue(c)).toBe(c.now() + 90_000);
      await slack.project(later(c, 89_999), send);
      expect(destinations).toEqual(["C111", "C222"]);
      await slack.project(later(c, 90_000), send);
      expect(destinations).toEqual(["C111", "C222", "C111"]);
    }));

  it("recovers a root post Slack accepted before its response was lost", () =>
    world(async ({ c }) => {
      slack.onEvent(c, mention("E1", "Check the build", { channel: "C111" }));
      const messages: Record<string, unknown>[] = [],
        history: Record<string, unknown>[] = [];
      const send: slack.Send = async (method, body) => {
        if (method === "conversations.history") {
          history.push(body);
          return body.cursor
            ? { ok: true, messages }
            : { ok: true, messages: [], response_metadata: { next_cursor: "next" } };
        }
        if (method === "chat.postMessage" && !body.thread_ts) {
          messages.push({ ts: "2.0", metadata: body.metadata });
          if (messages.length === 1) throw new TypeError("simulated lost response after accept");
        }
        return { ok: true, ts: "2.0" };
      };
      await slack.project(c, send);
      await slack.project(later(c), send);
      expect(messages).toHaveLength(1);
      expect(history).toMatchObject([{ channel: "C111", include_all_metadata: true }, { cursor: "next" }]);
      expect(messages[0]).toMatchObject({ metadata: { event_payload: { delivery_id: expect.any(String) } } });
      expect(c.sql.exec("SELECT thread_ts FROM slack_threads").one().thread_ts).toBe("2.0");
    }));

  it("recovers an accepted thread reply before sending the following line", () =>
    world(async ({ c }) => {
      slack.onEvent(c, mention("E1", "Check the build"));
      const lease = tasks.claim(c, "T-1", "host-a");
      if (!lease.ok) throw new Error(lease.message);
      tasks.post(c, "T-1", "host-a", lease.epoch, "progress", "Next line.");
      const replies: { ts: string; metadata: any; text: string }[] = [];
      const send: slack.Send = async (method, body) => {
        if (method === "conversations.replies") {
          expect(body).toMatchObject({ channel: "C1", ts: "1.0", include_all_metadata: true });
          return { ok: true, messages: replies };
        }
        if (method === "chat.postMessage" && body.thread_ts) {
          replies.push({ ts: `${2 + replies.length}.0`, metadata: body.metadata, text: String(body.text) });
          if (replies.length === 1) throw new DOMException("lost response", "TimeoutError");
        }
        return { ok: true, ts: replies.at(-1)?.ts ?? "1.0" };
      };
      await slack.project(c, send);
      expect(replies.map((r) => r.text)).toEqual(["`host-a` took this."]);
      await slack.project(later(c), send);
      expect(replies.map((r) => r.text)).toEqual(["`host-a` took this.", "`host-a`: Next line."]);
      expect(replies[0]!.metadata.event_payload.delivery_id).not.toBe(replies[1]!.metadata.event_payload.delivery_id);
    }));

  it("uses a known DM for history and keeps the ordinary retry if Slack denies history", () =>
    world(async ({ c }) => {
      slack.onEvent(c, { event_id: "Home", event: { type: "app_home_opened", user: "U1", channel: "D1" } });
      tasks.create(c, { ask: "Personal work", createdBy: "person:U1" });
      const attempts: Call[] = [];
      const send: slack.Send = async (method, body) => {
        if (method === "conversations.history") {
          attempts.push({ method, body });
          return { ok: false, error: "missing_scope" };
        }
        if (method === "chat.postMessage") {
          attempts.push({ method, body });
          if (attempts.length === 1) throw new TypeError("lost response");
        }
        return { ok: true, ts: "1.0", channel: "D1" };
      };
      await slack.project(c, send);
      await slack.project(later(c), send);
      expect(attempts).toMatchObject([
        { method: "chat.postMessage", body: { channel: "U1" } },
        { method: "conversations.history", body: { channel: "D1" } },
        { method: "chat.postMessage", body: { channel: "U1" } },
      ]);
      expect(attempts[2]!.body.metadata).toEqual(attempts[0]!.body.metadata);
    }));

  it("resumes queued events after the old workspace cursor without reopening its card", () =>
    world(async ({ c, calls, send }) => {
      slack.onEvent(c, mention("E1", "Already shown"));
      c.sql.exec("UPDATE slack_threads SET thread_ts = '22.0' WHERE context_id = 'T-1'");
      c.sql.exec("INSERT INTO meta (k, v) SELECT 'slack_cursor', CAST(MAX(id) AS TEXT) FROM events");
      tasks.claim(c, "T-1", "host-a");
      slack.onEvent(c, mention("E2", "Waiting at upgrade", { ts: "51.0" }));
      await slack.project(c, send);
      await slack.project(c, send);
      expect(texts(calls)).toEqual(["`host-a` took this.", "T-2: Waiting at upgrade"]);
      expect(calls[0]!.body.thread_ts).toBe("22.0");
    }));

  it("leaves out what belongs to a conversation that is gone, and keeps every other thread going", () =>
    world(async ({ c, calls }) => {
      // Slack as the hub meets it: a refusal is thrown, with Slack's own word for it.
      let at = 300;
      const send: slack.Send = async (method, body) => {
        if (method === "chat.update") throw new Error("chat.update: message_not_found");
        if (body.channel === "CGONE" && body.thread_ts) throw new Error("chat.postMessage: is_archived");
        calls.push({ method, body });
        return { ok: true, ts: `${++at}.0` };
      };
      slack.onEvent(c, mention("E1", "first", { channel: "CGONE", ts: "51.0" }));
      slack.onEvent(c, mention("E2", "second", { ts: "52.0" }));
      tasks.claim(c, "T-1", "host-a");
      tasks.claim(c, "T-2", "host-a");
      await slack.project(c, send);
      expect(texts(calls)).toEqual(["T-1: first", "T-2: second", "`host-a` took this."]);
      expect(calls.at(-1)!.body.channel).toBe("C1");
      expect(slack.onCommand(c, "U1", "").text).toContain(
        "Part of T-1's thread could not be shown (`chat.postMessage: is_archived`",
      );
    }));

  it("keeps a thread in order through ten minutes of failed sends", () =>
    world(async ({ c, send }) => {
      slack.onEvent(c, mention("E1", "first"));
      const lease = tasks.claim(c, "T-1", "host-a");
      if (!lease.ok) throw new Error(lease.message);
      await slack.project(c, send);
      tasks.post(c, "T-1", "host-a", lease.epoch, "progress", "One.");
      tasks.post(c, "T-1", "host-a", lease.epoch, "progress", "Two.");

      let down = true;
      const delivered: string[] = [];
      const post: slack.Send = async (method, body) => {
        expect(method).toBe("chat.postMessage"); // a definite refusal does not need history
        if (down && body.text === "`host-a`: One.") return { ok: false, error: "internal_error" };
        delivered.push(String(body.text));
        return { ok: true, ts: `${10 + delivered.length}.0` };
      };
      for (const offset of [0, 30, 90, 210, 450]) await slack.project(later(c, offset * 1000), post);
      down = false;
      await slack.project(later(c, 600_000), post);
      expect(delivered).toEqual([]);
      expect(slack.nextDue(c)).toBe(c.now() + 930_000);
      await slack.project(later(c, 930_000), post);
      await slack.project(later(c, 930_000), post);
      expect(delivered).toEqual(["`host-a`: One.", "`host-a`: Two."]);
    }));

  it("records a refusal only after 24 hours and keeps later work moving", () =>
    world(async ({ c }) => {
      slack.onEvent(c, mention("E1", "first"));
      let attempts = 0;
      const send: slack.Send = async (method) => {
        expect(method).toBe("chat.postMessage"); // a definite refusal does not need history
        attempts++;
        return { ok: false, error: "invalid_auth" };
      };
      const end = c.now() + 86_400_000;
      let at = c.now();
      while (at < end) {
        await slack.project({ ...c, now: () => at }, send);
        const next = slack.nextDue(c);
        expect(next).toBeGreaterThan(at);
        expect(next! - at).toBeLessThanOrEqual(900_000);
        at = next!;
      }
      expect(attempts).toBeGreaterThan(90);
      expect(slack.onCommand({ ...c, now: () => at - 1 }, "U1", "").text).not.toContain("could not be shown");
      await slack.project({ ...c, now: () => at }, send);
      expect(slack.nextDue(c)).toBeNull();
      expect(slack.onCommand({ ...c, now: () => at }, "U1", "").text).toContain(
        "Part of T-1's thread could not be shown (`chat.postMessage: invalid_auth`",
      );
      const delivered: string[] = [];
      const current = { ...c, now: () => at };
      slack.onEvent(current, mention("E2", "another conversation", { ts: "51.0" }));
      await slack.project(current, async (method, body) => {
        if (method === "chat.postMessage") delivered.push(String(body.text));
        return { ok: true, ts: "2.0" };
      });
      expect(delivered).toEqual(["T-2: another conversation"]);
    }));

  it("pauses the 24-hour failure window during a rate limit", () =>
    world(async ({ c }) => {
      slack.onEvent(c, mention("E1", "first"));
      const refused: slack.Send = async () => ({ ok: false, error: "invalid_auth" });
      await slack.project(c, refused);
      await slack.project(later(c), async () => ({ ok: false, error: "ratelimited", retryAfterMs: 90_000_000 }));
      const cooldown = 90_030_000;
      expect(slack.nextDue(c)).toBe(c.now() + cooldown);
      await slack.project(later(c, cooldown), refused);
      expect(slack.nextDue(c)).toBe(c.now() + cooldown + 120_000);
      expect(slack.onCommand(later(c, cooldown), "U1", "").text).not.toContain("could not be shown");
      await slack.project(later(c, cooldown + 120_000), async () => ({ ok: true, ts: "1.0" }));
      expect(slack.nextDue(c)).toBeNull();
    }));
});

describe("controls", () => {
  const session = (c: Ctx, name: string, owner = "U1", more: Record<string, unknown> = {}) => {
    people.declare(c, owner, {
      name,
      kind: "session",
      available: true,
      card: { project: "acme/app" },
      working_on: "Sign-in",
      ...more,
    });
    return c.sql.exec("SELECT address FROM directory WHERE name = ?", name).one().address as string;
  };
  const typed = (about: string, callback_id: string, value: string) => ({
    callback_id,
    private_metadata: about,
    state: { values: { text: { text: { value } } } },
  });
  const press = (c: Ctx, action_id: string, value: string, id = "U1") =>
    slack.onAction(c, { user: { id }, actions: [{ action_id, value }] });
  /** The buttons under what is listed. Home begins with three that are always there. */
  const buttons = (blocks: any[]) =>
    blocks
      .flatMap((b) => [...(b.type === "actions" ? b.elements : []), ...(b.accessory ? [b.accessory] : [])])
      .filter((b) => !["start", "away", "team"].includes(b.action_id));

  it("shows each session on Home with what it does, and a message starts one private thread both can write in", () =>
    world(async ({ c, calls, send }) => {
      const at = session(c, "web-lead");
      session(c, "listed-only", "U1", { available: false, working_on: "" });
      session(c, "theirs", "U2");
      const home = slack.homeView(c, "U1");
      const shown = JSON.stringify(home.blocks);
      expect(shown).toContain("*web-lead* · acme/app\\nSign-in\\nhere · said");
      expect(shown).toContain("*listed-only* · acme/app\\n_Has not said what it is doing yet._");
      expect(shown).not.toContain("theirs");
      expect(buttons(home.blocks).map((b) => [b.action_id, b.value])).toEqual([["write", at]]);

      expect(JSON.stringify(forms.opens(c, "U1", "write", at))).toContain("To *web-lead* · acme/app");
      expect(forms.opens(c, "U2", "write", at)).not.toHaveProperty("callback_id"); // not theirs to write to
      expect(forms.sent(c, "U1", typed(at, "write", "  "))).toMatchObject({ response_action: "errors" });
      expect(forms.sent(c, "U2", typed(at, "write", "Hello"))).toMatchObject({ response_action: "errors" });
      expect(forms.sent(c, "U1", typed(at, "write", "Is it <done>? <!channel>"))).toMatchObject({
        response_action: "update",
      });
      expect(tasks.inbox(c, "web-lead")).toMatchObject([
        { kind: "message", body: { own: true, text: "Is it <done>? <!channel>", conversation: "C-1" } },
      ]);
      expect(tasks.get(c, "T-1")).toBeUndefined(); // a message, not a task
      expect(slack.nextDue(c)).toBe(0);
      await slack.project(c, send);
      expect(texts(calls)).toEqual([
        "C-1 · You and web-lead. Write here and it reads it. Only you see this.",
        "<@U1> Is it &lt;done&gt;? &lt;!channel&gt;",
      ]);
      expect(calls[0]!.body.channel).toBe("U1");

      // The answer names the person, so that Slack tells them. The next message goes on in the same thread.
      expect(
        await conversations.send(c, "U1", "web-lead", { agent: "web-lead", conversation: "C-1", text: "Nearly." }),
      ).toMatchObject({ ok: true });
      forms.sent(c, "U1", typed(at, "write", "Good."));
      await slack.project(c, send);
      expect(texts(calls).slice(2)).toEqual(["<@U1> `web-lead` Nearly.", "<@U1> Good."]);
      expect(new Set(calls.slice(1).map((x) => x.body.thread_ts))).toEqual(new Set(["101.0"]));

      // What is typed in the thread reaches it too, and is not said again.
      slack.onEvent(c, {
        event_id: "E9",
        api_app_id: "A1",
        event: {
          type: "message",
          channel_type: "im",
          user: "U1",
          channel: "U1",
          ts: "70.0",
          thread_ts: "101.0",
          text: "And now?",
        },
      });
      const before = calls.length;
      await slack.project(c, send);
      expect(calls).toHaveLength(before);
      expect(tasks.inbox(c, "web-lead").at(-1)).toMatchObject({ body: { text: "And now?", conversation: "C-1" } });

      people.declare(c, "U1", { name: "web-lead", available: false, card: { ended: true } });
      expect(forms.sent(c, "U1", typed(at, "write", "Still there?"))).toMatchObject({
        response_action: "errors",
        errors: { text: expect.stringContaining("Nothing was sent.") },
      });
    }));

  it("offers a question's choices as buttons in the thread and on Home, and takes them away once it is answered", () =>
    world(async ({ c, calls, send }) => {
      slack.onEvent(c, mention("E1", "fix the build"));
      const { epoch } = tasks.claim(c, "T-1", "host-a") as any;
      expect(tasks.ask(c, "T-1", "host-a", epoch, "Sure?", true, ["Yes", "No"])).toMatchObject({ error: "invalid" });
      tasks.ask(c, "T-1", "host-a", epoch, "Rebase or merge?", false, ["Rebase", "Merge"]);
      const about = `T-1 ${asking(c, "T-1")}`;
      await slack.project(c, send);
      const question = calls.filter((x) => x.method === "chat.postMessage").at(-1)!.body;
      expect(question.text).toMatch(/^<@U1> `host-a` asks: Rebase or merge\?/);
      const offered = [
        ["Rebase", "choose-0", `${about} 0`],
        ["Merge", "choose-1", `${about} 1`],
      ];
      const facts = (b: any) => [b.text.text, b.action_id, b.value];
      expect(buttons(question.blocks).map(facts)).toEqual(offered);
      expect(buttons(slack.homeView(c, "U1").blocks).slice(0, 3).map(facts)).toEqual([
        ...offered,
        ["Answer in words", "answer", about],
      ]);
      expect(press(c, "choose-7", `${about} 7`)).toBe(false);
      expect(press(c, "choose-1", `${about} 1`)).toBe(true);
      expect(press(c, "choose-0", `${about} 0`)).toBe(false); // it has its answer
      expect(tasks.inbox(c, "host-a").at(-1)).toMatchObject({ kind: "answer", body: { text: "Merge" } });
      await slack.project(c, send);
      const settled = calls.find((x) => x.method === "chat.update" && x.body.text === question.text)!.body;
      expect(buttons(settled.blocks)).toEqual([]);
      expect(settled.blocks.at(-1).elements[0].text).toBe("<@U1>: Merge");
      expect(c.sql.exec("SELECT k FROM meta WHERE k LIKE 'asked:%'").toArray()).toEqual([]);
    }));

  it("takes an answer written in the form on Home, once, and only for the question it was opened for", () =>
    world(async ({ c, calls, send }) => {
      slack.onEvent(c, mention("E1", "fix the build"));
      const { epoch } = tasks.claim(c, "T-1", "host-a") as any;
      tasks.ask(c, "T-1", "host-a", epoch, "Which name?");
      const about = `T-1 ${asking(c, "T-1")}`;
      expect(forms.opens(c, "U1", "answer", about)).toMatchObject({ callback_id: "answer", private_metadata: about });
      expect(forms.sent(c, "U1", typed(about, "answer", "The <new> one"))).toBeNull();
      expect(tasks.inbox(c, "host-a").at(-1)).toMatchObject({ body: { text: "The <new> one", by: "person:U1" } });
      await slack.project(c, send);
      expect(texts(calls).at(-1)).toBe("<@U1> answered: The &lt;new&gt; one");
      tasks.ask(c, "T-1", "host-a", epoch, "And the old one?");
      expect(forms.sent(c, "U1", typed(about, "answer", "Late"))).toMatchObject({ response_action: "errors" });
      expect(forms.opens(c, "U1", "answer", about)).not.toHaveProperty("callback_id");
      expect(tasks.get(c, "T-1")!.state).toBe("input-required");
    }));

  it("stops a task from its card or from Home after Slack has asked, and says that it is stopping", () =>
    world(async ({ c, calls, send }) => {
      slack.onEvent(c, mention("E1", "fix the build"));
      await slack.project(c, send);
      const [stop] = buttons(calls[0]!.body.blocks);
      expect(stop).toMatchObject({ action_id: "stop", value: "T-1", confirm: { title: { text: "Stop T-1?" } } });
      expect(buttons(slack.homeView(c, "U1").blocks)).toEqual([stop]);
      const { epoch } = tasks.claim(c, "T-1", "host-a") as any;
      expect(press(c, "stop", "T-1", "U9")).toBe(false); // someone who may not see the task
      expect(press(c, "stop", "T-1")).toBe(true);
      await slack.project(c, send);
      const card = calls.filter((x) => x.method === "chat.update").at(-1)!.body;
      expect(card.blocks[0].text.text).toContain("*T-1* · stopping");
      expect(buttons(card.blocks)).toEqual([]);
      tasks.complete(c, "T-1", "host-a", epoch, "canceled", "Stopped.");
      await slack.project(c, send);
      expect(texts(calls).at(-1)).toBe("stopped (`host-a`): Stopped."); // no name: they ended it themselves
      expect(press(c, "stop", "T-1")).toBe(false);
    }));

  it("keeps trying to take a settled question's buttons away, and says what settled that question", () =>
    world(async ({ c, calls, send }) => {
      slack.onEvent(c, mention("E1", "fix the build"));
      const { epoch } = tasks.claim(c, "T-1", "host-a") as any;
      tasks.ask(c, "T-1", "host-a", epoch, "Which?", false, ["One", "Two"]);
      await slack.project(c, send);
      const question = calls.find((x) => String(x.body.text).includes("asks: Which?"))!.body.text;
      press(c, "choose-0", `T-1 ${asking(c, "T-1")} 0`);
      const edits: any[] = [];
      let error: string | null = "internal_error";
      const flaky: slack.Send = async (method, body) => {
        if (method !== "chat.update" || body.text !== question) return send(method, body);
        if (error) return { ok: false, error };
        edits.push(body);
        return { ok: true };
      };
      await slack.project(c, flaky);
      const said = () => texts(calls).filter((x) => x.includes("answered")).length;
      expect([edits.length, said()]).toEqual([0, 0]); // it is written under the question, and not said again
      tasks.complete(c, "T-1", "host-a", epoch, "completed", "Done.");
      error = null;
      await slack.project(later(c, 60_000), flaky);
      expect(edits).toHaveLength(1);
      expect(buttons(edits[0].blocks)).toEqual([]);
      expect(edits[0].blocks.at(-1).elements[0].text).toBe("<@U1>: One"); // not "ended before an answer"
      expect(said()).toBe(0);
      expect(texts(calls).at(-1)).toBe("<@U1> done (`host-a`): Done.");

      // The holder lost its place and took the task again: nobody will read an answer to what it asked before.
      slack.onEvent(c, mention("E3", "and that", { ts: "52.0" }));
      const first = (tasks.claim(c, "T-2", "host-a") as any).epoch;
      tasks.ask(c, "T-2", "host-a", first, "Which?", false, ["One", "Two"]);
      await slack.project(later(c, 60_000), send);
      expect(tasks.claim(c, "T-2", "host-a", first)).toMatchObject({ ok: true });
      await slack.project(later(c, 60_000), flaky);
      expect(edits).toHaveLength(2);
      expect(edits[1].blocks.at(-1).elements[0].text).toContain("taken up again without an answer");

      // A question somebody deleted holds nothing up.
      slack.onEvent(c, mention("E2", "and this", { ts: "51.0" }));
      const again = (tasks.claim(c, "T-3", "host-a") as any).epoch;
      tasks.ask(c, "T-3", "host-a", again, "Which?", false, ["One", "Two"]);
      await slack.project(later(c, 60_000), send);
      expect(c.sql.exec("SELECT k FROM meta WHERE k LIKE 'asked:%'").toArray()).toEqual([{ k: "asked:T-3" }]);
      expect(press(c, "choose-1", `T-3 ${asking(c, "T-3")} 1`)).toBe(true);
      error = "message_not_found";
      await slack.project(later(c, 60_000), flaky);
      expect(c.sql.exec("SELECT k FROM meta WHERE k LIKE 'asked:%'").toArray()).toEqual([]);
      expect(c.sql.exec("SELECT event_id FROM slack_outbox").toArray()).toEqual([]);
    }));

  it("names the person whose work somebody else stopped, and always in Hypha's own words", () =>
    world(async ({ c, calls, send }) => {
      const run = async (id: string, stop: string | null, result: string) => {
        slack.onEvent(c, mention(`E-${id}`, "fix the build", { ts: `${id.slice(2)}.0` }));
        const { epoch } = tasks.claim(c, id, "host-a") as any;
        if (stop) tasks.stop(c, id, `person:${stop}`, "Stopped.");
        tasks.complete(c, id, "host-a", epoch, stop ? "canceled" : "completed", result);
        await slack.project(c, send);
        return texts(calls).at(-1);
      };
      expect(await run("T-1", "U1", "Stopped.")).toBe("stopped (`host-a`): Stopped.");
      expect(await run("T-2", "U2", "Stopped.")).toBe("<@U1> stopped (`host-a`): Stopped.");
      expect(await run("T-3", null, "Ask <@U1>.")).toMatch(/^<@U1> done \(`host-a`\): /);
    }));

  it("takes nothing from an old Home of someone who may no longer see the task", () =>
    world(async ({ c }) => {
      session(c, "web-lead");
      const t = tasks.create(c, { ask: "Fix it", createdBy: "agent:web-lead" });
      if (!t.ok) throw new Error(t.message);
      const { epoch } = tasks.claim(c, "T-1", "host-z") as any;
      tasks.ask(c, "T-1", "host-z", epoch, "Which?", false, ["One", "Two"]);
      const about = `T-1 ${asking(c, "T-1")}`;
      const onHome = (user: string) =>
        slack.onAction(c, {
          user: { id: user },
          container: { type: "view" },
          actions: [{ action_id: "choose-0", value: `${about} 0` }],
        });
      expect(forms.opens(c, "U9", "answer", about)).not.toHaveProperty("callback_id");
      expect(forms.sent(c, "U9", typed(about, "answer", "Mine"))).toMatchObject({ response_action: "errors" });
      expect(onHome("U9")).toBe(false);
      expect(tasks.get(c, "T-1")!.state).toBe("input-required");
      expect(forms.opens(c, "U1", "answer", about)).toHaveProperty("callback_id");
      expect(onHome("U1")).toBe(true);
    }));

  it("keeps a full Home within the hundred blocks and three thousand characters Slack takes", () =>
    world(async ({ c }) => {
      const long = "Words & <more>. ".repeat(300);
      for (let n = 0; n < 40; n++) {
        session(c, `lead-${n}`, "U1", { working_on: "x".repeat(200) });
        people.declare(c, "U1", { name: `box-${n}`, kind: "host", available: true, card: { version: "99.0.0" } });
        const t = tasks.create(c, { ask: long, createdBy: "person:U1" });
        if (!t.ok) throw new Error(t.message);
        const { epoch } = tasks.claim(c, t.task.id, `box-${n}`) as any;
        if (n % 2) tasks.ask(c, t.task.id, `box-${n}`, epoch, long, false, ["One", "Two", "Three", "Four"]);
      }
      const { blocks } = slack.homeView(c, "U1");
      expect(blocks.length).toBeGreaterThan(70);
      expect(blocks.length).toBeLessThanOrEqual(100);
      for (const b of blocks) expect(b.text?.text.length ?? 0).toBeLessThanOrEqual(3000);
      for (const b of buttons(blocks)) expect(b.text.text.length).toBeLessThanOrEqual(75);
    }));

  it("answers a form that Slack sends with what the person is to see", async () => {
    const team = "T0FORMS",
      hub = await used(env.HUB.getByName(team));
    const at = await runInDurableObject(hub, (_obj, state) =>
      session({ sql: state.storage.sql, now: Date.now }, "web-lead"),
    );
    const send = (user: string) =>
      signed(
        "/slack/interactive",
        new URLSearchParams({
          payload: JSON.stringify({
            type: "view_submission",
            team: { id: team },
            user: { id: user },
            view: typed(at, "write", "Hello"),
          }),
        }).toString(),
        "application/x-www-form-urlencoded",
      );
    expect(await (await send("U2")).json()).toMatchObject({ response_action: "errors" });
    expect(await (await send("U1")).json()).toMatchObject({ response_action: "update" });
    expect(
      await runInDurableObject(
        hub,
        (_obj, state) => state.storage.sql.exec("SELECT COUNT(*) AS n FROM conversations").one().n,
      ),
    ).toBe(1);
  });
});

describe("out: a person's Home", () => {
  const published = (calls: Call[], user: string) =>
    calls.filter((x) => x.method === "views.publish" && x.body.user_id === user);
  const text = (view: any) =>
    view.blocks
      .map((b: any) => b.text?.text ?? b.elements?.map((e: any) => e.text?.text ?? e.text).join(" "))
      .join("\n");

  it("is published when the person opens it, and shows their sign-ins, agents and open work", () =>
    world(async ({ c, calls, send }) => {
      await people.issue(c, "U1", "mac");
      people.declare(c, "U1", { name: "host-a", kind: "host", available: true });
      people.declare(c, "U2", { name: "host-b", kind: "host" });
      slack.onEvent(c, mention("E1", "fix the build"));
      tasks.create(c, { ask: "Someone else's", createdBy: "person:U2" });
      await slack.project(c, send);
      expect(published(calls, "U1")).toHaveLength(0); // nobody has opened it

      slack.onEvent(c, opened("E2", "U1"));
      slack.onEvent(c, opened("E3", "U3", "messages")); // the other tab is not the Home
      await slack.project(c, send);
      expect(calls.filter((x) => x.method === "views.publish")).toHaveLength(1);
      const view = published(calls, "U1")[0]!.body.view;
      expect(view.type).toBe("home");
      const shown = text(view);
      expect(shown).toContain("_Nothing is waiting on you._");
      expect(shown).toContain("*T-1* · waiting to be taken · offered to `host-a`\nfix the build\n"); // their own host is here, so it is offered the work
      expect(shown).not.toContain("T-2");
      expect(shown).toContain("• `host-a` (host) · here · taking work");
      expect(shown).not.toContain("host-b");
      expect(shown).toContain("1 in use: `mac`");
      expect(JSON.stringify(forms.opens(c, "U1", "signins", "home"))).toContain(
        "• `mac` · not used yet · `/hypha unlink mac` takes it back",
      );
    }));

  it("shows beside each host the release it says it runs, marked when it is older than the hub, and nothing for one that says none", () =>
    world(async ({ c, calls, send }) => {
      people.declare(c, "U1", { name: "host-new", kind: "host", available: true, card: { version: RELEASE } });
      people.declare(c, "U1", { name: "host-dev", kind: "host", card: { version: `${RELEASE}+checkout` } });
      people.declare(c, "U1", { name: "host-old", kind: "host", card: { version: "0.0.1" } });
      people.declare(c, "U1", {
        name: "host-mute",
        kind: "host",
        card: { description: "From before a host said it." },
      });
      people.declare(c, "U1", { name: "host-odd", kind: "host", card: { version: "<!channel> 9.9.9" } });
      slack.onEvent(c, opened("E1", "U1"));
      await slack.project(c, send);
      const shown = text(published(calls, "U1")[0]!.body.view);
      expect(shown).toContain(`• \`host-new\` (host ${RELEASE}) · here · taking work`);
      expect(shown).toContain(`• \`host-dev\` (host ${RELEASE}+checkout) · here`);
      expect(shown).toContain("• `host-old` (host 0.0.1, older than the hub) · here");
      expect(shown).toContain("• `host-mute` (host) · here");
      expect(shown).toContain("• `host-odd` (host) · here");
      // Another kind of agent's `version` is its own, not a release of Hypha, and is not shown as one.
      people.declare(c, "U1", { name: "ann-s", kind: "session", available: true, card: { version: "0.0.1" } });
      expect(slack.onCommand(c, "U1", "").text).toContain("`ann-s` (session, <@U1>)");
      // And in what `/hypha` alone answers with.
      const here = slack.onCommand(c, "U1", "").text;
      expect(here).toContain(`\`host-new\` (host ${RELEASE}, <@U1>)`);
      expect(here).toContain("`host-old` (host 0.0.1, older than the hub, <@U1>)");
      expect(here).toContain("`host-mute` (host, <@U1>)");
    }));

  it("shows one update notice for the newest host its reader owns, or in the workspace for an operator", () =>
    world(async ({ c }) => {
      const major = Number.parseInt(RELEASE, 10) + 1;
      const ownNewest = `${major}.9.9-rc.1`,
        workspaceNewest = `${major}.10.0+checkout`;
      people.declare(c, "U1", { name: "host-a", kind: "host", card: { version: `${major}.2.0` } });
      people.declare(c, "U1", { name: "host-b", kind: "host", card: { version: ownNewest } });
      people.declare(c, "U2", { name: "host-c", kind: "host", card: { version: workspaceNewest } });
      people.declare(c, "U4", { name: "host-d", kind: "host", card: { version: `${RELEASE}+checkout` } });
      people.declare(c, "U4", { name: "session-a", kind: "session", card: { version: `${major + 1}.0.0` } });
      const now = later(c, people.PRESENT_MS + 1);
      const notice = (person: string) =>
        text(slack.homeView(now, person, ["U3"]))
          .split("\n")
          .filter((line: string) => line.includes("hypha-host hub update"));
      const line = (version: string) =>
        `This hub runs Hypha \`${RELEASE}\`, and a host runs \`${version}\`. Check the hub’s /updates page. For a manual update, run \`hypha-host update\`, then \`hypha-host hub update\`.`;
      expect(notice("U1")).toEqual([line(ownNewest)]);
      expect(text(slack.homeView(now, "U1")).split("\n")[0]).toBe(line(ownNewest));
      expect(notice("U3")).toEqual([line(workspaceNewest)]);
      expect(notice("U4")).toEqual([]);
      expect(slack.onCommand(c, "U1", "").text).toContain(`\`host-b\` (host ${ownNewest}, newer than the hub, <@U1>)`);
    }));

  it("lists the agents that are here before the ones that are away, however many of those there are", () =>
    world(async ({ c }) => {
      for (let n = 1; n <= 20; n++)
        people.declare(later(c, n * 1000), "U1", { name: `ann-w-${String(n).padStart(2, "0")}`, kind: "session" });
      people.declare(later(c, 30_000), "U1", { name: "amy", kind: "host" });
      const now = later(c, people.PRESENT_MS + 60_000);
      people.declare(now, "U1", { name: "zed", kind: "host", available: true, card: { version: RELEASE } });
      const lines = text(slack.homeView(now, "U1"))
        .split("\n")
        .filter((l: string) => /^(\*ann-w-|• `)/.test(l));
      // Of the sessions away, those heard from last are shown, by name: a list in order of time would keep moving.
      expect(lines.slice(0, 15)).toEqual(
        Array.from({ length: 15 }, (_, i) => `*ann-w-${6 + i}*`.replace(/-(\d)\*/, "-0$1*")),
      );
      expect(lines[15]).toBe(`• \`zed\` (host ${RELEASE}) · here · taking work`);
      expect(lines[16]).toContain("• `amy` (host) · away");
      expect(text(slack.homeView(now, "U1"))).toContain("and 5 more");
    }));

  it("is published again when something of theirs changes state, once for many changes, and not for talk or for other people's work", () =>
    world(async ({ c, calls, send }) => {
      people.declare(c, "U2", { name: "host-b", kind: "host" });
      slack.onEvent(c, mention("E1", "fix the build"));
      slack.onEvent(c, opened("E2", "U1"));
      slack.onEvent(c, opened("E3", "U2"));
      await slack.project(c, send);
      expect([published(calls, "U1").length, published(calls, "U2").length]).toEqual([1, 1]);

      const { epoch } = tasks.claim(c, "T-1", "host-b") as any;
      tasks.ask(c, "T-1", "host-b", epoch, "Delete the old branch?", true);
      await slack.project(c, send);
      // Two changes, one picture each: for the person it is for, and for the person whose agent holds it.
      expect([published(calls, "U1").length, published(calls, "U2").length]).toEqual([2, 2]);
      const mine = published(calls, "U1").at(-1)!.body.view,
        theirs = published(calls, "U2").at(-1)!.body.view;
      expect(text(mine)).toContain("*T-1* · waiting for approval\n>Delete the old branch?");
      expect(
        mine.blocks.filter((b: any) => b.type === "actions")[1].elements.map((b: any) => [b.action_id, b.value]),
      ).toEqual([
        ["approve", `T-1 ${asking(c, "T-1")}`],
        ["decline", `T-1 ${asking(c, "T-1")}`],
      ]);
      expect(text(theirs)).toContain("_Nothing is waiting on you._"); // the question is not for the one asking
      expect(text(theirs)).toContain("*T-1* · waiting for approval · held by `host-b`");

      // The button on the Home answers like the one in the thread.
      slack.onAction(c, { user: { id: "U1" }, actions: [{ action_id: "approve", value: `T-1 ${asking(c, "T-1")}` }] });
      tasks.post(c, "T-1", "host-b", epoch, "progress", "Deleting.");
      await slack.project(c, send);
      expect(published(calls, "U1")).toHaveLength(3);
      tasks.post(c, "T-1", "host-b", epoch, "progress", "Still deleting.");
      tasks.create(c, { ask: "Nothing to do with either", createdBy: "person:U9" });
      await slack.project(c, send);
      expect([published(calls, "U1").length, published(calls, "U2").length]).toEqual([3, 3]);

      tasks.complete(c, "T-1", "host-b", epoch, "completed", "Done.");
      await slack.project(c, send);
      expect(text(published(calls, "U2").at(-1)!.body.view)).toContain("_Nothing open._"); // the holder's too, though the lease is gone
    }));

  it("says where to answer a question and follows a sign-in taken back", () =>
    world(async ({ c, calls, send }) => {
      await people.issue(c, "U1", "mac");
      slack.onEvent(c, mention("E1", "fix the build"));
      slack.onEvent(c, opened("E2", "U1"));
      const { epoch } = tasks.claim(c, "T-1", "host-a") as any;
      tasks.ask(c, "T-1", "host-a", epoch, "Rebase or merge?");
      await slack.project(c, send);
      expect(text(published(calls, "U1").at(-1)!.body.view)).toMatch(/\|Open its thread> · in <#C1>/);

      slack.onCommand(c, "U1", "unlink mac");
      await slack.project(c, send);
      expect(text(published(calls, "U1").at(-1)!.body.view)).toContain("_None. Start a sign-in on a machine");
    }));

  it("says who took a person's sign-ins back when an operator did, and only an operator can", () =>
    world(async ({ c, calls, send }) => {
      const laptop = await people.issue(c, "U2", "laptop");
      await people.issue(c, "U2", "vm");
      await people.issue(c, "U2", "old pc");
      await people.issue(c, "U1", "mac");
      c.sql.exec("INSERT INTO web_sessions (hash, person, expires) VALUES ('h', 'U2', ?)", c.now() + 60_000);
      slack.onEvent(c, opened("E1", "U2"));
      await slack.project(c, send);
      const kept = () => people.signIns(c, "U2").map((s) => s.label);

      // With no operator named, nobody can; with one named, only they can, and the refusal says who.
      expect(slack.onCommand(c, "U1", "unlink <@U2|bo>").text).toContain("this Hypha names no operator");
      expect(slack.onCommand(c, "U3", "unlink <@U2|bo>", "", ["U1"]).text).toBe(
        "Only an operator of this Hypha takes back someone else's sign-ins: <@U1>. `/hypha unlink` with no name takes back your own.",
      );
      // A bare word is a sign-in's label, also one that reads like a member ID or a name.
      expect(slack.onCommand(c, "U1", "unlink U2", "", ["U1"]).text).toContain("Nothing to take back.");
      expect(kept()).toEqual(["laptop", "vm", "old pc"]);
      expect(text(published(calls, "U2").at(-1)!.body.view)).not.toContain("operator");

      // One label of theirs: a lost machine. A label they do not have answers with the ones they do.
      expect(slack.onCommand(c, "U1", "unlink <@U2|bo> desktop", "", ["U1"]).text).toBe(
        "<@U2> has no sign-in labelled `desktop`. Theirs: `laptop`, `vm`, `old pc`.",
      );
      expect(slack.onCommand(c, "U3", "unlink <@U2|bo> old pc", "", ["U1"]).text).toContain("Only an operator");
      expect(slack.onCommand(c, "U1", "unlink <@U2|bo> old pc", "", ["U1"]).text).toContain(
        "Took back 1 sign-in of <@U2>'s.",
      );
      expect(kept()).toEqual(["laptop", "vm"]);
      expect(c.sql.exec("SELECT COUNT(*) AS n FROM web_sessions WHERE person = 'U2'").one().n).toBe(1); // their browsers stay

      expect(slack.onCommand(c, "U1", "unlink <@U2|bo>", "", ["U1"]).text).toBe(
        "Took back 2 sign-ins of <@U2>'s. Their Home tab says that you did. They can sign in again for as long as they are in this workspace.",
      );
      expect(kept()).toEqual([]);
      expect(await people.whoIs(c, laptop)).toBeNull();
      expect(c.sql.exec("SELECT COUNT(*) AS n FROM web_sessions WHERE person = 'U2'").one().n).toBe(0);
      expect(people.signIns(c, "U1").map((s) => s.label)).toEqual(["mac"]); // the operator's own are untouched
      expect(c.sql.exec("SELECT actor, data FROM events WHERE type = 'signins_ended' ORDER BY id").toArray()).toEqual([
        { actor: "person:U1", data: JSON.stringify({ person: "U2", count: 1, label: "old pc" }) },
        { actor: "person:U1", data: JSON.stringify({ person: "U2", count: 2 }) },
      ]);
      await slack.project(c, send);
      expect(text(published(calls, "U2").at(-1)!.body.view)).toContain(
        ":warning: <@U1>, an operator of this Hypha, took back 2 sign-ins of yours",
      );
      expect(slack.onCommand(c, "U1", "unlink <@U2>", "", ["U1"]).text).toBe("<@U2> has no sign-ins to take back.");

      // The person signs in again, as anyone in the workspace can; a month on, their Home no longer says it.
      await people.issue(c, "U2", "laptop");
      expect(kept()).toEqual(["laptop"]);
      expect(text(slack.homeView(later(c, 31 * 24 * 60 * 60 * 1000), "U2"))).not.toContain("operator");

      // Their own name means their own sign-ins, as no name does. Only an operator is told of the command.
      await people.issue(c, "U1", "vm");
      expect(slack.onCommand(c, "U1", "unlink <@U1> vm", "", ["U1"]).text).toBe("Took back 1 sign-in. 1 left.");
      expect(slack.onCommand(c, "U1", "unlink <@U1>", "", ["U1"]).text).toBe("Took back 1 sign-in. 0 left.");
      expect(slack.onCommand(c, "U1", "", "", ["U1"]).text).toContain("`/hypha unlink @person`");
      expect(slack.onCommand(c, "U1", "nonsense", "", ["U1"]).text).toContain("`/hypha unlink @person`");
      expect(slack.onCommand(c, "U2", "", "", ["U1"]).text).not.toContain("operator");
    }));

  it("waits for just the refused Home and retries its latest view", () =>
    world(async ({ c }) => {
      slack.onEvent(c, opened("E3", "U1"));
      slack.onEvent(c, opened("E4", "U2", "home"));
      const published: string[] = [];
      let down = true;
      const send: slack.Send = async (_method, body) => {
        published.push(String(body.user_id));
        if (down && body.user_id === "U1") return { ok: false, error: "ratelimited", retryAfterMs: 60_000 };
        return { ok: true };
      };
      await slack.project(c, send);
      down = false;
      slack.onEvent(c, opened("E5", "U1"));
      await slack.project(later(c, 59_999), send);
      expect(published).toEqual(["U1", "U2"]);
      await slack.project(later(c, 60_000), send);
      await slack.project(later(c, 60_000), send);
      expect(published).toEqual(["U1", "U2", "U1"]);
    }));

  it("draws a Home again after a new change when its failure window ended", () =>
    world(async ({ c, calls, send }) => {
      slack.onEvent(c, opened("E3", "U1"));
      const refused: slack.Send = async () => ({ ok: false, error: "internal_error" });
      await slack.project(c, refused);
      const nextDay = later(c, 86_400_000);
      await slack.project(nextDay, refused);
      expect(slack.nextDue(nextDay)).toBeNull();
      await slack.project(nextDay, send);
      expect(published(calls, "U1")).toHaveLength(0);
      slack.onEvent(nextDay, opened("E4", "U1"));
      await slack.project(nextDay, send);
      expect(published(calls, "U1")).toHaveLength(1);
    }));
});

describe("in: what people say", () => {
  it("handles each delivery once, and ignores bots and Hypha's own posts", () =>
    world(async ({ c }) => {
      slack.onEvent(c, mention("E1", "fix the build"));
      slack.onEvent(c, mention("E1", "fix the build"));
      slack.onEvent(c, mention("E2", "from a bot", { bot_id: "B1" }));
      slack.onEvent(c, mention("E3", "from us", { app_id: "A1" }));
      slack.onEvent(c, mention("E4", "edited", { subtype: "message_changed" }));
      expect(tasks.get(c, "T-1")).toMatchObject({ ask: "fix the build", createdBy: "person:U1" });
      expect(tasks.get(c, "T-2")).toBeUndefined();
    }));

  it("takes a reply in the thread as the answer, a button as approval, and 'stop' as stop", () =>
    world(async ({ c, send }) => {
      slack.onEvent(c, mention("E1", "fix the build"));
      await slack.project(c, send);
      const reply = (id: string, text: string) =>
        slack.onEvent(c, {
          event_id: id,
          api_app_id: "A1",
          event: { type: "message", user: "U2", channel: "C1", thread_ts: "101.0", text },
        });
      const { epoch } = tasks.claim(c, "T-1", "host-a") as any;
      reply("E2", "just chatting"); // not waiting for anything: people talking
      expect(tasks.get(c, "T-1")!.state).toBe("working");

      tasks.ask(c, "T-1", "host-a", epoch, "Rebase or merge?");
      reply("E3", "Rebase");
      expect(tasks.get(c, "T-1")!.state).toBe("working");
      expect(tasks.inbox(c, "host-a").at(-1)).toMatchObject({
        kind: "answer",
        body: { text: "Rebase", by: "person:U2" },
      });

      tasks.ask(c, "T-1", "host-a", epoch, "Delete the branch?", true);
      const earlier = asking(c, "T-1");
      expect(
        slack.onAction(c, { user: { id: "U2" }, actions: [{ action_id: "decline", value: `T-1 ${earlier}` }] }),
      ).toBe(true);
      expect(tasks.inbox(c, "host-a").at(-1)).toMatchObject({ kind: "answer", body: { text: "Declined." } });
      // The buttons stay in the thread. Pressed again under a later question, they answer nothing.
      tasks.ask(c, "T-1", "host-a", epoch, "Force-push instead?", true);
      expect(
        slack.onAction(c, { user: { id: "U2" }, actions: [{ action_id: "approve", value: `T-1 ${earlier}` }] }),
      ).toBe(false);
      expect(tasks.get(c, "T-1")!.state).toBe("auth-required");
      expect(
        slack.onAction(c, {
          user: { id: "U2" },
          actions: [{ action_id: "decline", value: `T-1 ${asking(c, "T-1")}` }],
        }),
      ).toBe(true);

      reply("E4", "Stop.");
      expect(tasks.get(c, "T-1")!.stopBy).toBeNull(); // U2 is not yet known to be in the channel
      c.sql.exec("INSERT INTO slack_channels (channel, read_at, whole) VALUES ('C1', ?, 1)", c.now());
      c.sql.exec("INSERT INTO slack_members (channel, person) VALUES ('C1', 'U2')");
      reply("E5", "stop, wrong repo"); // talk between people, not a stop
      expect(tasks.get(c, "T-1")!.stopBy).toBeNull();
      reply("E6", "Stop.");
      expect(tasks.get(c, "T-1")!.stopBy).not.toBeNull();
    }));

  it("stops a task that is waiting for an answer on the one word, and takes anything longer as the answer", () =>
    world(async ({ c, send }) => {
      slack.onEvent(c, mention("E1", "fix the build"));
      await slack.project(c, send);
      c.sql.exec("INSERT INTO slack_channels (channel, read_at, whole) VALUES ('C1', ?, 1)", c.now());
      c.sql.exec("INSERT INTO slack_members (channel, person) VALUES ('C1', 'U2')");
      const reply = (id: string, text: string) =>
        slack.onEvent(c, {
          event_id: id,
          api_app_id: "A1",
          event: { type: "message", user: "U2", channel: "C1", thread_ts: "101.0", text },
        });
      const { epoch } = tasks.claim(c, "T-1", "host-a") as any;

      tasks.ask(c, "T-1", "host-a", epoch, "Keep the old script?");
      reply("E2", "stop using it, delete it");
      expect(tasks.inbox(c, "host-a").at(-1)).toMatchObject({
        kind: "answer",
        body: { text: "stop using it, delete it" },
      });
      expect(tasks.get(c, "T-1")!.stopBy).toBeNull();

      tasks.ask(c, "T-1", "host-a", epoch, "Rebase or merge?");
      reply("E3", "Stop.");
      expect(tasks.get(c, "T-1")!.stopBy).not.toBeNull();
      expect(tasks.inbox(c, "host-a").filter((i) => i.kind === "answer")).toHaveLength(1);
    }));

  it("answers commands", () =>
    world(async ({ c }) => {
      people.declare(c, "U1", { name: "host-a", kind: "host", available: true });
      expect(slack.onCommand(c, "U1", "").text).toContain("`host-a` (host, <@U1>)");
      expect(slack.onCommand(c, "U1", "link abcd-efgh")).toEqual({ text: "", link: "abcd-efgh" });
      await people.issue(c, "U1", "mac");
      expect(slack.onCommand(c, "U1", "unlink mac").text).toBe("Took back 1 sign-in. 0 left.");
      await people.issue(c, "U1", "claude@mac.example.test"); // Slack wraps what looks like an address; the label is what was typed
      expect(slack.onCommand(c, "U1", "unlink <mailto:claude@mac.example.test|claude@mac.example.test>").text).toBe(
        "Took back 1 sign-in. 0 left.",
      );
      tasks.create(c, { ask: "x", createdBy: "person:U1" });
      expect(slack.onCommand(c, "U1", "cancel t-1").text).toBe("T-1 is stopped.");
      expect(slack.onCommand(c, "U1", "cancel T-9").text).toBe("That task is not yours to stop.");
    }));

  it("asks people who type a name after unlink to pick it in Slack and leaves every sign-in in place", () =>
    world(async ({ c }) => {
      await people.issue(c, "U1", "mac");
      await people.issue(c, "U2", "laptop");
      const guidance =
        "A person is named by picking them from the list Slack shows as you type `@`: a name typed out in full is not read as one. Nothing was taken back.";
      expect(slack.onCommand(c, "U1", "unlink @sam", "", ["U1"]).text).toBe(guidance);
      expect(slack.onCommand(c, "U2", "unlink @sam laptop", "", ["U1"]).text).toBe(guidance);
      expect(people.signIns(c, "U1").map((s) => s.label)).toEqual(["mac"]);
      expect(people.signIns(c, "U2").map((s) => s.label)).toEqual(["laptop"]);
    }));

  it("uses the same refusal for a private task and an unknown task in stop and go commands", () =>
    world(async ({ c }) => {
      tasks.create(c, { ask: "Private", createdBy: "person:U1" });
      for (const command of ["cancel", "go"]) {
        expect(slack.onCommand(c, "U2", `${command} T-1`)).toEqual(slack.onCommand(c, "U2", `${command} T-9`));
      }
      expect(tasks.get(c, "T-1")?.state).toBe("submitted");
      expect(tasks.events(c, "T-1").map((e) => e.type)).toEqual(["created"]);
      expect(slack.onCommand(c, "U1", "go T-1").text).toBe("T-1 may continue.");
    }));

  it("takes an agent off the list for its owner, with what it was offered, and not while it has work", () =>
    world(async ({ c }) => {
      for (const name of ["old-mac", "old-mac-lead"])
        people.declare(c, "U1", { name, kind: name.endsWith("lead") ? "lead" : "host", available: true });
      people.declare(c, "U2", { name: "theirs", kind: "host" });
      c.sql.exec("INSERT INTO channel_hosts (channel, host, added_by, at) VALUES ('C1', 'old-mac', 'U1', 1)");
      tasks.create(c, { ask: "x", createdBy: "person:U1", assignee: "old-mac" });
      expect(slack.onCommand(c, "U1", "forget").text).toContain("Yours: `old-mac`, `old-mac-lead`.");
      expect(slack.onCommand(c, "U1", "forget theirs nobody").text).toBe(
        "`theirs` is <@U2>'s to take off the list.\nThere is no agent named `nobody`.",
      );
      expect(slack.onCommand(c, "U1", "forget old-mac").text).toBe(
        "`old-mac` still has T-1. Stop it first: `/hypha cancel T-1`.",
      );
      slack.onCommand(c, "U1", "cancel T-1");
      const later = { ...c, now: () => c.now() + people.PRESENT_MS };
      expect(slack.onCommand(later, "U1", "forget Old-Mac, old-mac-lead").text).toBe(
        "`old-mac` is off the list.\n`old-mac-lead` is off the list.",
      );
      expect(people.agents(c).map((a) => a.name)).toEqual(["theirs"]);
      expect(c.sql.exec("SELECT COUNT(*) AS n FROM channel_hosts").one().n).toBe(0);
      // One that is still running says so again, and is listed again: the person is told.
      people.declare(c, "U1", { name: "old-mac", kind: "host" });
      expect(slack.onCommand(c, "U1", "forget old-mac").text).toContain("It is running now");
    }));

  it("drops an agent made for one session's side work a day after it was last heard from, unless it has work", () =>
    world(async ({ c }) => {
      people.declare(c, "U1", { name: "app-pat", kind: "session" });
      people.declare(c, "U1", { name: "app-pat-w-aaaa", kind: "worker" });
      people.declare(c, "U1", { name: "app-pat-w-bbbb", kind: "worker" });
      tasks.create(c, { ask: "x", createdBy: "person:U1", assignee: "app-pat-w-bbbb" });
      const later = { ...c, now: () => c.now() + people.WORKER_KEPT_MS };
      people.declare(later, "U1", { name: "app-pat-w-cccc", kind: "worker" });
      expect(people.agents(c).map((a) => a.name)).toEqual(["app-pat", "app-pat-w-bbbb", "app-pat-w-cccc"]);
    }));
});

describe("the Worker's Slack routes", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
  it("refuses what Slack did not sign", async () => {
    const body = JSON.stringify({ type: "url_verification", challenge: "abc" });
    expect((await SELF.fetch("https://hub.test/slack/events", { method: "POST", body })).status).toBe(401);
    expect((await signed("/slack/events", body, "application/json", "another-secret")).status).toBe(401);
    expect(await (await signed("/slack/events", body, "application/json")).text()).toBe("abc");
  });

  it("can recover an acknowledged mention while its Slack read is still unanswered", async () => {
    const team = "T0DURABLE",
      hub = await used(env.HUB.getByName(team));
    await runInDurableObject(hub, (obj, state) => {
      (obj as any).env = {
        ...(obj as any).env,
        SLACK_BOT_TOKEN: "xoxb-made-up",
        SLACK_API: "https://slack.example.test/api",
      };
      const c = { sql: state.storage.sql, now: Date.now };
      people.declare(c, "U2", { name: "host-b", kind: "host", available: true });
      slack.onCommand(c, "U2", "offer host-b", "C1");
    });
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reading = false;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/conversations.members")) {
        reading = true;
        await held;
        return Response.json({ ok: true, members: ["U1"] });
      }
      if (url.endsWith("/users.info")) return Response.json({ ok: true, user: { team_id: team } });
      return Response.json({ ok: true, ts: "16.0", channel: "C1" });
    });
    const body = JSON.stringify({ ...mention("EvLost", "fix the build"), type: "event_callback", team_id: team });
    try {
      const start = Date.now();
      expect((await signed("/slack/events", body, "application/json")).status).toBe(200);
      expect(Date.now() - start).toBeLessThan(1_000);
      await expect.poll(() => reading).toBe(true);
      // An interruption at this point loses the running call. Only persisted work and the alarm can recover it.
      const accepted = await runInDurableObject(hub, async (_obj, state) => ({
        delivery: state.storage.sql.exec("SELECT name FROM sqlite_master WHERE name = 'slack_inbox'").toArray().length
          ? state.storage.sql
              .exec("SELECT retry_at FROM slack_inbox WHERE id = 'event:EvLost' AND input IS NOT NULL")
              .toArray()
          : [],
        alarm: await state.storage.getAlarm(),
      }));
      expect(accepted).toEqual({ delivery: [{ retry_at: expect.any(Number) }], alarm: expect.any(Number) });
      expect((await signed("/slack/events", body, "application/json")).status).toBe(200);
      await expect(runInDurableObject(hub, (_obj, state) => state.abort("simulated interruption"))).rejects.toThrow();
      const recovered = env.HUB.getByName(team);
      vi.spyOn(Date, "now").mockReturnValue(Number(accepted.delivery[0]!.retry_at) + 1);
      await runInDurableObject(recovered, (obj) => obj.alarm());
      await expect
        .poll(() =>
          runInDurableObject(
            recovered,
            (_obj, state) => state.storage.sql.exec("SELECT COUNT(*) AS n FROM tasks").one().n,
          ),
        )
        .toBe(1);
      expect((await signed("/slack/events", body, "application/json")).status).toBe(200);
      expect(
        await runInDurableObject(
          recovered,
          (_obj, state) => state.storage.sql.exec("SELECT COUNT(*) AS n FROM tasks").one().n,
        ),
      ).toBe(1);
    } finally {
      release();
    }
  });

  it("opens one handoff task for a retried Slack delivery and two simultaneous presses", async () => {
    const team = "T0AWAY",
      stub = await used(env.HUB.getByName(team));
    const token = await stub.issue("U1", "laptop");
    const session = "alpha-session";
    await stub.enter(token, {
      session,
      wish: "alpha",
      kind: "session",
      card: { project: "acme/app" },
      available: true,
    });
    await stub.call(token, "declare", {
      agent: "desk",
      kind: "host",
      card: { projects: ["acme/app"], checkpoint: true },
      available: true,
    });
    await stub.slackCommand("U1", "away", "D1");
    expect(
      (
        await stub.call(token, "handoff", {
          agent: "alpha",
          can_go: true,
          next: "Build the index.",
          branch: "save/index",
          commit: "a".repeat(40),
          brief: "Build the index.",
          stays: "Nothing.",
        })
      ).ok,
    ).toBe(true);
    const press = (trigger_id: string) =>
      signed(
        "/slack/interactive",
        new URLSearchParams({
          payload: JSON.stringify({
            type: "block_actions",
            team: { id: team },
            user: { id: "U1" },
            trigger_id,
            actions: [{ action_id: "move", value: "H-1.1" }],
            state: { values: { one: { "host-H-1.1": { selected_option: { value: "desk" } } } } },
          }),
        }).toString(),
        "application/x-www-form-urlencoded",
      );
    const replies = await Promise.all([press("first"), press("first"), press("second")]);
    expect(replies.map((r) => r.status)).toEqual([200, 200, 200]);
    await expect
      .poll(() =>
        runInDurableObject(
          stub,
          (_, state) => state.storage.sql.exec("SELECT COUNT(*) AS n FROM slack_inbox WHERE input IS NULL").one().n,
        ),
      )
      .toBe(2);
    expect(
      await runInDurableObject(stub, (_, state) => state.storage.sql.exec("SELECT id,assignee FROM tasks").toArray()),
    ).toEqual([{ id: "T-1", assignee: "desk" }]);
    expect((await stub.call(token, "claim", { agent: "desk", task_id: "T-1", checkpoint: "a".repeat(40) })).ok).toBe(
      true,
    );
    const mail = () => stub.call(token, "inbox", { agent: "alpha" }, undefined, session);
    const warning = await mail();
    expect(warning).toMatchObject({ items: [{ body: { takeover: true } }] });
    expect(await stub.peers(token, "alpha", session, undefined, 1, false)).toMatchObject({
      body: expect.stringContaining("Do not go on with it."),
    });
    // A response can be lost before the hook shows it. Only acknowledgement proves delivery.
    expect(await mail()).toEqual(warning);
    const { items } = warning as unknown as { items: { id: number }[] };
    await stub.call(token, "inbox", { agent: "alpha", ack: [items[0]!.id] }, undefined, session);
    expect(await mail()).toMatchObject({ items: [] });
  });

  it("acts on one button delivery and runs repeated commands inline", async () => {
    const team = "T0REPEAT",
      hub = await used(env.HUB.getByName(team));
    const question = await runInDurableObject(hub, (_obj, state) => {
      const c = { sql: state.storage.sql, now: Date.now };
      slack.onEvent(c, mention("E1", "fix the build"));
      const lease = tasks.claim(c, "T-1", "host-a");
      if (!lease.ok) throw new Error(lease.message);
      tasks.ask(c, "T-1", "host-a", lease.epoch, "May I?", true);
      return asking(c, "T-1");
    });
    const press = new URLSearchParams({
      payload: JSON.stringify({
        type: "block_actions",
        team: { id: team },
        user: { id: "U1" },
        trigger_id: "one-press",
        actions: [{ action_id: "approve", value: `T-1 ${question}` }],
      }),
    }).toString();
    const form = "application/x-www-form-urlencoded";
    expect((await signed("/slack/interactive", press, form)).status).toBe(200);
    expect((await signed("/slack/interactive", press, form)).status).toBe(200);
    await expect
      .poll(() =>
        runInDurableObject(
          hub,
          (_obj, state) => state.storage.sql.exec("SELECT COUNT(*) AS n FROM events WHERE type = 'answered'").one().n,
        ),
      )
      .toBe(1);

    await hub.issue("U1", "vm");
    const command = () =>
      signed(
        "/slack/commands",
        new URLSearchParams({
          team_id: team,
          user_id: "U1",
          command: "/hypha",
          text: "unlink vm",
          trigger_id: "same-invocation",
        }).toString(),
        form,
      );
    expect(await (await command()).json()).toEqual({
      response_type: "ephemeral",
      text: "Took back 1 sign-in. 0 left.",
    });
    expect(await (await command()).json()).toEqual({
      response_type: "ephemeral",
      text: "Nothing to take back. Your sign-ins: none.",
    });
    expect(
      await runInDurableObject(hub, (_obj, state) => state.storage.sql.exec("SELECT id FROM slack_inbox").toArray()),
    ).toEqual([{ id: "action:one-press" }]);
  });

  it("reads the operators from the hub's setting, for its own workspace", async () => {
    const team = "T0OPERATOR",
      hub = env.HUB.getByName(team),
      form = "application/x-www-form-urlencoded";
    const laptop = await hub.issue("U2", "laptop");
    const unlink = async (user: string, operators: string) => {
      await runInDurableObject(hub, (obj) => {
        (obj as any).env = { ...(obj as any).env, OPERATORS: operators };
      });
      const body = new URLSearchParams({ team_id: team, user_id: user, command: "/hypha", text: "unlink <@U2|bo>" });
      return ((await (await signed("/slack/commands", body.toString(), form)).json()) as { text: string }).text;
    };
    expect(await unlink("U1", "")).toContain("names no operator");
    expect(await unlink("U1", "T0ELSEWHERE.U1")).toContain("names no operator"); // another workspace's operator
    expect(await unlink("U3", `U9, ${team}.U1`)).toContain("Only an operator of this Hypha");
    expect(await hub.signedIn(laptop)).toBe(true);
    expect(await unlink("U1", `U9, ${team}.U1`)).toContain("Took back 1 sign-in of <@U2>'s.");
    expect(await hub.signedIn(laptop)).toBe(false);
  });

  it("returns the usual command refusal within Slack's deadline when membership is stalled", async () => {
    const team = "T0SLOWCOMMAND",
      hub = await used(env.HUB.getByName(team));
    await runInDurableObject(hub, (obj, state) => {
      (obj as any).env = {
        ...(obj as any).env,
        SLACK_BOT_TOKEN: "xoxb-made-up",
        SLACK_API: "https://slack.example.test/api",
      };
      slack.onEvent({ sql: state.storage.sql, now: Date.now }, mention("E1", "fix the build"));
    });
    let timedOut = false;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      if (!String(input).endsWith("/conversations.members")) return Response.json({ ok: true, ts: "1.0" });
      return new Promise<Response>((_resolve, reject) =>
        init?.signal?.addEventListener("abort", () => {
          timedOut = true;
          reject(init.signal!.reason);
        }),
      );
    });
    const body = new URLSearchParams({
      team_id: team,
      user_id: "U9",
      text: "cancel T-1",
      trigger_id: "slow-command",
    }).toString();
    const start = Date.now();
    const res = await signed("/slack/commands", body, "application/x-www-form-urlencoded");
    expect(await res.json()).toEqual({ response_type: "ephemeral", text: "That task is not yours to stop." });
    expect(timedOut).toBe(true);
    expect(Date.now() - start).toBeLessThan(2_500);
  });

  it("opens a task from a mention, and signs a machine in from /hypha link", async () => {
    const res = await signed(
      "/slack/events",
      JSON.stringify({
        type: "event_callback",
        team_id: "T0SLACK",
        event_id: "Ev1",
        api_app_id: "A1",
        event: { type: "app_mention", user: "U1", channel: "C1", text: "<@UBOT> fix the build", ts: "1.0" },
      }),
      "application/json",
    );
    expect(res.status).toBe(200);

    const link = (await (
      await SELF.fetch("https://hub.test/link/start", { method: "POST", body: JSON.stringify({ label: "vm" }) })
    ).json()) as any;
    const signIn = () =>
      signed(
        "/slack/commands",
        new URLSearchParams({
          team_id: "T0SLACK",
          user_id: "U1",
          command: "/hypha",
          text: `link ${link.code}`,
          trigger_id: "one-link",
        }).toString(),
        "application/x-www-form-urlencoded",
      );
    const approved = { response_type: "ephemeral", text: "Signed in `vm` as you. `/hypha unlink vm` takes it back." };
    expect(await (await signIn()).json()).toEqual(approved);
    const { token } = (await (
      await SELF.fetch("https://hub.test/link/poll", { method: "POST", body: JSON.stringify({ device: link.device }) })
    ).json()) as any;
    expect(token).toMatch(/^T0SLACK\.hyp_/);
    expect(await (await signIn()).json()).toEqual({
      response_type: "ephemeral",
      text: "That code is not waiting. Codes last ten minutes; start again on the machine.",
    });
    await expect
      .poll(() => env.HUB.getByName("T0SLACK").call(token.split(".")[1], "get_task", { task_id: "T-1" }))
      .toMatchObject({ task: { ask: "fix the build" } });

    // A command is about the channel it was typed in.
    const typed = (channel: string, text: string) =>
      signed(
        "/slack/commands",
        new URLSearchParams({
          team_id: "T0SLACK",
          user_id: "U1",
          channel_id: channel,
          command: "/hypha",
          text,
        }).toString(),
        "application/x-www-form-urlencoded",
      );
    expect(await (await typed("C1", "project add acme/app")).json()).toMatchObject({
      response_type: "ephemeral",
      text: "`acme/app` is attached here. Work opened in this channel is for `acme/app` unless it says otherwise.",
    });
    expect(((await (await typed("C2", "here")).json()) as any).text).toContain("Projects: none attached");
  });
});

describe("a command under another name", () => {
  it("renames the command in what people read, and nothing else", () => {
    expect(slack.renamed("`/hypha go T-1` or `/hypha`", "/hypha-dev")).toBe("`/hypha-dev go T-1` or `/hypha-dev`");
    expect(slack.renamed("https://hypha-hub.example/hypha-x see /hypha-dev", "/hy")).toBe(
      "https://hypha-hub.example/hypha-x see /hypha-dev",
    );
    expect(slack.renamed("`/hypha link`")).toBe("`/hypha link`");
  });
});

describe("the hub's own calls to Slack", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("publishes the hub update notice to an operator named for this workspace", async () => {
    const hub = await used(env.HUB.getByName("T0RELEASE"));
    const newest = `${Number.parseInt(RELEASE, 10) + 1}.0.0`;
    const calls: Call[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ method: new URL(String(input)).pathname, body: JSON.parse(String(init?.body)) });
      return Response.json({ ok: true });
    });
    await runInDurableObject(hub, (obj, state) => {
      (obj as any).env = {
        ...(obj as any).env,
        OPERATORS: "T0RELEASE.U2 T0OTHER.U3",
        SLACK_BOT_TOKEN: "xoxb-made-up",
        SLACK_API: "https://slack.example.test/api/",
      };
      people.declare({ sql: state.storage.sql, now: Date.now }, "U1", {
        name: "host-a",
        kind: "host",
        card: { version: newest },
      });
    });
    await hub.slackEvent(opened("E1", "U2"));
    await hub.slackEvent(opened("E2", "U3"));
    await expect
      .poll(() => calls.map(({ method, body }) => `${method} ${body.user_id}`).sort())
      .toEqual(["/api/views.publish U2", "/api/views.publish U3"]);
    const view = (user: string) => calls.find((x) => x.body.user_id === user)!.body.view;
    expect(view("U2").blocks[0].text.text).toContain(`and a host runs \`${newest}\`.`);
    expect(JSON.stringify(view("U3").blocks)).not.toContain("hypha-host hub update");
  });

  it("bounds the time it can spend reading channel members from Slack", async () => {
    const hub = env.HUB.getByName("T0READ"),
      signals: (AbortSignal | null | undefined)[] = [];
    vi.stubGlobal("fetch", async (_input: RequestInfo | URL, init?: RequestInit) => {
      signals.push(init?.signal);
      return Response.json({ ok: true, members: ["U2"] });
    });
    const viewer = await hub.issue("U2", "test");
    const task = await hub.createTask({ ask: "Check the build", createdBy: "person:U1", channel: "C1" });
    if (!task.ok) throw new Error(task.message);
    await runInDurableObject(hub, (obj) => {
      (obj as any).env = {
        ...(obj as any).env,
        SLACK_BOT_TOKEN: "xoxb-made-up",
        SLACK_API: "https://slack.example.test/api/",
      };
    });
    expect(await hub.call(viewer, "get_task", { task_id: task.task.id })).toMatchObject({ ok: true });
    expect(signals).toEqual([expect.any(AbortSignal)]);
  });

  it("shows what happened while it was busy drawing someone's Home, and calls Slack where it is told Slack is", async () => {
    const hub = env.HUB.getByName("T0BUSY"),
      asked: string[] = [];
    let let_go!: () => void;
    const slow = new Promise<void>((r) => (let_go = r));
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input),
        body = JSON.parse(String(init?.body ?? "{}"));
      asked.push(`${url.replace("https://slack.example.test/api/", "")} ${body.text ?? body.user_id}`);
      if (url.endsWith("/views.publish")) await slow;
      return Response.json({ ok: true, ts: `${asked.length}.0`, channel: body.channel });
    });
    await runInDurableObject(hub, (obj) => {
      (obj as any).env = {
        ...(obj as any).env,
        SLACK_BOT_TOKEN: "xoxb-made-up",
        SLACK_API: "https://slack.example.test/api/",
      };
    });
    await hub.slackEvent({ event_id: "Ev1", event: { type: "app_home_opened", user: "U1", tab: "home" } });
    await expect.poll(() => asked).toEqual(["views.publish U1"]);
    // Slack has not answered yet. What is opened now must not wait for the next thing to happen in the workspace.
    expect((await hub.createTask({ ask: "paint the shed", createdBy: "person:U1" })).ok).toBe(true);
    let_go();
    await expect.poll(() => asked).toContain("chat.postMessage T-1: paint the shed");
  });

  it("tries again by itself after Slack refused something, with nothing else happening", async () => {
    const hub = env.HUB.getByName("T0REFUSED");
    let now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => now);
    let down = true;
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input),
        body = JSON.parse(String(init?.body ?? "{}"));
      asked.push(`${url.split("/").pop()} ${down ? "refused" : "ok"}`);
      if (down) return new Response(null, { status: 429, headers: { "Retry-After": "90" } });
      return Response.json({ ok: true, ts: `${asked.length}.0`, channel: body.channel });
    });
    await runInDurableObject(hub, (obj) => {
      (obj as any).env = {
        ...(obj as any).env,
        SLACK_BOT_TOKEN: "xoxb-made-up",
        SLACK_API: "https://slack.example.test/api/",
      };
    });
    await hub.slackEvent({
      event_id: "Ev1",
      event: { type: "message", channel_type: "im", channel: "D1", user: "U1", ts: "1.0", text: "paint the shed" },
    });
    await expect.poll(() => asked).toContain("chat.postMessage refused");
    await expect.poll(() => runInDurableObject(hub, (_o, state) => state.storage.getAlarm())).toBe(now + 90_000);
    down = false;
    now += 89_999;
    await runInDurableObject(hub, (obj) => obj.alarm());
    expect(asked).toEqual(["chat.postMessage refused"]);
    now++;
    expect(await runDurableObjectAlarm(hub)).toBe(true);
    await expect.poll(() => asked).toContain("chat.postMessage ok");
  });

  it("honours Retry-After on an ambiguous 5xx and checks history before sending again", async () => {
    const hub = env.HUB.getByName("T0UNAVAILABLE");
    let now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const asked: string[] = [];
    let metadata: unknown;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input)),
        method = url.pathname.split("/").pop()!;
      asked.push(method);
      if (method === "chat.postMessage") {
        metadata = JSON.parse(String(init?.body)).metadata;
        return new Response(null, { status: 503, headers: { "Retry-After": "120" } });
      }
      if (method === "conversations.history") return Response.json({ ok: true, messages: [{ ts: "1.0", metadata }] });
      return Response.json({ ok: true });
    });
    await runInDurableObject(hub, (obj) => {
      (obj as any).env = {
        ...(obj as any).env,
        SLACK_BOT_TOKEN: "xoxb-made-up",
        SLACK_API: "https://slack.example.test/api/",
      };
    });
    await hub.slackEvent({ ...mention("Ev1", "paint the shed"), team_id: "T0UNAVAILABLE" });
    await expect.poll(() => runInDurableObject(hub, (_o, state) => state.storage.getAlarm())).toBe(now + 120_000);
    now += 120_000;
    expect(await runDurableObjectAlarm(hub)).toBe(true);
    await expect.poll(() => asked).toEqual(["chat.postMessage", "conversations.history", "chat.update"]);
  });
});
