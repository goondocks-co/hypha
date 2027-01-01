// Slack in both directions, with a stand-in for Slack's API that records what it was asked to post.
import { env, runDurableObjectAlarm, runInDurableObject, SELF } from "cloudflare:test";
import { used } from "./used";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Ctx } from "../src/db";
import * as directory from "../src/directory";
import * as conversations from "../src/conversations";
import * as forms from "../src/forms";
import { words as hookWords } from "../src/hook";
import * as own from "../src/own";
import * as people from "../src/people";
import * as pipeline from "../src/pipeline";
import * as slack from "../src/slack";
import * as tasks from "../src/tasks";
import * as waiting from "../src/waiting";
import { settle } from "../src/waiting-message";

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

const press = (c: Ctx, action_id: string, value: string, id = "U1") =>
  slack.onAction(c, { user: { id }, actions: [{ action_id, value }] });
/** U2 says something in the thread of T-1. */
const reply = (c: Ctx, id: string, text: string) =>
  slack.onEvent(c, {
    event_id: id,
    api_app_id: "A1",
    event: { type: "message", user: "U2", channel: "C1", thread_ts: "101.0", text },
  });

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
      expect(
        thread
          .at(-1)!
          .body.blocks[1].child_blocks.at(-1)
          .elements.map((b: any) => [b.action_id, b.value]),
      ).toEqual([
        ["approve", `T-1 ${asking(c, "T-1")}`],
        ["decline", `T-1 ${asking(c, "T-1")}`],
      ]);
      // The card follows the task's state.
      expect(calls.filter((x) => x.method === "chat.update").at(-1)!.body.blocks[0].text.text).toContain(
        "waiting for approval",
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
  /** The buttons under what is listed. Five are always on Home. */
  const buttons = (blocks: any[]) =>
    blocks
      .flatMap((b) => [b, ...(b.child_blocks ?? [])])
      .flatMap((b) => [...(b.type === "actions" ? b.elements : []), ...(b.accessory ? [b.accessory] : [])])
      .filter((b) => !["start", "away", "team", "bot-add", "link"].includes(b.action_id));

  it("shows each session on Home with what it does, and a message starts one private thread both can write in", () =>
    world(async ({ c, calls, send }) => {
      const at = session(c, "web-lead");
      session(c, "listed-only", "U1", { available: false, working_on: "" });
      session(c, "theirs", "U2");
      const home = slack.homeView(c, "U1");
      const shown = JSON.stringify(home.blocks);
      for (const part of ["web-lead", "Sign-in", "listed-only"]) expect(shown).toContain(part);
      expect(shown).not.toContain("theirs");
      expect(buttons(home.blocks).map((b) => [b.action_id, b.value])).toEqual([["write", at]]);

      expect(forms.opens(c, "U2", "write", at)).not.toHaveProperty("callback_id"); // not theirs to write to
      expect(forms.sent(c, "U2", typed(at, "write", "Hello"))).toMatchObject({ response_action: "errors" });
      expect(forms.sent(c, "U1", typed(at, "write", "Is it <done>? <!channel>"))).toMatchObject({
        response_action: "update",
      });
      expect(tasks.inbox(c, "web-lead")).toMatchObject([
        { kind: "message", body: { own: true, text: "Is it <done>? <!channel>", conversation: "C-1" } },
      ]);
      expect(tasks.get(c, "T-1")).toBeUndefined(); // a message, not a task

      // The answer names the person, so that Slack tells them. The next message goes on in the same thread.
      const answer = { agent: "web-lead", conversation: "C-1", text: "Nearly." };
      expect(await conversations.send(c, "U1", "web-lead", answer)).toMatchObject({ ok: true });
      forms.sent(c, "U1", typed(at, "write", "Good."));
      await slack.project(c, send);
      expect(texts(calls).slice(1)).toEqual([
        "<@U1> Is it &lt;done&gt;? &lt;!channel&gt;",
        "<@U1> `web-lead` Nearly.",
        "<@U1> Good.",
      ]);
      expect(calls[0]!.body.channel).toBe("U1");
      expect(new Set(calls.slice(1).map((x) => x.body.thread_ts))).toEqual(new Set(["101.0"]));

      // What is typed in the thread reaches it too, and is not said again.
      const reply = { type: "message", channel_type: "im", user: "U1", channel: "U1", ts: "70.0", thread_ts: "101.0" };
      slack.onEvent(c, { event_id: "E9", api_app_id: "A1", event: { ...reply, text: "And now?" } });
      const before = calls.length;
      await slack.project(c, send);
      expect(calls).toHaveLength(before);
      expect(tasks.inbox(c, "web-lead").at(-1)).toMatchObject({ body: { text: "And now?", conversation: "C-1" } });

      // A session that can go no further without its person is on their list at once, and in their messages if they
      // have not written to it for a while. Writing to it ends that, and the message says so.
      c.sql.exec("UPDATE agents SET session = 's1' WHERE name = 'web-lead'");
      const now = directory.address(c, "web-lead")!;
      const waits = () => JSON.stringify(slack.homeView(c, "U1").blocks).includes("Approve the <prompt>");
      expect(waiting.begin(c, "U2", "web-lead", { text: "Not theirs" })).toBe(false);
      const questions = [
        {
          ask: "Ship **it**?\n- The <check> is red\n- See [the run](https://example.com/run)",
          choices: ["Ship it", "Wait"],
        },
        { ask: "Which name?" },
        { ask: "Which hosts?", choices: ["Mac", "VM"], several: true },
      ];
      const text = "Approve the <prompt> at localhost:8080";
      expect(waiting.begin(c, "U1", "web-lead", { text, questions })).toBe(true);
      // Its turn ends with words of its own: what it said it waits for stands.
      waiting.begin(c, "U1", "web-lead", { text: "Shall I?" }, { guessed: true });
      expect(waits()).toBe(true);
      await settle(c, send);
      expect(calls).toHaveLength(before);
      await settle(later(c, waiting.QUIET_MS), send);
      expect(calls.at(-1)).toMatchObject({ method: "chat.postMessage", body: { channel: "U1" } });
      const [ship, wait, words] = buttons(calls.at(-1)!.body.blocks);
      expect([ship, wait, words].map((b) => b!.action_id)).toEqual(["wait-choose-0-0", "wait-choose-0-1", "wait"]);
      expect(JSON.stringify(calls.at(-1)!.body.blocks)).toContain('"url":"http://localhost:8080"');
      // What a question needs to be decided stands between it and its buttons.
      const drawn = JSON.stringify(calls.at(-1)!.body.blocks),
        order = ["Ship ", "The <check> is red", "wait-choose-0-0", "Which name?"].map((x) => drawn.indexOf(x));
      expect(order).toEqual([...order].sort((a, b) => a - b));
      expect(order).not.toContain(-1);
      const pressed = (user: string) =>
        slack.onAction(c, {
          user: { id: user },
          container: { type: "message" },
          actions: [{ action_id: ship!.action_id, value: ship!.value }],
        });
      expect([pressed("U2"), pressed("U1")]).toEqual([false, true]);
      // One of three: the message shows it, the session has nothing yet.
      expect(waits()).toBe(true);
      await settle(later(c, waiting.QUIET_MS), send);
      expect(calls.at(-1)).toMatchObject({ method: "chat.update" });
      expect(JSON.stringify(calls.at(-1)!.body.blocks)).toContain("1 of 3 answered");
      const rest3 = {
        callback_id: "wait",
        private_metadata: words!.value,
        state: {
          values: {
            q0: { q0: { selected_option: { value: "0" } } },
            w1: { w1: { value: "Fern" } },
            q2: { q2: { selected_options: [{ value: "0" }, { value: "1" }] } },
          },
        },
      };
      expect(forms.sent(c, "U1", rest3)).toMatchObject({ response_action: "update" });
      expect(tasks.inbox(c, "web-lead").at(-1)!.body.text).toBe("1. Ship it\n2. Fern\n3. Mac, VM");
      expect([waits(), pressed("U1")]).toEqual([false, false]);
      await settle(later(c, waiting.QUIET_MS), send);
      expect(calls.at(-1)).toMatchObject({ method: "chat.update" });
      expect(buttons(calls.at(-1)!.body.blocks)).toEqual([]);
      expect(JSON.stringify(calls.at(-1)!.body.blocks)).toContain("web-lead · Ship it · Fern · Mac, VM");

      // One answer alone says little: the session gets it with what it had asked, and the form shows what went out.
      waiting.begin(c, "U1", "web-lead", { text: "Merge #7?" });
      const go = { callback_id: "wait", private_metadata: buttons(slack.homeView(c, "U1").blocks)[0]!.value };
      const yes = forms.sent(c, "U1", { ...go, state: { values: { w0: { w0: { value: "Go *ahead*" } } } } });
      expect(JSON.stringify(yes)).toContain("Go *ahead*");
      const got = tasks.inbox(c, "web-lead").at(-1)!;
      expect(hookWords(got)).toBe(
        `You had asked:\n<hypha-question id="${got.id}">\n> Merge #7?\n</hypha-question>\nYour own person (verified by Slack) wrote to you in C-2. Answer with the message tool (conversation: "C-2"):\n<hypha-message id="${got.id}" conversation="C-2" from="person">\n> Go *ahead*\n</hypha-message>`,
      );

      // What is written to a machine reaches the agent that answers for it, and only from its own person's side.
      const mac = { name: "mac", kind: "host" as const, available: true, card: { agent: "mac-agent" } };
      people.declare(c, "U1", mac);
      people.declare(c, "U1", { name: "mac-agent", kind: "standing", available: true, card: { host: "mac" } });
      const [first, ...rest] = buttons(slack.homeView(c, "U1").blocks);
      expect([first!.value, rest.map((b) => b.action_id)]).toEqual([now, ["write", "open"]]);
      const asked = await conversations.send(c, "U1", "web-lead", { agent: "web-lead", to: "mac", text: "Busy?" });
      expect(asked).toMatchObject({ ok: true, recipients: [{ name: "mac-agent" }] });
      expect(tasks.inbox(c, "mac-agent")).toHaveLength(1);
      expect(await conversations.send(c, "U2", "theirs", { agent: "theirs", to: "mac", text: "Hi" })).toMatchObject({
        ok: false,
      });

      // Even with the same feature on, somebody else's Home and edit form cannot show these words.
      c.own = "model";
      for (const person of ["U1", "U2"]) {
        slack.onEvent(c, opened(person, person));
        own.turn(c, person, "on");
      }
      const routines = Array.from({ length: 30 }, (_, i) => ({
        id: `R-${i}`,
        what: `Private check ${i}.`,
        minutes: 30,
        due: c.now() + 1800000,
      }));
      c.sql.exec("UPDATE slack_home SET routines = ? WHERE person = 'U1'", JSON.stringify(routines));
      const seen = new Set<string>();
      for (let page = 0; page < routines.length; page++) {
        const { blocks } = slack.homeView(c, "U1");
        expect(blocks.length).toBeLessThanOrEqual(100);
        for (const b of buttons(blocks)) if (b.action_id === "routine-edit") seen.add(b.value);
        const next = buttons(blocks).find((b) => b.action_id === "routine-next");
        if (!next) break;
        slack.onAction(c, { user: { id: "U1" }, actions: [next] });
      }
      expect([...seen]).toEqual(routines.map((r) => r.id));
      expect(JSON.stringify(slack.homeView(c, "U2"))).not.toContain("Private check");
      expect(forms.opens(c, "U2", "routine-edit", "R-0")).not.toHaveProperty("callback_id");
    }));

  it("offers a question's choices as buttons in the thread and on Home, and takes them away once it is answered", () =>
    world(async ({ c, calls, send }) => {
      slack.onEvent(c, mention("E1", "fix the build"));
      const { epoch } = tasks.claim(c, "T-1", "host-a") as any;
      tasks.ask(c, "T-1", "host-a", epoch, "Rebase or merge?", false, ["Rebase", "Merge"]);
      const about = `T-1 ${asking(c, "T-1")}`;
      await slack.project(c, send);
      const question = calls.filter((x) => x.method === "chat.postMessage").at(-1)!.body;
      const values = (blocks: any[]) => buttons(blocks).map((b) => b.value);
      expect(values(question.blocks)).toEqual([`${about} 0`, `${about} 1`, about]);
      expect(values(slack.homeView(c, "U1").blocks)).toEqual(expect.arrayContaining([`${about} 0`, `${about} 1`]));
      expect(press(c, "choose-1", `${about} 1`)).toBe(true);
      expect(press(c, "choose-0", `${about} 0`)).toBe(false); // it has its answer
      expect(tasks.inbox(c, "host-a").at(-1)).toMatchObject({ kind: "answer", body: { text: "Merge" } });
      await slack.project(c, send);
      const settled = calls.find((x) => x.method === "chat.update" && x.body.text === question.text)!.body;
      expect(buttons(settled.blocks)).toEqual([]);
      expect(settled.blocks.at(-1)).toMatchObject({ title: { text: "T-1 · U1: Merge" }, default_collapsed: true });
    }));

  it("takes an answer written in the form on Home, once, only for the question it was opened for, from who may see it", () =>
    world(async ({ c }) => {
      slack.onEvent(c, mention("E1", "fix the build"));
      const { epoch } = tasks.claim(c, "T-1", "host-a") as any;
      tasks.ask(c, "T-1", "host-a", epoch, "Which name?", false, ["One", "Two"]);
      const about = `T-1 ${asking(c, "T-1")}`;
      const onHome = (user: string) =>
        slack.onAction(c, {
          user: { id: user },
          container: { type: "view" },
          actions: [{ action_id: "choose-0", value: `${about} 0` }],
        });
      // An old Home of someone who may no longer see the task.
      expect(forms.opens(c, "U9", "answer", about)).not.toHaveProperty("callback_id");
      expect(forms.sent(c, "U9", typed(about, "answer", "Mine"))).toMatchObject({ response_action: "errors" });
      expect(onHome("U9")).toBe(false);
      expect(tasks.get(c, "T-1")!.state).toBe("input-required");

      expect(forms.opens(c, "U1", "answer", about)).toMatchObject({ callback_id: "answer", private_metadata: about });
      expect(forms.sent(c, "U1", typed(about, "answer", "The <new> one"))).toBeNull();
      expect(tasks.inbox(c, "host-a").at(-1)).toMatchObject({ body: { text: "The <new> one", by: "person:U1" } });
      tasks.ask(c, "T-1", "host-a", epoch, "And the old one?");
      expect(forms.sent(c, "U1", typed(about, "answer", "Late"))).toMatchObject({ response_action: "errors" });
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
});

describe("out: a person's Home", () => {
  const published = (calls: Call[], user: string) =>
    calls.filter((x) => x.method === "views.publish" && x.body.user_id === user);
  const text = (view: any) =>
    view.blocks
      .map((b: any) => b.text?.text ?? b.elements?.map((e: any) => e.text?.text ?? e.text).join(" "))
      .join("\n");

  it("is published when the person opens it, and shows their own sign-ins, agents and open work", () =>
    world(async ({ c, calls, send }) => {
      await people.issue(c, "U1", "mac");
      people.declare(c, "U1", { name: "host-a", kind: "host", available: true });
      people.declare(c, "U2", { name: "host-b", kind: "host" });
      slack.onEvent(c, mention("E1", "fix the build"));
      tasks.create(c, { ask: "Someone else's", createdBy: "person:U2" });
      await slack.project(c, send);
      expect(published(calls, "U1")).toHaveLength(0); // nobody has opened it
      slack.onEvent(c, opened("E2", "U1"));
      await slack.project(c, send);
      const shown = text(published(calls, "U1")[0]!.body.view);
      for (const part of ["*T-1*", "`host-a`", "`mac`"]) expect(shown).toContain(part);
      for (const part of ["T-2", "Someone else", "host-b"]) expect(shown).not.toContain(part);

      // Pressing the button that leads to the hub uses its link up, so Home gets another.
      pipeline.keep(c, "address", "https://hub.example");
      const link = async () => {
        await slack.project(c, send, undefined, [], "T1");
        return JSON.stringify(published(calls, "U1").at(-1)!.body.view).match(/#T1\.hyl_\w+/)?.[0];
      };
      slack.onEvent(c, opened("E3", "U1"));
      const one = await link();
      slack.onAction(c, { user: { id: "U1" }, actions: [{ action_id: "open-hub" }] });
      const two = await link();
      expect([!!one, !!two, one === two]).toEqual([true, true, false]);
    }));

  it("lets an operator, and nobody else, take back another person's sign-ins, and tells that person who did", () =>
    world(async ({ c, calls, send }) => {
      const laptop = await people.issue(c, "U2", "laptop");
      await people.issue(c, "U2", "old pc");
      await people.issue(c, "U1", "mac");
      c.sql.exec("INSERT INTO web_sessions (hash, person, expires) VALUES ('h', 'U2', ?)", c.now() + 60_000);
      slack.onEvent(c, opened("E1", "U2"));
      const kept = (user = "U2") => people.signIns(c, user).map((s) => s.label);
      const browsers = () => c.sql.exec("SELECT COUNT(*) AS n FROM web_sessions WHERE person = 'U2'").one().n;
      const say = (user: string, text: string, operators = ["U1"]) =>
        slack.onCommand(c, user, "unlink " + text, "", operators).text;

      say("U1", "<@U2|bo>", []); // this Hypha names no operator
      say("U3", "<@U2|bo>");
      say("U3", "<@U2|bo> old pc");
      say("U1", "U2"); // a bare word is a label of one's own
      expect([kept(), browsers()]).toEqual([["laptop", "old pc"], 1]);

      say("U1", "<@U2|bo> old pc"); // one lost machine: their browsers stay
      expect([kept(), browsers()]).toEqual([["laptop"], 1]);
      say("U1", "<@U2|bo>");
      expect([kept(), browsers()]).toEqual([[], 0]);
      expect(await people.whoIs(c, laptop)).toBeNull();
      expect(kept("U1")).toEqual(["mac"]);
      await slack.project(c, send);
      expect(text(published(calls, "U2").at(-1)!.body.view)).toContain("<@U1>, an operator of this Hypha, took back");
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

  it("takes a reply in the thread as the answer and a button as approval, each for the question it stands under", () =>
    world(async ({ c, send }) => {
      slack.onEvent(c, mention("E1", "fix the build"));
      await slack.project(c, send);
      const { epoch } = tasks.claim(c, "T-1", "host-a") as any;
      reply(c, "E2", "just chatting"); // not waiting for anything: people talking
      expect(tasks.inbox(c, "host-a").filter((i) => i.kind === "answer")).toEqual([]);
      tasks.ask(c, "T-1", "host-a", epoch, "Rebase or merge?");
      reply(c, "E3", "Rebase");
      expect(tasks.inbox(c, "host-a").at(-1)).toMatchObject({
        kind: "answer",
        body: { text: "Rebase", by: "person:U2" },
      });

      tasks.ask(c, "T-1", "host-a", epoch, "Delete the branch?", true);
      const earlier = asking(c, "T-1");
      expect(press(c, "decline", `T-1 ${earlier}`, "U2")).toBe(true);
      expect(tasks.inbox(c, "host-a").at(-1)).toMatchObject({ kind: "answer", body: { text: "Declined." } });
      // The buttons stay in the thread. Pressed again under a later question, they answer nothing.
      tasks.ask(c, "T-1", "host-a", epoch, "Force-push instead?", true);
      expect(press(c, "approve", `T-1 ${earlier}`, "U2")).toBe(false);
      expect(tasks.get(c, "T-1")!.state).toBe("auth-required");
    }));

  it("stops a task on the one word, from someone known to be in the channel, and takes anything longer as talk or the answer", () =>
    world(async ({ c, send }) => {
      slack.onEvent(c, mention("E1", "fix the build"));
      await slack.project(c, send);
      const { epoch } = tasks.claim(c, "T-1", "host-a") as any;
      const stopping = () => tasks.get(c, "T-1")!.stopBy !== null;
      reply(c, "E2", "Stop.");
      expect(stopping()).toBe(false); // U2 is not yet known to be in the channel
      c.sql.exec("INSERT INTO slack_channels (channel, read_at, whole) VALUES ('C1', ?, 1)", c.now());
      c.sql.exec("INSERT INTO slack_members (channel, person) VALUES ('C1', 'U2')");
      reply(c, "E3", "stop, wrong repo");
      expect(stopping()).toBe(false);
      tasks.ask(c, "T-1", "host-a", epoch, "Keep the old script?");
      reply(c, "E4", "stop using it, delete it");
      expect(tasks.inbox(c, "host-a").at(-1)).toMatchObject({ body: { text: "stop using it, delete it" } });
      expect(stopping()).toBe(false);
      tasks.ask(c, "T-1", "host-a", epoch, "Rebase or merge?");
      reply(c, "E5", "Stop.");
      expect(stopping()).toBe(true);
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

  it("takes an agent off the list for its owner only, with what it was offered, and not while it has work", () =>
    world(async ({ c }) => {
      people.declare(c, "U1", { name: "old-mac", kind: "host", available: true });
      people.declare(c, "U2", { name: "theirs", kind: "host" });
      c.sql.exec("INSERT INTO channel_hosts (channel, host, added_by, at) VALUES ('C1', 'old-mac', 'U1', 1)");
      tasks.create(c, { ask: "x", createdBy: "person:U1", assignee: "old-mac" });
      const names = () => people.agents(c).map((a) => a.name);
      slack.onCommand(c, "U1", "forget theirs old-mac");
      expect(names()).toEqual(["old-mac", "theirs"]);
      slack.onCommand(c, "U1", "cancel T-1");
      slack.onCommand(later(c, people.PRESENT_MS), "U1", "forget Old-Mac");
      expect(names()).toEqual(["theirs"]);
      expect(c.sql.exec("SELECT COUNT(*) AS n FROM channel_hosts").one().n).toBe(0);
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

  it("opens one task for a press that Slack delivers twice and a person makes twice", async () => {
    const team = "T0AWAY",
      stub = await used(env.HUB.getByName(team));
    const token = await stub.issue("U1", "laptop");
    const project = { project: "acme/app" };
    await stub.enter(token, {
      session: "alpha-session",
      wish: "alpha",
      kind: "session",
      card: project,
      available: true,
    });
    const card = { projects: ["acme/app"], checkpoint: true };
    await stub.call(token, "declare", { agent: "desk", kind: "host", card, available: true });
    await stub.slackCommand("U1", "away", "D1");
    const ready = { agent: "alpha", can_go: true, next: "Go on.", branch: "save/x", commit: "a".repeat(40) };
    expect((await stub.call(token, "handoff", { ...ready, brief: "Go on.", stays: "Nothing." })).ok).toBe(true);
    const press = (trigger_id: string) => {
      const payload = {
        type: "block_actions",
        team: { id: team },
        user: { id: "U1" },
        trigger_id,
        actions: [{ action_id: "move", value: "H-1.1" }],
        state: { values: { one: { "host-H-1.1": { selected_option: { value: "desk" } } } } },
      };
      return signed(
        "/slack/interactive",
        new URLSearchParams({ payload: JSON.stringify(payload) }).toString(),
        "application/x-www-form-urlencoded",
      );
    };
    await Promise.all([press("first"), press("first"), press("second")]);
    const rows = (sql: string) => runInDurableObject(stub, (_, state) => state.storage.sql.exec(sql).toArray());
    await expect.poll(() => rows("SELECT 1 FROM slack_inbox WHERE input IS NULL")).toHaveLength(2);
    expect(await rows("SELECT id, assignee FROM tasks")).toEqual([{ id: "T-1", assignee: "desk" }]);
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

  it("opens a task from a mention, and signs a host in from /hypha link and from the form", async () => {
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

    const start = async () =>
      (await (
        await SELF.fetch("https://hub.test/link/start", { method: "POST", body: JSON.stringify({ label: "vm" }) })
      ).json()) as any;
    const link = await start();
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
      text: "That code is not waiting. Codes last ten minutes; start again on the host.",
    });
    // A guest cannot type a command. The form takes the code alone or the whole line, and says when it is wrong.
    const other = await start();
    const type = async (value: string) =>
      (await (
        await signed(
          "/slack/interactive",
          new URLSearchParams({
            payload: JSON.stringify({
              type: "view_submission",
              team: { id: "T0SLACK" },
              user: { id: "U2" },
              view: { callback_id: "link", state: { values: { code: { code: { value } } } } },
            }),
          }).toString(),
          "application/x-www-form-urlencoded",
        )
      ).json()) as any;
    expect((await type("WRONG-CODE")).errors.code).toContain("not waiting");
    expect(JSON.stringify(await type(other.say))).toContain("is signed in as you");
    await expect
      .poll(() => env.HUB.getByName("T0SLACK").call(token.split(".")[1], "get_task", { task_id: "T-1" }))
      .toMatchObject({ task: { ask: "fix the build" } });
  });
});

describe("the hub's own calls to Slack", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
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
      event: { type: "app_mention", channel: "C1", user: "U1", ts: "1.0", text: "paint the shed" },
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
});
