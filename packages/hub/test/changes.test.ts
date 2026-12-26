// Asking for changes to finished work, from the button under its result to the task that makes them.
import { env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import * as channels from "../src/channels";
import type { Ctx } from "../src/db";
import * as forms from "../src/forms";
import { words } from "../src/hook";
import * as people from "../src/people";
import * as retention from "../src/retention";
import * as routing from "../src/routing";
import * as slack from "../src/slack";
import * as tasks from "../src/tasks";
import { used } from "./used";

const APP = "acme/app";
let n = 0;
async function world(fn: (c: Ctx, at: { now: number }) => Promise<void> | void) {
  const stub = await used(env.HUB.getByName(`changes-${++n}`));
  await runInDurableObject(stub, (_obj, state) => {
    const at = { now: 1_800_000_000_000 };
    return fn({ sql: state.storage.sql, now: () => at.now }, at);
  });
}
const read: channels.Read = async (method, p) =>
  method === "conversations.members"
    ? { ok: true, members: ["U1", "U2"] }
    : { ok: true, user: { id: p.user, team_id: "T0" }, channel: { name: "dev", is_member: true } };
const host = (c: Ctx, name: string, owner = "U1", card: object = {}) =>
  people.declare(c, owner, {
    name,
    kind: "host",
    available: true,
    card: { projects: [APP], startsFrom: true, changes: true, tasks: { limit: 2 }, ...card },
  });
const session = (c: Ctx, name: string, available = true) =>
  people.declare(c, "U1", { name, kind: "session", available, card: { project: APP } });
const start = (c: Ctx, more: Partial<tasks.NewTask> = {}) => {
  const r = routing.open(c, { ask: "Add the export", createdBy: "person:U1", project: APP, ...more });
  if (!r.ok) throw new Error(r.message);
  return r.task.id;
};
const end = (c: Ctx, id: string, result = "It is there.", state: "completed" | "failed" = "completed") => {
  const by = tasks.get(c, id)!.assignee!,
    r = routing.claim(c, id, by);
  if (!r.ok) throw new Error(r.message);
  tasks.complete(c, id, by, r.epoch, state, result);
};
let sentForms = 0;
const change = (c: Ctx, id: string, text = "Make it faster", person = "U1") =>
  forms.sent(c, person, {
    id: `V${++sentForms}`,
    type: "modal",
    callback_id: "change",
    private_metadata: id,
    state: { values: { text: { text: { value: text } } } },
  });
const why = (r: forms.Reply) => (r?.response_action === "errors" ? r.errors.text : r);
const shown = (c: Ctx, id: string, person = "U1") => JSON.stringify(forms.opens(c, person, "change", id));
/** Everything Slack was sent, as it stands. */
function window() {
  const posts: any[] = [];
  const send: slack.Send = async (method, body: any) => {
    if (method === "chat.postMessage") posts.push({ ...body, ts: `${posts.length + 1}.0` });
    if (method === "chat.update") Object.assign(posts.find((p) => p.ts === body.ts) ?? {}, body);
    return { ok: true, ts: `${posts.length}.0`, channel: body.channel };
  };
  return { posts, send };
}
const buttons = (post: any) =>
  (post.blocks ?? []).filter((b: any) => b.type === "actions").flatMap((b: any) => b.elements);

describe("Ask for changes", () => {
  it("goes on in the same thread, and tells the person when it has ended", () =>
    world(async (c) => {
      const { posts, send } = window();
      host(c, "studio");
      const id = start(c);
      end(c, id, `Done.\nPR: https://git.example.test/${APP}/pull/7`);
      await slack.project(c, send);
      expect(buttons(posts.at(-1)).map((b: any) => [b.text.text, b.url ?? b.value])).toEqual([
        ["Open pull request", `https://git.example.test/${APP}/pull/7`],
        ["Ask for changes…", id],
      ]);
      expect(forms.opens(c, "U1", "change", id)).toMatchObject({
        callback_id: "change",
        title: { text: "Ask for changes" },
        submit: { text: "Send" },
      });
      expect(change(c, id, "Handle <@U2> too")).toBeNull();
      const next = tasks.get(c, "T-2")!;
      expect(next).toMatchObject({
        contextId: id,
        parentId: null,
        assignee: "studio",
        project: APP,
        createdBy: "person:U1",
        follows: [id],
      });
      expect(tasks.inbox(c, "studio").at(-1)).toMatchObject({ kind: "offer", taskId: "T-2", body: { changes: id } });
      const { epoch } = routing.claim(c, "T-2", "studio") as any;
      await slack.project(c, send);
      const said = posts.map((p) => p.text);
      expect(said).toContain("*T-2* <@U1> asks for changes to T-1: Handle &lt;@U2&gt; too");
      expect(said.at(-1)).toBe("*T-2* `studio` picked this up again.");
      expect(new Set(posts.slice(1).map((p) => p.thread_ts))).toEqual(new Set([posts[0].ts]));
      // The card at the top says so, and its button stops the changes: the first work has ended.
      expect(JSON.stringify(posts[0].blocks)).toContain("changes in *T-2*: being worked on");
      expect(buttons(posts[0])[0]).toMatchObject({ action_id: "stop", value: "T-2" });

      tasks.complete(c, "T-2", "studio", epoch, "completed", "Faster.");
      await slack.project(c, send);
      expect(posts.at(-1).text).toMatch(/^<@U1> \*T-2\* done/);
      expect(JSON.stringify(posts[0].blocks)).toContain("changes in *T-2*: done");
      // Any result in the thread leads on from where the work stands now.
      expect(change(c, id)).toBeNull();
      expect(tasks.get(c, "T-3")!.follows).toEqual(["T-2", id]);
    }));

  it("is one at a time, and only for whoever the work is for", () =>
    world((c) => {
      host(c, "studio");
      const id = start(c);
      expect(shown(c, id)).toContain("T-1 is at work on this now");
      end(c, id);
      expect(shown(c, id, "U2")).toContain("Only <@U1> can ask for changes to T-1");
      expect(why(change(c, id, "x", "U2"))).toContain("Nothing was sent.");
      expect(change(c, id)).toBeNull();
      expect(why(change(c, id))).toContain("T-2 is at work on this now");
      // One that failed leaves the work as it was: the next goes on from what was finished.
      end(c, "T-2", "No.", "failed");
      expect(change(c, id)).toBeNull();
      expect(tasks.get(c, "T-3")!.follows).toEqual([id]);
    }));

  it("goes to another machine when the first is away, unless only that one has the commits", () =>
    world((c, at) => {
      host(c, "studio");
      const pushed = start(c),
        kept = start(c);
      end(c, pushed);
      end(c, kept, "Done.\n\nBranch `hypha/t-2`: 1 commit ahead of `main`, on this host only.");
      at.now += 3_600_000;
      host(c, "tower");
      host(c, "older", "U1", { changes: undefined });
      expect(change(c, pushed)).toBeNull();
      expect(tasks.get(c, "T-3")!.assignee).toBe("tower");
      expect(change(c, kept)).toBeNull();
      expect(tasks.get(c, "T-4")!.assignee).toBe("studio");
      // One that was taken off the list was a host all the same: its work can go on elsewhere.
      end(c, "T-3");
      host(c, "studio");
      people.forget(c, "U1", ["tower"], (name) => people.agent(c, name));
      expect(people.agent(c, "tower")).toBeUndefined();
      expect(change(c, pushed)).toBeNull();
      expect(tasks.get(c, "T-5")).toMatchObject({ assignee: "studio", follows: ["T-3", pushed] });
      // An offer to a program that would begin a branch of its own is refused, whoever makes it.
      expect(
        routing.open(c, {
          ask: "x",
          createdBy: "person:U1",
          project: APP,
          assignee: "older",
          follows: tasks.get(c, pushed)!,
        }),
      ).toMatchObject({ ok: false, error: "no_host" });
    }));

  it("does not take a project attached since for that of work that named none", () =>
    world(async (c) => {
      await channels.learn(c, read, "T0", "C1", "U1");
      host(c, "studio");
      const id = start(c, { channel: "C1", project: null, assignee: "studio" });
      end(c, id);
      channels.command(c, "U1", "C1", "project", `add ${APP}`);
      expect(change(c, id)).toBeNull();
      expect(tasks.get(c, "T-2")).toMatchObject({ project: null, assignee: "studio" });
    }));

  it("lets any machine take a part of the changes, with the approval of the changes and not of the first work", () =>
    world(async (c) => {
      channels.command(c, "U1", "C1", "project", `add ${APP}`);
      for (const p of ["U1", "U2"]) await channels.learn(c, read, "T0", "C1", p);
      for (const name of ["tower", "older"]) {
        host(c, name, "U2", name === "older" ? { changes: undefined } : {});
        channels.command(c, "U2", "C1", "offer", name);
      }
      const id = start(c, { channel: "C1", assignee: "tower" });
      routing.settle(c, id, "U2", true);
      end(c, id);
      expect(change(c, id)).toBeNull();
      expect(tasks.get(c, "T-2")!.gate).toBe("tower");
      routing.settle(c, "T-2", "U2", true);
      routing.claim(c, "T-2", "tower");
      const part = (assignee: string) =>
        routing.open(c, { ask: "The half of it", createdBy: "agent:tower", parentId: "T-2", assignee }) as any;
      // The yes was for tower. The other one has to be asked for, and may do it though it cannot take changes.
      expect(part("tower").task).toMatchObject({ gate: null, assignee: "tower" });
      expect(part("older").task).toMatchObject({ gate: "older" });
    }));

  it("asks the owner of someone else's machine again, for the new words", () =>
    world(async (c) => {
      channels.command(c, "U1", "C1", "project", `add ${APP}`);
      for (const p of ["U1", "U2"]) await channels.learn(c, read, "T0", "C1", p);
      host(c, "tower", "U2");
      channels.command(c, "U2", "C1", "offer", "tower");
      const id = start(c, { channel: "C1" });
      expect(tasks.get(c, id)!.gate).toBe("tower");
      routing.settle(c, id, "U2", true);
      end(c, id);
      expect(change(c, id)).toBeNull();
      expect(tasks.get(c, "T-2")).toMatchObject({ gate: "tower", state: "auth-required" });
      expect(tasks.inbox(c, "tower").filter((i) => i.taskId === "T-2")).toEqual([]);
    }));

  it("is not for someone who has left the channel of the work", () =>
    world(async (c) => {
      channels.command(c, "U1", "C1", "project", `add ${APP}`);
      await channels.learn(c, read, "T0", "C1", "U1");
      host(c, "studio");
      const id = start(c, { channel: "C1" });
      end(c, id);
      c.sql.exec("DELETE FROM slack_members WHERE channel = 'C1'");
      expect(why(change(c, id))).toContain("did not confirm that you are still in the channel");
    }));

  it("keeps finished work for as long as what changed it", () =>
    world((c, at) => {
      host(c, "studio");
      const day = 86_400_000,
        id = start(c);
      end(c, id);
      const clear = () => {
        c.sql.exec("DELETE FROM meta WHERE k = 'retention_due'");
        retention.nextDue(c);
        at.now += 3_600_000;
        for (let i = 0; i < 5; i++, at.now += 1_000) retention.sweep(c, 30 * day, null);
      };
      at.now += 20 * day;
      host(c, "studio");
      expect(change(c, id)).toBeNull();
      end(c, "T-2");
      at.now += 20 * day;
      clear();
      expect(tasks.thread(c, id).map((t) => t.id)).toEqual([id, "T-2"]);
      at.now += 20 * day;
      clear();
      expect(tasks.thread(c, id)).toEqual([]);
    }));

  it("goes back to the session that did the work, and to no other", () =>
    world((c) => {
      host(c, "studio");
      session(c, "web");
      const id = start(c, { assignee: "web" });
      end(c, id);
      expect(change(c, id)).toBeNull();
      const offer = tasks.inbox(c, "web").at(-1)!;
      expect(words(offer)).toContain("It asks for changes to T-1, which is finished: read that with get_task");
      end(c, "T-2");
      // Another session under the same name is another session. The same one under another name is the same.
      c.sql.exec("UPDATE agents SET session = 'one' WHERE name = 'web'");
      expect(why(change(c, id))).toContain("only that session can go on with it");
      c.sql.exec("UPDATE agents SET name = 'docs' WHERE name = 'web'");
      c.sql.exec("UPDATE tasks SET claimed_by = (SELECT address FROM directory WHERE name = 'docs') WHERE id = 'T-2'");
      expect(change(c, id)).toBeNull();
      expect(tasks.get(c, "T-3")!.assignee).toBe("docs");
      end(c, "T-3");
      // Its old name may be a machine's by now.
      host(c, "web");
      expect(change(c, id)).toBeNull();
      expect(tasks.get(c, "T-4")!.assignee).toBe("docs");
      end(c, "T-4");
      c.sql.exec("UPDATE agents SET available = 0 WHERE name = 'docs'");
      expect(why(change(c, id))).toContain("only that session can go on with it");
    }));

  it("stops and answers by a reply in the thread, as the first work did", () =>
    world(async (c) => {
      await channels.learn(c, read, "T0", "C1", "U1");
      const { posts, send } = window();
      host(c, "studio");
      channels.command(c, "U1", "C1", "project", `add ${APP}`);
      const say = (text: string, more: object = {}) =>
        slack.onEvent(c, {
          event_id: `E${Math.random()}`,
          event: { type: "message", user: "U1", channel: "C1", ts: "50.0", text, ...more },
        });
      say("<@UBOT> Add the export", { type: "app_mention" });
      await slack.project(c, send);
      const reply = (text: string) => say(text, { thread_ts: posts[0].ts, ts: `${60 + Math.random()}` });
      end(c, "T-1");
      expect(change(c, "T-1")).toBeNull();
      const { epoch } = routing.claim(c, "T-2", "studio") as any;
      tasks.ask(c, "T-2", "studio", epoch, "Which?");
      reply("The second");
      expect(tasks.get(c, "T-2")!.state).toBe("working");
      reply("stop");
      expect(tasks.get(c, "T-2")!.stopBy).not.toBeNull();
      expect(tasks.get(c, "T-1")!.state).toBe("completed");
    }));

  it("shows as a pull request only what is one of the task's own project", () => {
    const of = (result: string, project = APP) => slack.pullRequest({ result, project } as any);
    for (const [url, project] of [
      ["https://github.com/acme/app/pull/7", APP],
      ["https://git.example.test/group/acme/app/-/merge_requests/3", APP],
      ["https://dev.azure.com/org/My%20Team/_git/app/pullrequest/12", "My-Team/app"],
    ] as const)
      for (const label of ["PR", "**PR:**", "Pull request"])
        expect(of(`Done.\n${label.replace(/:?(\**)$/, ":$1")} ${url}`, project)).toBe(url);
    expect(of("PR: https://github.com/other/app/pull/7")).toBeUndefined();
    expect(of("PR: https://github.com/notacme/app/pull/7")).toBeUndefined();
    expect(of("PR: https://github.com/acme/app/pull/7/files?x=<!here>")).toBeUndefined();
    expect(of("See https://github.com/acme/app/pull/7")).toBeUndefined();
  });
});

describe("an answer", () => {
  it("reaches the agent under the name of whoever gave it", () =>
    world((c) => {
      host(c, "studio");
      people.sawPerson(c, "U1", "Ann");
      const id = start(c),
        { epoch } = routing.claim(c, id, "studio") as any;
      tasks.ask(c, id, "studio", epoch, "Which?");
      tasks.answer(c, id, "person:U1", "The second");
      expect(words(tasks.inbox(c, "studio").at(-1)!)).toMatch(/^Ann answered your question in T-1/);
    }));
});
