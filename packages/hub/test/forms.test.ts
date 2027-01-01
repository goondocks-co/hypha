// The forms that start work, prepare to leave and show the team, as Slack sends them back when they are used.
import { env, runInDurableObject, SELF } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as channels from "../src/channels";
import type { Ctx } from "../src/db";
import * as forms from "../src/forms";
import * as people from "../src/people";
import * as pipeline from "../src/pipeline";
import * as slack from "../src/slack";
import * as tasks from "../src/tasks";
import { used } from "./used";

const NOW = 1_800_000_000_000;
let n = 0;
async function world<T>(fn: (c: Ctx, at: { now: number }) => Promise<T> | T): Promise<T> {
  const stub = await used(env.HUB.getByName(`forms-${++n}`));
  return runInDurableObject(stub, (_obj, state) => {
    const at = { now: NOW };
    return fn({ sql: state.storage.sql, now: () => at.now }, at);
  });
}
/** Slack, as far as a form asks it: C1 and C2 hold U1, U2 is only in C1, and Hypha is not in C3. */
const members: Record<string, string[]> = { C1: ["U1", "U2"], C2: ["U1"], C3: ["U1"], C4: ["U2"] };
const read: channels.Read = async (method, p) => {
  if (method === "conversations.members") return { ok: true, members: members[p.channel!] ?? [] };
  if (method === "conversations.info")
    return { ok: true, channel: { name: `name-${p.channel!.toLowerCase()}`, is_member: p.channel !== "C3" } };
  return { ok: true, user: { id: p.user, team_id: "T0", profile: { display_name: p.user === "U2" ? "Ben" : "Ann" } } };
};
const host = (c: Ctx, name: string, projects: string[], owner = "U1", card: object = {}) =>
  people.declare(c, owner, {
    name,
    kind: "host",
    available: true,
    card: { projects, checkpoint: true, tasks: { limit: 2 }, ...card },
  });
const session = (c: Ctx, name: string, project = "acme/app", owner = "U1", more: object = {}) =>
  people.declare(c, owner, {
    name,
    kind: "session",
    available: true,
    card: { project, description: "Claude Code on Laptop" },
    working_on: `Work of ${name}`,
    ...more,
  });
const open = async (c: Ctx, action: string, value = "home", view?: forms.Shown, person = "U1") => {
  await forms.learn(c, read, "T0", person, action, view?.private_metadata || value);
  return forms.opens(c, person, action, value, view) as any;
};
const field = (view: any, name: string) =>
  view.blocks.find((b: any) => (b.element ?? b.elements?.[0])?.action_id === name);
const list = (view: any, name: string) => {
  const e = field(view, name).element ?? field(view, name).elements[0];
  return (e.options ?? e.option_groups.flatMap((g: any) => g.options)).map((o: any) => o.text.text);
};
const initial = (view: any, name: string) =>
  (field(view, name).element ?? field(view, name).elements[0]).initial_option?.value;
let sentForms = 0;
/** The form as Slack sends it back: what it was opened with, and what the person changed. */
const filled = (view: any, changes: Record<string, string> = {}): forms.Shown => ({
  id: `V${++sentForms}`,
  type: "modal",
  callback_id: view.callback_id,
  private_metadata: view.private_metadata,
  state: {
    values: Object.fromEntries(
      view.blocks
        .filter((b: any) => b.type === "input")
        .map((b: any) => {
          const name = b.element.action_id,
            v = changes[`${b.block_id}/${name}`] ?? changes[name] ?? b.element.initial_option?.value;
          return [
            b.block_id,
            {
              [name]:
                b.element.type === "plain_text_input" ? { value: v } : { selected_option: v ? { value: v } : null },
            },
          ];
        }),
    ),
  },
});
const errors = (r: forms.Reply) => (r?.response_action === "errors" ? Object.entries(r.errors)[0]! : []);
const told = (r: forms.Reply) => (r?.response_action === "update" ? (r.view as any).blocks[0].text.text : r);

describe("Start work", () => {
  it("offers what can take the project, and opens the task where the person said, once", () =>
    world(async (c) => {
      host(c, "studio", ["acme/app", "acme/site"]);
      host(c, "tower", ["acme/site"]);
      session(c, "web-lead");
      channels.command(c, "U1", "C2", "project", "add acme/app");
      let view = await open(c, "start");
      expect(list(view, "project")).toEqual(["acme/app", "acme/site"]);
      expect(list(view, "place")).toEqual(["Only to me", "#name-c2"]);
      view = await open(c, "project", "", filled(view, { project: "acme/app", text: "Half" }));
      expect(list(view, "who")).toEqual(["Let Hypha choose", "studio", "web-lead (your open session)"]);

      const form = filled(view, { text: "Fix <!channel> & go", place: "C2", who: "studio" });
      expect(told(forms.sent(c, "U1", form))).toContain("*T-1* is offered to `studio`");
      forms.sent(c, "U1", form); // Slack sends it twice
      expect(tasks.get(c, "T-2")).toBeUndefined();
      expect(tasks.get(c, "T-1")).toMatchObject({
        ask: "Fix <!channel> & go", // the agent gets what was typed
        project: "acme/app",
        assignee: "studio",
        channel: "C2",
        createdBy: "person:U1",
      });
      // The machine may have gone since the form was opened.
      people.declare(c, "U1", { name: "studio", kind: "host", available: false });
      expect(errors(forms.sent(c, "U1", filled(view, { text: "x", who: "studio" })))[1]).toContain(
        "studio cannot take",
      );
      expect(tasks.get(c, "T-2")).toBeUndefined();

      forms.sent(c, "U1", filled(view, { text: "And this", who: "web-lead" }));
      const posted: any[] = [];
      await slack.project(c, async (method, body) => (posted.push({ method, ...body }), { ok: true, ts: "1.0" }));
      const cards = posted.filter((x) => x.method === "chat.postMessage" && /^T-\d/.test(x.text));
      expect(cards.map((x) => [x.text, x.channel])).toEqual([
        ["T-1: Fix &lt;!channel&gt; &amp; go", "C2"],
        ["T-2: And this", "U1"],
      ]);
    }));

  it("asks the owner of a machine offered in the channel, and only there", () =>
    world(async (c) => {
      host(c, "bens", ["acme/app", "ben/private"], "U2");
      channels.command(c, "U2", "C1", "project", "add acme/app");
      channels.command(c, "U2", "C1", "offer", "bens");
      let view = await open(c, "start", "C1");
      expect(list(view, "project")).toEqual(["acme/app"]); // what else it carries is Ben's own to know
      expect(list(view, "who")).toHaveLength(2);
      view = await open(c, "place", "", filled(view, { place: "-me" }));
      expect(list(view, "who")).toEqual(["Let Hypha choose"]);
      expect(errors(forms.sent(c, "U1", filled(view, { text: "Run it" })))[1]).toContain("Nothing was started.");
      expect(tasks.get(c, "T-1")).toBeUndefined();
      view = await open(c, "place", "", filled(view, { place: "C1" }));
      forms.sent(c, "U1", filled(view, { text: "Run it" }));
      expect(tasks.get(c, "T-1")).toMatchObject({ state: "auth-required", gate: "bens" });
      expect(tasks.inbox(c, "bens")).toEqual([]);
    }));
});

describe("I’m stepping away", () => {
  it("lists each of the person's sessions with where it could go, and asks only those that are to go", () =>
    world(async (c) => {
      host(c, "studio", ["acme/app"]);
      session(c, "web-lead");
      session(c, "docs-lead");
      session(c, "theirs", "acme/app", "U2");
      const view = await open(c, "away");
      const inputs = view.blocks.filter((b: any) => b.type === "input");
      expect(inputs.map((b: any) => b.label.text)).toEqual(["docs-lead · acme/app", "web-lead · acme/app"]);
      expect(list(view, "host")).toEqual(["studio", "Leave it where it is"]);
      forms.sent(c, "U1", filled(view, { [`${inputs[0].block_id}/host`]: "-" }));
      expect(tasks.inbox(c, "web-lead")).toHaveLength(1);
      expect(tasks.inbox(c, "docs-lead")).toHaveLength(0);
      expect(c.sql.exec("SELECT address, host FROM handoffs").toArray()).toEqual([
        { address: inputs[1].block_id, host: "studio" },
      ]);
    }));
});

describe("Who’s working on what", () => {
  it("shows the sessions a person may see, in one project when they choose it", () =>
    world(async (c) => {
      session(c, "web");
      session(c, "site-lead", "acme/site");
      session(c, "bens", "acme/app", "U2", {
        working_on: "Carts & <!here>",
        card: { project: "acme/app", harness: "codex", description: "Codex on Bens-Laptop" },
      });
      session(c, "hidden", "acme/secret", "U2");
      channels.command(c, "U1", "C1", "project", "add acme/app");
      let view = await open(c, "team");
      const text = () => view.blocks.filter((b: any) => b.type === "section").map((b: any) => b.text.text);
      const names = () => text().map((x: string) => /`(.*?)`/.exec(x)![1]);
      expect(names()).toEqual(["bens", "web", "site-lead"]);
      // What it is doing comes first. Which host someone else's runs on is not said.
      expect(text()[0]).toMatch(/^\*Carts &amp; &lt;!here&gt;\*\nacme\/app · Codex\n/);
      expect(text()[1]).toContain("acme/app · Claude Code on Laptop");
      const chosen = { state: { values: { team: { "team-project": { selected_option: { value: "acme/site" } } } } } };
      view = await open(c, "team-project", "", chosen);
      expect(names()).toEqual(["site-lead"]);
    }));
});

describe("Hand to Hypha, in a message's own menu", () => {
  const message = { ts: "7.0", text: "<@U2> the <https://x.test/a|build> fails when a &lt; b" };
  const hand = async (c: Ctx, channel: string, m: forms.Message = message) => {
    await forms.learn(c, read, "T0", "U1", "start", channel, undefined, forms.named(m));
    return forms.hand(c, "U1", channel, m) as any;
  };

  it("opens the form with what the message says, and links the card to it only for people who can read it", () =>
    world(async (c) => {
      host(c, "studio", ["acme/app"]);
      channels.command(c, "U1", "C1", "project", "add acme/app");
      const view = await hand(c, "C1");
      expect(field(view, "text").element.initial_value).toBe("@Ben the build (https://x.test/a) fails when a < b");
      expect([initial(view, "place"), initial(view, "project")]).toEqual(["C1", "acme/app"]);
      forms.sent(c, "U1", filled(view, { text: "Fix it" }));
      const own = await hand(c, "D9"); // from a direct message, handed over in the channel
      forms.sent(c, "U1", filled(own, { text: "x", project: "acme/app", place: "C1" }));
      expect(c.sql.exec("SELECT context_id, source FROM slack_threads ORDER BY context_id").toArray()).toEqual([
        { context_id: "T-1", source: "C1 7.0" },
        { context_id: "T-2", source: null },
      ]);
    }));

  it("takes along what an app's message says in its blocks and what is attached to it", () =>
    world(async (c) => {
      host(c, "studio", ["acme/app"]);
      const said = async (m: object) => field(await hand(c, "C1", { ts: "9.0", ...m }), "text").element.initial_value;
      expect(await said({ text: "Build failed", attachments: [{ text: "no such file" }] })).toBe(
        "Build failed\n\nno such file",
      );
      const blocks = [
        { type: "header", text: { type: "plain_text", text: "Deploy" } },
        { type: "section", fields: [{ type: "mrkdwn", text: "a &lt; b" }] },
      ];
      expect(await said({ text: "", blocks })).toBe("Deploy\na < b");
    }));
});

describe("what a person typed", () => {
  it("reaches the agent as it was typed, and Slack as text that calls nobody", () =>
    world(async (c) => {
      const texts: string[] = [];
      const send: slack.Send = async (method, body) => {
        if (method === "chat.postMessage") texts.push(String(body.text));
        return { ok: true, ts: `${texts.length}.0` };
      };
      const say = (event: object) =>
        slack.onEvent(c, { event_id: `E${texts.length}${Math.random()}`, api_app_id: "A1", event } as any);
      say({
        type: "app_mention",
        user: "U1",
        channel: "C1",
        ts: "5.0",
        text: "<@UBOT> run a &amp;&amp; b &lt; c, see <https://x.test/?a=1&amp;b=2|this> &lt;!channel&gt;",
      });
      expect(tasks.get(c, "T-1")!.ask).toBe("run a && b < c, see this (https://x.test/?a=1&b=2) <!channel>");
      const { epoch } = tasks.claim(c, "T-1", "studio") as any;
      await slack.project(c, send);
      expect(texts[0]).toBe("T-1: run a &amp;&amp; b &lt; c, see this (https://x.test/?a=1&amp;b=2) &lt;!channel&gt;");
      tasks.ask(c, "T-1", "studio", epoch, "Which?");
      say({ type: "message", user: "U1", channel: "C1", ts: "6.0", thread_ts: "1.0", text: "x &lt; y" });
      expect(tasks.inbox(c, "studio").at(-1)).toMatchObject({ kind: "answer", body: { text: "x < y" } });
    }));
});

describe("over the wire", () => {
  afterEach(() => vi.unstubAllGlobals());
  const signed = async (path: string, body: URLSearchParams) => {
    const ts = String(Math.floor(Date.now() / 1000)),
      key = await crypto.subtle.importKey(
        "raw",
        new TextEncoder().encode("made-up-signing-secret"),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"],
      );
    const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`v0:${ts}:${body}`)));
    return SELF.fetch(`https://hub.test${path}`, {
      method: "POST",
      body: body.toString(),
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "x-slack-request-timestamp": ts,
        "x-slack-signature": `v0=${[...mac].map((b) => b.toString(16).padStart(2, "0")).join("")}`,
      },
    });
  };

  it("opens the menu for /hypha and the form behind a button and a message's menu, and answers in words when Slack does not take it", async () => {
    const team = "T0MENU",
      hub = await used(env.HUB.getByName(team));
    await runInDurableObject(hub, (obj, state) => {
      const o = obj as any;
      o.env = { ...o.env, SLACK_BOT_TOKEN: "xoxb-made-up", SLACK_API: "https://slack.test/api" };
      host({ sql: state.storage.sql, now: Date.now }, "studio", ["acme/app"]);
    });
    const views: { method: string; params: URLSearchParams }[] = [];
    let takes = true;
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      const method = String(url).split("/").at(-1)!,
        params = new URLSearchParams(String(init?.body));
      if (method.startsWith("views.") && method !== "views.publish") views.push({ method, params });
      return Response.json({ ok: takes, ts: "1.0", members: [], error: "expired_trigger_id", view: { id: "V1" } });
    });
    const typed = { team_id: team, user_id: "U1", channel_id: "C1", text: "", trigger_id: "t1" };
    const command = async () => (await signed("/slack/commands", new URLSearchParams(typed))).text();
    const interact = (payload: object) =>
      signed(
        "/slack/interactive",
        new URLSearchParams({ payload: JSON.stringify({ team: { id: team }, user: { id: "U1" }, ...payload }) }),
      );
    const last = () => JSON.parse(views.at(-1)!.params.get("view")!);
    expect(await command()).toBe("");
    expect([views[0]!.method, views[0]!.params.get("trigger_id")]).toEqual(["views.open", "t1"]);
    const start = last().blocks[0].elements[0];
    expect(start.action_id).toBe("start");

    const view = { type: "modal", id: "V1", private_metadata: "" };
    await interact({ type: "block_actions", trigger_id: "t2", container: { type: "view" }, actions: [start], view });
    await expect.poll(() => views.length).toBe(2);
    expect([views[1]!.method, last().callback_id]).toEqual(["views.update", "start"]);

    const message = { ts: "7.0", text: "Fix the build" };
    await interact({ type: "message_action", callback_id: "hand", channel: { id: "C1" }, trigger_id: "t3", message });
    await expect.poll(() => views.length).toBe(3);
    expect(field(last(), "text").element.initial_value).toBe("Fix the build");

    takes = false;
    expect(JSON.parse(await command()).text).toContain("*Here now*");
  });

  it("sets up a bot step by step, says on Home which step is wrong, and keeps its key where it is called from only", async () => {
    const team = "T0BOTS",
      hub = await used(env.HUB.getByName(team)),
      inside = <T>(fn: (c: Ctx) => T) =>
        runInDurableObject(hub, (_o, state) => fn({ sql: state.storage.sql, now: Date.now }));
    await runInDurableObject(hub, (obj, state) => {
      const o = obj as any;
      o.env = { ...o.env, SLACK_BOT_TOKEN: "xoxb-made-up", SLACK_API: "https://slack.test/api" };
      const c = { sql: state.storage.sql, now: Date.now };
      host(c, "studio", ["acme/app"]);
      pipeline.keep(c, "address", "https://hub.test");
    });
    const calls: (string | null)[] = [];
    let status = 401;
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (!String(url).startsWith("https://bot.test/")) return Response.json({ ok: true, ts: "1.0" });
      calls.push(new Headers(init.headers).get("authorization"));
      return new Response("", { status });
    });
    const send = async (view: any, changes: Record<string, string> = {}): Promise<any> => {
      const payload = { type: "view_submission", team: { id: team }, user: { id: "U1" }, view: filled(view, changes) };
      return (await signed("/slack/interactive", new URLSearchParams({ payload: JSON.stringify(payload) }))).json();
    };
    const row = () =>
      inside((c) => {
        const all = slack.homeView(c, "U1").blocks,
          i = all.findIndex((b) => b.text?.text?.startsWith("*shop-keeper*"));
        return { text: all[i]!.text.text, buttons: all[i + 1]!.elements.map((e: any) => e.text.text) };
      });

    const add = await inside((c) => forms.opens(c, "U1", "bot-add", "new"));
    expect((await send(add, { name: "studio" })).errors.name).toContain("taken");
    const told = (await send(add, { name: "shop-keeper" })).view;
    expect(field(told, "text").element.initial_value).toContain("your name is shop-keeper");
    expect(await row()).toMatchObject({ buttons: ["Continue", "Change", "Remove"] });

    const address = (await send(told)).view,
      at = { url: "https://bot.test/r/1", key: "made-up-key" };
    expect((await send(address, { ...at, url: "http://bot.test/r/1" })).errors.url).toContain("https");
    expect((await send(address, at)).view.title.text).toBe("Trying it now");
    await expect.poll(async () => (await row()).text).toContain("refused the last call (401)");
    expect((await row()).buttons[0]).toBe("Enter them again");

    status = 200;
    await send(address, at);
    await expect.poll(() => calls.length).toBe(2);
    expect(calls[1]).toBe("Bearer made-up-key");
    await inside((c) => {
      // It comes under its name, whatever it says of itself, and answers.
      people.declare(c, "U1", { name: "shop-keeper", kind: "cloud", available: true, card: { project: "acme/other" } });
      const { epoch } = tasks.claim(c, "T-1", "shop-keeper") as any;
      tasks.complete(c, "T-1", "shop-keeper", epoch, "completed", "Hello.");
      const tables = c.sql
        .exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT GLOB '_cf_*'")
        .toArray();
      const holding = tables.filter(({ name }) =>
        JSON.stringify(c.sql.exec(`SELECT * FROM "${name}"`).toArray()).includes("made-up-key"),
      );
      expect(holding).toEqual([{ name: "agents" }]);
    });
    expect(await row()).toMatchObject({
      text: expect.stringMatching(/Grok Bot · any project\nStarts when something arrives · here now/),
      buttons: ["Test", "Change", "Remove"],
    });
    await inside((c) =>
      slack.onAction(c, { user: { id: "U1" }, actions: [{ action_id: "bot-remove", value: "shop-keeper" }] }),
    );
    expect(await inside((c) => people.agent(c, "shop-keeper"))).toBeUndefined();
  });
});
