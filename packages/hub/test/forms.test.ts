// The forms that start work, prepare to leave and show the team, as Slack sends them back when they are used.
import { env, runInDurableObject, SELF } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as channels from "../src/channels";
import type { Ctx } from "../src/db";
import * as forms from "../src/forms";
import * as handoffs from "../src/handoffs";
import * as people from "../src/people";
import * as slack from "../src/slack";
import { typed } from "../src/slack-text";
import * as tasks from "../src/tasks";
import { used } from "./used";

const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;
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
  it("offers what can take the project, and opens the task where the person said", () =>
    world(async (c) => {
      host(c, "studio", ["acme/app", "acme/site"]);
      host(c, "tower", ["acme/site"]);
      session(c, "web-lead");
      session(c, "site-lead", "acme/site");
      channels.command(c, "U1", "C2", "project", "add acme/app");
      let view = await open(c, "start");
      expect(view).toMatchObject({ type: "modal", callback_id: "start", submit: { text: "Start" } });
      expect(list(view, "project")).toEqual(["acme/app", "acme/site"]);
      expect([initial(view, "project"), initial(view, "who"), initial(view, "place")]).toEqual([
        undefined,
        "-any",
        "-me",
      ]);
      expect(list(view, "place")).toEqual(["Only to me", "#name-c2"]);
      expect(list(view, "who")).toEqual(["Let Hypha choose"]);

      const before = field(view, "who").block_id;
      view = await open(c, "project", "", filled(view, { project: "acme/app", text: "Half" }));
      expect(list(view, "who")).toEqual(["Let Hypha choose", "studio", "web-lead (your open session)"]);
      expect(initial(view, "project")).toBe("acme/app");
      expect(field(view, "who").block_id).not.toBe(before); // what was chosen for another project is not kept
      expect(field(view, "text").block_id).toBe("text"); // what was typed is

      expect(errors(forms.sent(c, "U1", filled(view, { text: " " })))[0]).toBe("text");
      const form = filled(view, { text: "Fix <!channel> & go", place: "C2", who: "studio" });
      expect(told(forms.sent(c, "U1", form))).toBe(
        "*T-1* is offered to `studio`. Follow it in <#C2>. You are mentioned when it needs you and when it has ended.",
      );
      expect(tasks.get(c, "T-1")).toMatchObject({
        ask: "Fix <!channel> & go", // the agent gets what was typed
        project: "acme/app",
        assignee: "studio",
        channel: "C2",
        createdBy: "person:U1",
      });
      // The list of machines may be older than the project beside it, or than the machine's own word.
      const other = filled(view, { text: "x", project: "acme/site", who: "web-lead" });
      expect(errors(forms.sent(c, "U1", other))).toEqual([
        field(view, "who").block_id,
        "web-lead cannot take work on acme/site there now. Choose again. Nothing was started.",
      ]);
      people.declare(c, "U1", { name: "studio", available: false });
      expect(errors(forms.sent(c, "U1", filled(view, { text: "x", who: "studio" })))[1]).toContain(
        "studio cannot take",
      );
      host(c, "studio", ["acme/app", "acme/site"]);
      expect(told(forms.sent(c, "U1", form))).toBe("This was already sent, and was done once.");
      expect(tasks.get(c, "T-2")).toBeUndefined();

      const posted: any[] = [];
      const send: slack.Send = async (method, body) => (posted.push({ method, ...body }), { ok: true, ts: "1.0" });
      expect(told(forms.sent(c, "U1", filled(view, { text: "And this", who: "web-lead" })))).toContain(
        "is offered to `web-lead`. Follow it in your messages with Hypha.",
      );
      await slack.project(c, send);
      expect(
        posted.filter((x) => x.method === "chat.postMessage" && /^T-\d/.test(x.text)).map((x) => [x.text, x.channel]),
      ).toEqual([
        ["T-1: Fix &lt;!channel&gt; &amp; go", "C2"],
        ["T-2: And this", "U1"],
      ]);
    }));

  it("starts from the channel it was typed in, and leaves out those that Hypha or the person is not in", () =>
    world(async (c) => {
      host(c, "studio", ["acme/app"]);
      channels.command(c, "U1", "C1", "project", "add acme/app");
      channels.command(c, "U1", "C3", "project", "add acme/app");
      channels.command(c, "U2", "C4", "project", "add acme/app");
      const view = await open(c, "start", "C1");
      expect(list(view, "place")).toEqual(["Only to me", "#name-c1"]);
      expect([initial(view, "project"), initial(view, "place")]).toEqual(["acme/app", "C1"]);
      expect(errors(forms.sent(c, "U1", filled(view, { text: "x", place: "C4" })))).toEqual([
        "place",
        "Slack did not confirm that you and Hypha are both in that channel. Nothing was started.",
      ]);
      expect(initial(await open(c, "start", "C3"), "place")).toBe("-me");
      // The channel of a project they have is asked about before those of other people's, however many there are.
      channels.command(c, "U1", "C1", "project", "remove acme/app");
      for (let i = 0; i < 40; i++) channels.command(c, "U2", `C9${i}`, "project", `add other/p${i}`);
      channels.command(c, "U1", "C2", "project", "add acme/app");
      expect(list(await open(c, "start"), "place")).toEqual(["Only to me", "#name-c2"]);
    }));

  it("asks the owner of a machine offered in the channel, and only there", () =>
    world(async (c) => {
      host(c, "bens", ["acme/app", "ben/private"], "U2");
      channels.command(c, "U2", "C1", "project", "add acme/app");
      channels.command(c, "U2", "C1", "offer", "bens");
      let view = await open(c, "start", "C1");
      expect(list(view, "project")).toEqual(["acme/app"]); // what else it carries is Ben's own to know
      expect(list(view, "who")).toEqual(["Let Hypha choose", "bens · Ben’s, who is asked first"]);
      view = await open(c, "place", "", filled(view, { place: "-me" }));
      expect(list(view, "who")).toEqual(["Let Hypha choose"]);
      const [block, why] = errors(forms.sent(c, "U1", filled(view, { text: "Run it" })));
      expect(block).toBe(field(view, "who").block_id);
      expect(why).toMatch(/^No host that may take Ann's work on acme\/app is here right now.* Nothing was started\.$/);
      expect(tasks.get(c, "T-1")).toBeUndefined();
      view = await open(c, "place", "", filled(view, { place: "C1" }));
      expect(told(forms.sent(c, "U1", filled(view, { text: "Run it" })))).toContain(
        "waits for a yes from <@U2>, whose machine `bens` is",
      );
    }));

  it("says what is missing when no project is known, and holds a thousand", () =>
    world(async (c) => {
      expect(await open(c, "start")).not.toHaveProperty("callback_id");
      host(
        c,
        "studio",
        Array.from({ length: 1000 }, (_, i) => `org-${i % 7}/project-${i}`),
      );
      const view = await open(c, "start"),
        groups = field(view, "project").element.option_groups;
      expect(list(view, "project")).toHaveLength(1000);
      expect(groups.length).toBeLessThanOrEqual(100);
      for (const g of groups) expect(g.options.length).toBeLessThanOrEqual(100);
      expect(JSON.stringify(view).length).toBeLessThan(250_000);
      host(
        c,
        "studio",
        Array.from({ length: 150 }, (_, i) => `org-${i}/app`),
      );
      const many = field(await open(c, "start"), "project").element.option_groups;
      expect(many.map((g: any) => g.options.length)).toEqual([100, 50]);
    }));

  it("does not say that someone else's machine has a project of yours too", () =>
    world(async (c) => {
      host(c, "studio", ["mine/secret"]);
      host(c, "bens", ["mine/secret", "acme/app"], "U2");
      channels.command(c, "U1", "C1", "project", "add acme/app");
      channels.command(c, "U2", "C1", "offer", "bens");
      const of = (view: any, project: string) =>
        forms.opens(c, "U1", "project", "", filled(view, { project, place: "C1" }) as any)!;
      const view = await open(c, "start", "C1");
      expect(list(of(view, "mine/secret"), "who")).toEqual(["Let Hypha choose", "studio"]);
      expect(list(of(view, "acme/app"), "who").join()).toContain("bens");
      // Nor by choosing it once the person's own machine is away.
      people.declare(c, "U1", { name: "studio", available: false });
      const sent = forms.sent(
        c,
        "U1",
        filled(of(view, "mine/secret"), { text: "x", project: "mine/secret", place: "C1" }) as any,
      );
      expect(JSON.stringify(sent)).not.toContain("bens");
      expect(sent?.response_action).toBe("errors");
    }));

  it("comes to a channel after many that the person is not in, and asks only for what was chosen when it is sent", () =>
    world(async (c) => {
      host(c, "studio", ["acme/app"]);
      for (let i = 0; i < 60; i++)
        channels.command(c, "U1", `C9${String(i).padStart(2, "0")}`, "project", "add acme/app");
      channels.command(c, "U1", "CLAST", "project", "add acme/app");
      const asked: string[] = [];
      const read = async (method: string, p: Record<string, string>) => {
        asked.push(`${method} ${p.channel ?? p.user}`);
        if (method === "users.info") return { ok: true, user: { team_id: "T0", profile: {} } };
        if (p.channel !== "CLAST") return { ok: false, error: "channel_not_found" };
        return { ok: true, members: ["U1"], channel: { name: "last", is_member: true } };
      };
      await forms.learn(c, read, "T0", "U1", "start");
      expect(asked.length).toBeLessThanOrEqual(40);
      await forms.learn(c, read, "T0", "U1", "project");
      const view = forms.opens(c, "U1", "start", "home")!;
      expect(list(view, "place")).toEqual(["Only to me", "#last"]);
    }));

  it("asks Slack only about what stands in the form when it is sent", () =>
    world(async (c) => {
      host(c, "studio", ["acme/app"]);
      channels.command(c, "U1", "C2", "project", "add acme/app");
      channels.command(c, "U1", "C3", "project", "add acme/other");
      const view = await open(c, "start");
      const asked: string[] = [];
      const read = async (method: string, p: Record<string, string>) => (
        asked.push(`${method} ${p.channel ?? p.user}`),
        { ok: false }
      );
      (c as any).now = (
        (now) => () =>
          now() + 6 * 60_000
      )(c.now);
      await forms.learn(
        c,
        read,
        "T0",
        "U1",
        "start",
        "",
        filled(view, { text: "x", project: "acme/app", place: "C2" }) as any,
      );
      expect(asked.sort()).toEqual(["conversations.info C2", "conversations.members C2"]);
    }));

  it("lists a channel that only has a pool, and one that Hypha has left no longer", () =>
    world(async (c, at) => {
      host(c, "studio", ["acme/app"]);
      c.sql.exec("INSERT INTO channel_pools (channel, pool, added_by, at) VALUES ('C2', 'builders', 'U1', 0)");
      const view = await open(c, "start");
      expect(list(view, "place")).toEqual(["Only to me", "#name-c2"]);
      at.now += 6 * 60_000; // Slack does not answer now, and what it said before is too old
      await forms.learn(c, async () => ({ ok: false }), "T0", "U1", "start");
      expect(errors(forms.sent(c, "U1", filled(view, { text: "x", project: "acme/app", place: "C2" })))[0]).toBe(
        "place",
      );
    }));
});

describe("I’m stepping away", () => {
  it("lists each session with where it could go, and asks only those that are to go", () =>
    world(async (c, at) => {
      host(c, "laptop", ["acme/app", "acme/site"]);
      host(c, "studio", ["acme/app"]);
      session(c, "web-lead");
      session(c, "docs-lead");
      session(c, "site-lead", "acme/site");
      session(c, "other", "acme/none");
      session(c, "theirs", "acme/app", "U2");
      const view = await open(c, "away");
      const inputs = view.blocks.filter((b: any) => b.type === "input");
      const shown = Object.fromEntries(
        inputs.map((b: any) => [
          b.label.text,
          [b.element.initial_option.value, ...b.element.options.map((o: any) => o.text.text)],
        ]),
      );
      expect(shown).toEqual({
        "docs-lead · acme/app": ["studio", "studio", "laptop (the same machine)", "Leave it where it is"],
        "web-lead · acme/app": ["studio", "studio", "laptop (the same machine)", "Leave it where it is"],
        "site-lead · acme/site": ["-", "laptop (the same machine)", "Leave it where it is"],
      });
      expect(inputs.map((b: any) => b.label.text.split(" ")[0])).toEqual(["docs-lead", "site-lead", "web-lead"]);
      expect(view.blocks.at(-1).elements[0].text).toBe("No machine of yours that is here can take over *other*.");

      const web = inputs.find((b: any) => b.label.text.startsWith("web"))!.block_id,
        docs = inputs.find((b: any) => b.label.text.startsWith("docs"))!.block_id;
      expect(errors(forms.sent(c, "U1", filled(view, { host: "-" })))[1]).toContain("Choose a machine");
      expect(told(forms.sent(c, "U1", filled(view, { [`${docs}/host`]: "-" })))).toBe(
        "Asked 1 session. See your handoffs in your direct messages. Nothing moves without your say.",
      );
      expect(tasks.inbox(c, "web-lead")).toHaveLength(1);
      expect(tasks.inbox(c, "docs-lead")).toHaveLength(0);
      expect(c.sql.exec("SELECT address, host FROM handoffs").toArray()).toEqual([{ address: web, host: "studio" }]);

      const ready = {
        agent: "web-lead",
        next: "Go on.",
        brief: "All.",
        branch: "b",
        commit: "a".repeat(40),
        stays: "-",
      };
      expect(handoffs.prepare(c, "U1", "web-lead", { ...ready, can_go: true } as any)).toMatchObject({ ok: true });
      const chooser = () =>
        handoffs
          .blocks(c, "H-1", String, () => "")
          .flatMap((b: any) => (b.type === "actions" ? b.elements : []))
          .find((e: any) => e.type === "static_select");
      expect(chooser()).toMatchObject({ initial_option: { value: "studio" } });
      people.declare(c, "U1", { name: "studio", available: false });
      expect(chooser()).not.toHaveProperty("initial_option"); // no longer there to be chosen
      at.now += 1;
    }));

  it("shows a machine once in the menu, without the agent it runs for its tasks", () =>
    world((c) => {
      for (const owner of ["U1", "U2"])
        for (const [name, kind] of [
          [`desk-${owner.toLowerCase()}`, "host"],
          [`desk-${owner.toLowerCase()}-lead`, "lead"],
        ] as const)
          people.declare(c, owner, { name, kind, available: kind === "host", card: { projects: [] } });
      const { menu } = slack.onCommand(c, "U1", "");
      expect(menu).toContain("`desk-u1` (host");
      expect(menu).not.toContain("-lead");
    }));

  it("says why there is nothing to prepare", () =>
    world(async (c) => {
      expect(JSON.stringify(await open(c, "away"))).toContain("None of your sessions is open");
      session(c, "web-lead");
      const view = await open(c, "away");
      expect(view).not.toHaveProperty("callback_id");
      expect(JSON.stringify(view)).toContain("None of your machines that is here can take over");
    }));

  it("lets a request that brought nothing to move end after a day, and keeps one that is ready", () =>
    world(async (c, at) => {
      host(c, "studio", ["acme/app"]);
      for (const name of ["silent", "stays", "ready"]) session(c, name);
      handoffs.ask(c, "U1", "");
      const all = { next: "Go on.", brief: "All.", branch: "b", commit: "a".repeat(40), stays: "-" };
      handoffs.prepare(c, "U1", "stays", { agent: "stays", can_go: false, why: "Half done." } as any);
      handoffs.prepare(c, "U1", "ready", { agent: "ready", can_go: true, ...all } as any);
      const left = () =>
        c.sql
          .exec("SELECT name FROM handoffs WHERE closed IS NULL")
          .toArray()
          .map((r) => r.name);
      at.now += 23 * HOUR;
      handoffs.expire(c, "U1");
      expect(left()).toHaveLength(3);
      at.now += 2 * HOUR;
      handoffs.expire(c, "U1");
      expect(left()).toEqual(["ready"]);
    }));
});

describe("Who’s working on what", () => {
  it("shows the sessions a person may see, in one project when they choose it", () =>
    world(async (c) => {
      session(c, "web-10");
      session(c, "web-2");
      session(c, "site-lead", "acme/site");
      session(c, "bens", "acme/app", "U2", { working_on: "Carts & <!here>" });
      session(c, "hidden", "acme/secret", "U2");
      channels.command(c, "U1", "C1", "project", "add acme/app");
      let view = await open(c, "team");
      const text = () => view.blocks.filter((b: any) => b.type === "section").map((b: any) => b.text.text);
      expect(list(view, "team-project")).toEqual(["All projects", "acme/app", "acme/site"]);
      expect(text()).toEqual([
        "*bens* · <@U2> · acme/app\nCarts &amp; &lt;!here&gt;",
        "*web-2* · yours · acme/app\nWork of web-2",
        "*web-10* · yours · acme/app\nWork of web-10",
        "*site-lead* · yours · acme/site\nWork of site-lead",
      ]);
      const chosen = { state: { values: { team: { "team-project": { selected_option: { value: "acme/site" } } } } } };
      view = await open(c, "team-project", "", chosen);
      expect(text()).toEqual(["*site-lead* · yours · acme/site\nWork of site-lead"]);
      expect(initial(view, "team-project")).toBe("acme/site");
    }));

  it("keeps every form within what Slack takes, however many sessions there are", () =>
    world(async (c) => {
      host(c, "studio", ["acme/app"]);
      for (let i = 0; i < 120; i++) session(c, `lead-${i}`, "acme/app", "U1", { working_on: "&".repeat(200) });
      for (const action of ["team", "away", "start"]) {
        const view = await open(c, action);
        expect(view.blocks.length).toBeLessThanOrEqual(100);
        for (const b of view.blocks)
          expect((b.text ?? b.elements?.[0]?.text ?? "").text?.length ?? 0).toBeLessThan(3001);
      }
    }));
});

describe("Home", () => {
  it("keeps sessions and tasks where they are while things happen, and shows a host once", () =>
    world((c, at) => {
      for (const name of ["web-10", "web-2", "api"]) session(c, name);
      host(c, "studio", ["acme/app"]);
      people.declare(c, "U1", { name: "studio-lead", kind: "lead", available: true });
      for (const ask of ["One", "Two"]) tasks.create(c, { ask, createdBy: "person:U1", assignee: "studio" });
      const home = () =>
        slack
          .homeView(c, "U1")
          .blocks.map((b) => b.text?.text ?? "")
          .join("\n");
      const order = () => home().match(/\*(web-\d+|api|T-\d)\*/g);
      expect(order()).toEqual(["*T-2*", "*T-1*", "*api*", "*web-2*", "*web-10*"]);
      at.now += 1000;
      session(c, "web-10");
      expect(tasks.claim(c, "T-1", "studio")).toMatchObject({ ok: true });
      expect(order()).toEqual(["*T-2*", "*T-1*", "*api*", "*web-2*", "*web-10*"]);
      expect(home()).toContain("`studio` (host)");
      expect(home()).not.toContain("studio-lead");

      // With more than fit, what is heard of later does not push out what is listed.
      for (let i = 0; i < 20; i++) {
        session(c, `lead-${i}`);
        tasks.create(c, { ask: `More ${i}`, createdBy: "person:U1", assignee: "studio" });
      }
      const before = order();
      at.now += 1000;
      session(c, "lead-19");
      expect(tasks.claim(c, "T-2", "studio")).toMatchObject({ ok: true });
      expect(order()).toEqual(before);
    }));
});

describe("Hand to Hypha, in a message's own menu", () => {
  const message = { ts: "7.0", text: "<@U2> the <https://x.test/a|build> fails when a &lt; b" };
  const hand = async (c: Ctx, channel: string, m: forms.Message = message) => {
    await forms.learn(c, read, "T0", "U1", "start", channel, undefined, forms.named(m));
    return forms.hand(c, "U1", channel, m) as any;
  };

  it("opens the form to start work with what the message says, and links the card to the message", () =>
    world(async (c) => {
      host(c, "studio", ["acme/app"]);
      channels.command(c, "U1", "C1", "project", "add acme/app");
      let view = await hand(c, "C1");
      expect(field(view, "text").element.initial_value).toBe("@Ben the build (https://x.test/a) fails when a < b");
      expect([initial(view, "place"), initial(view, "project")]).toEqual(["C1", "acme/app"]);
      // What was changed in the words stands when a choice makes the form anew.
      view = await open(c, "place", "", filled(view, { place: "-me", text: "Fix it" }));
      expect([field(view, "text").element.initial_value, initial(view, "place")]).toEqual(["Fix it", "-me"]);
      const texts: any[] = [];
      const send: slack.Send = async (method, body) => {
        if (method === "chat.postMessage") texts.push(body);
        return { ok: true, ts: `${texts.length}.0` };
      };
      forms.sent(c, "U1", filled(view, { text: "Fix it", place: "C1" }));
      forms.sent(c, "U1", filled(view, { text: "Fix it here" }));
      await slack.project(c, send, undefined, [], "T0");
      expect(texts.map((x) => x.channel)).toEqual(["C1", "U1"]);
      for (const x of texts)
        expect(JSON.stringify(x.blocks)).toContain("from <https://app.slack.com/client/T0/C1/thread/C1-7.0|a message>");
      expect(tasks.get(c, "T-1")).toMatchObject({ ask: "Fix it", channel: "C1", createdBy: "person:U1" });
    }));

  it("does not name a message to people who cannot read it, and says what could not be taken along", () =>
    world(async (c) => {
      host(c, "studio", ["acme/app"]);
      channels.command(c, "U1", "C1", "project", "add acme/app");
      const m = { ts: "8.0", thread_ts: "7.0", text: `${"a".repeat(2999)}😀b`, files: [{}] };
      const view = await hand(c, "D9", m);
      expect(field(view, "text").element.initial_value).toBe("a".repeat(2999));
      expect(field(view, "text").hint.text).toBe(
        "The message is longer than a form takes: its end is missing here. Files in the message are not taken along.",
      );
      expect(initial(view, "place")).toBe("-me");
      forms.sent(c, "U1", filled(view, { text: "x", project: "acme/app", place: "C1" }));
      expect(c.sql.exec("SELECT source FROM slack_threads").one().source).toBeNull();
      forms.sent(c, "U1", filled(view, { text: "x", project: "acme/app" }));
      expect(c.sql.exec("SELECT source FROM slack_threads WHERE context_id = 'T-2'").one().source).toBe("D9 7.0");
      // An alert says everything in what is attached to it.
      const alert = await hand(c, "C1", { ts: "9.0", text: "", attachments: [{ title: "Down", text: "app is down" }] });
      expect(field(alert, "text").element.initial_value).toBe("Down\napp is down");
      const said = async (m: object) => field(await hand(c, "C1", { ts: "9.0", ...m }), "text").element.initial_value;
      expect(
        await said({ text: "Build failed", attachments: [{ text: "Build failed" }, { text: "no such file" }] }),
      ).toBe("Build failed\n\nno such file");
      const blocks = [
        { type: "header", text: { type: "plain_text", text: "Deploy" } },
        {
          type: "rich_text",
          elements: [
            {
              type: "rich_text_section",
              elements: [
                { type: "text", text: "by " },
                { type: "user", user_id: "U2" },
              ],
            },
          ],
        },
        { type: "section", fields: [{ type: "mrkdwn", text: "a &lt; b" }] },
        { type: "actions", elements: [{ type: "button", text: { type: "plain_text", text: "Retry" } }] },
      ];
      expect(await said({ text: "", blocks })).toBe("Deploy\nby @Ben\na < b");
      // A short text beside them is only what a notification says.
      expect(await said({ text: "*Deploy*", blocks })).toBe("*Deploy*\n\na < b");
      const list = ["one", "two"].map((text) => ({ type: "rich_text_section", elements: [{ type: "text", text }] }));
      const typed = [{ type: "rich_text", elements: [{ type: "rich_text_list", elements: list }] }];
      expect(await said({ text: "", blocks: typed })).toBe("one\ntwo");
      expect(await said({ text: "app-10 is slow :pray:", attachments: [{ text: "app-1\napp-2" }] })).toBe(
        "app-10 is slow :pray:\n\napp-1\napp-2",
      );
      const typedAs = (...elements: object[]) => [
        { type: "rich_text", elements: [{ type: "rich_text_section", elements }] },
      ];
      expect(
        await said({
          text: "",
          blocks: typedAs(
            { type: "text", text: "Use Array<T> &amp; ask " },
            { type: "user", user_id: "U2" },
            { type: "text", text: " " },
            { type: "link", url: "https://example.test/log", text: "the log" },
          ),
        }),
      ).toBe("Use Array<T> &amp; ask @Ben the log (https://example.test/log)");
      const more = [{ type: "section", text: { type: "mrkdwn", text: "no such file" } }];
      expect(
        await said({
          text: "Fails when a &lt; b",
          attachments: [{ text: "Fails when a &gt; b", blocks: more, fallback: "x" }],
        }),
      ).toBe("Fails when a < b\n\nFails when a > b\n\nno such file");
      // What a person wrote stands in both, and is there once.
      const line = [
        { type: "text", text: "Fix search & replace " },
        { type: "emoji", name: "pray" },
        { type: "link", url: "https://example.test", text: "here" },
      ];
      expect(
        await said({
          text: "Fix search &amp; replace :pray:<https://example.test|here>",
          blocks: [{ type: "rich_text", elements: [{ type: "rich_text_section", elements: line }] }],
        }),
      ).toBe("Fix search & replace :pray:here (https://example.test)");
      expect(await said({ text: "• *one*\n• two", blocks: typed })).toBe("• *one*\n• two");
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

  it("is plain words whatever Slack made of it", () => {
    const plain = (s: string) => typed(s, (id) => ({ U2: "ben" })[id] ?? id);
    expect(plain("<@U2> and <@U3|cy> in <#C1|dev>, <!here>, <!subteam^S1|@ops>")).toBe(
      "@ben and @cy in #dev, @here, @ops",
    );
    expect(plain("<http://x.test|x.test> <https://x.test/a> <mailto:a@x.test|a@x.test> <https://x.test|docs>")).toBe(
      "x.test https://x.test/a a@x.test docs (https://x.test)",
    );
    expect(plain("write &amp;lt;b&amp;gt; and &lt;@U2&gt;")).toBe("write &lt;b&gt; and <@U2>");
  });

  it("calls nobody and stays as typed on the card when it comes from a form", () =>
    world(async (c) => {
      const texts: string[] = [];
      const send: slack.Send = async (method, body) => {
        if (method === "chat.postMessage") texts.push(JSON.stringify(body));
        return { ok: true, ts: `${texts.length}.0` };
      };
      host(c, "studio", ["acme/app"]);
      const view = await open(c, "start");
      forms.sent(c, "U1", filled(view, { text: "ask <@U2> for &lt;tag&gt;", project: "acme/app" }));
      expect(tasks.get(c, "T-1")!.ask).toBe("ask <@U2> for &lt;tag&gt;");
      await slack.project(c, send);
      expect(texts[0]).toContain("ask &lt;@U2&gt; for &amp;lt;tag&amp;gt;");
      expect(texts[0]).not.toContain("<@U2>");
    }));

  it("says an answer once when its question was never posted, and when Slack's reply to it is lost", () =>
    world(async (c, at) => {
      const texts: string[] = [];
      let refuse = true,
        lose = false;
      const posts: any[] = [];
      const send: slack.Send = async (method, body: any) => {
        if (method === "chat.update" && String(body.text).includes("asks:"))
          return { ok: false, error: "message_not_found" };
        if (method === "conversations.replies") return { ok: true, messages: posts };
        if (method !== "chat.postMessage") return { ok: true, ts: "9.0" };
        if (refuse && String(body.text).includes("asks:")) return { ok: false, error: "msg_too_long" };
        texts.push(String(body.text));
        posts.push({ ts: `${texts.length}.0`, metadata: body.metadata, text: body.text });
        if (lose && String(body.text).includes("answered")) {
          lose = false;
          throw new Error("no answer");
        }
        return { ok: true, ts: `${texts.length}.0`, channel: "D1" };
      };
      const round = async (name: string) => {
        tasks.create(c, { ask: name, createdBy: "person:U1" });
        const id = String(c.sql.exec("SELECT id FROM tasks ORDER BY rowid DESC LIMIT 1").one().id);
        const { epoch } = tasks.claim(c, id, "studio") as any;
        tasks.ask(c, id, "studio", epoch, "Which?", false, ["A", "B"]);
        // Slack is asked for a day before a post is given up.
        for (let i = 0; i < 30; i++) {
          await slack.project(c, send);
          at.now += HOUR;
        }
        tasks.answer(c, id, "person:U1", `for ${name}`);
        for (let i = 0; i < 5; i++) {
          await slack.project(c, send);
          at.now += 60_000;
        }
        return texts.filter((x) => x.includes(`answered: for ${name}`)).length;
      };
      expect(await round("never")).toBe(1);
      refuse = false;
      lose = true;
      expect(await round("lost")).toBe(1);
      expect(c.sql.exec("SELECT k FROM meta WHERE k LIKE 'asked:%'").toArray()).toEqual([]);
    }));

  it("says an answer in the thread after all when its question is gone", () =>
    world(async (c) => {
      const texts: string[] = [];
      const send: slack.Send = async (method, body) => {
        if (method === "chat.update" && String(body.text).includes("asks:"))
          return { ok: false, error: "message_not_found" };
        if (method === "chat.postMessage") texts.push(String(body.text));
        return { ok: true, ts: `${texts.length}.0` };
      };
      tasks.create(c, { ask: "One", createdBy: "person:U1" });
      const { epoch } = tasks.claim(c, "T-1", "studio") as any;
      tasks.ask(c, "T-1", "studio", epoch, "Which?", false, ["A", "B"]);
      await slack.project(c, send);
      const id = c.sql.exec("SELECT MAX(id) AS id FROM events WHERE type = 'asked'").one().id;
      slack.onAction(c, { user: { id: "U1" }, actions: [{ action_id: "choose-0", value: `T-1 ${id} 0` }] });
      await slack.project(c, send);
      await slack.project(c, send);
      expect(texts.filter((x) => x.includes("answered"))).toEqual(["<@U1> answered: A"]);
    }));
});

describe("a stop in the thread", () => {
  it("is said once, whoever held the task", () =>
    world(async (c) => {
      const texts: string[] = [];
      const send: slack.Send = async (method, body) => {
        if (method === "chat.postMessage") texts.push(String(body.text));
        return { ok: true, ts: `${texts.length}.0` };
      };
      const stop = (id: string, user = "U1") =>
        slack.onAction(c, { user: { id: user }, actions: [{ action_id: "stop", value: id }] });
      for (const ask of ["One", "Two"]) tasks.create(c, { ask, createdBy: "person:U1" });
      expect(stop("T-1")).toBe(true);
      const { epoch } = tasks.claim(c, "T-2", "studio") as any;
      stop("T-2");
      tasks.complete(
        c,
        "T-2",
        "studio",
        epoch,
        "canceled",
        "Stopped: Stopped by <@U1>.\n\nThe lead's last message:\nHalf",
      );
      await slack.project(c, send);
      expect(texts.filter((x) => /^(<@U1> )?[Ss]topped/.test(x))).toEqual([
        "Stopped by <@U1>.",
        expect.stringMatching(/^Stopped by <@U1>\. The lead's last message:\nHalf$/),
      ]);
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

  it("opens the menu for /hypha, puts a form in its place, and answers in words when Slack does not take it", async () => {
    const team = "T0MENU",
      hub = await used(env.HUB.getByName(team));
    await runInDurableObject(hub, (obj, state) => {
      const o = obj as any;
      o.env = { ...o.env, SLACK_BOT_TOKEN: "xoxb-made-up", SLACK_API: "https://slack.test/api", SLASH_COMMAND: "/hy" };
      host({ sql: state.storage.sql, now: Date.now }, "studio", ["acme/app"]);
    });
    const views: { method: string; params: URLSearchParams }[] = [];
    let takes = true,
      hash = "h1",
      hold: Promise<void> | undefined;
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      const method = String(url).split("/").at(-1)!;
      const given = new URLSearchParams(String(init?.body)).get("hash");
      if (method === "views.update" && given) {
        await hold;
        if (given !== hash) return Response.json({ ok: false, error: "hash_conflict" });
      }
      if (method.startsWith("views.") && method !== "views.publish")
        views.push({ method, params: new URLSearchParams(String(init.body)) });
      if (method === "views.update" && given) hash = `${given}+`;
      const view = { id: new URLSearchParams(String(init?.body)).get("view_id"), hash };
      return Response.json({ ok: takes, ts: "1.0", members: [], error: "expired_trigger_id", view });
    });
    const command = async () =>
      (
        await signed(
          "/slack/commands",
          new URLSearchParams({ team_id: team, user_id: "U1", channel_id: "C1", text: "", trigger_id: "t1" }),
        )
      ).text();
    expect(await command()).toBe("");
    expect(views[0]!.method).toBe("views.open");
    expect(views[0]!.params.get("trigger_id")).toBe("t1");
    const menu = JSON.parse(views[0]!.params.get("view")!);
    expect(menu.blocks[0].elements.map((b: any) => [b.action_id, b.value])).toEqual([
      ["start", "C1"],
      ["away", "home"],
      ["team", "home"],
    ]);
    expect(JSON.stringify(menu)).toContain("`studio` (host");
    expect(JSON.stringify(menu)).toContain("`/hy help`");

    const press = (view: object) =>
      signed(
        "/slack/interactive",
        new URLSearchParams({
          payload: JSON.stringify({
            type: "block_actions",
            team: { id: team },
            user: { id: "U1" },
            trigger_id: "t2",
            container: { type: "view" },
            actions: [{ action_id: "start", value: "C1" }],
            view,
          }),
        }),
      );
    await press({ type: "modal", id: "V1", private_metadata: "" });
    await expect.poll(() => views.length).toBe(2);
    expect([views[1]!.method, views[1]!.params.get("view_id")]).toEqual(["views.update", "V1"]);
    await press({ type: "home", id: "V2" });
    await expect.poll(() => views.length).toBe(3);
    expect([views[2]!.method, views[2]!.params.get("trigger_id")]).toEqual(["views.open", "t2"]);

    await signed(
      "/slack/interactive",
      new URLSearchParams({
        payload: JSON.stringify({
          type: "message_action",
          callback_id: "hand",
          team: { id: team },
          user: { id: "U1" },
          channel: { id: "C1" },
          trigger_id: "t3",
          message: { ts: "7.0", text: "Fix the build" },
        }),
      }),
    );
    await expect.poll(() => views.length).toBe(4);
    const handed = JSON.parse(views[3]!.params.get("view")!);
    expect([views[3]!.method, views[3]!.params.get("trigger_id"), handed.private_metadata]).toEqual([
      "views.open",
      "t3",
      "C1 7.0",
    ]);
    expect(field(handed, "text").element.initial_value).toBe("Fix the build");

    // Choices made quickly after each other: whatever Slack takes last is what was chosen last.
    const choose = (project: string) =>
      signed(
        "/slack/interactive",
        new URLSearchParams({
          payload: JSON.stringify({
            type: "block_actions",
            team: { id: team },
            user: { id: "U1" },
            container: { type: "view" },
            actions: [{ action_id: "project" }],
            state: { values: { project: { project: { selected_option: { value: project } } } } },
            view: { type: "modal", id: "V3", hash: "h1", callback_id: "start", private_metadata: "" },
          }),
        }),
      );
    for (const project of ["acme/site", "acme/docs", "acme/app"]) await choose(project);
    const last = () => JSON.parse(views.at(-1)!.params.get("view")!);
    await expect
      .poll(() => views.at(-1)!.params.get("view_id") === "V3" && initial(last(), "project"))
      .toBe("acme/app");
    expect(list(last(), "who")).toContain("studio");

    // Changed by an earlier press of ours since, as Slack said then: made all the same, to the form as it is now.
    const left = hash;
    expect(left).not.toBe("h1");
    await choose("acme/app");
    await expect.poll(() => views.at(-1)!.params.get("hash")).toBe(left);

    // Sent while a change is on its way to Slack: the change does not come over the result.
    let go = () => {};
    hold = new Promise((done) => (go = done));
    hash = "h1";
    const before = views.length;
    await choose("acme/app");
    await signed(
      "/slack/interactive",
      new URLSearchParams({
        payload: JSON.stringify({
          type: "view_submission",
          team: { id: team },
          user: { id: "U1" },
          view: {
            ...filled(last(), { text: "Go", project: "acme/app" }),
            type: "modal",
            id: "V3",
            callback_id: "start",
          },
        }),
      }),
    );
    hash = "sent";
    go();
    await new Promise((done) => setTimeout(done, 100));
    expect(views.length).toBe(before);
    // Nor does a press that Slack delivers only now.
    hold = undefined;
    hash = "h1";
    await choose("acme/app");
    await new Promise((done) => setTimeout(done, 100));
    expect(views.length).toBe(before);

    takes = false;
    expect(JSON.parse(await command()).text).toContain("*Here now*");
  });
});
