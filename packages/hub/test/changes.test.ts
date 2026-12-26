// Asking for changes to finished work, from the button under its result to the task that makes them.
import { env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import * as channels from "../src/channels";
import type { Ctx } from "../src/db";
import * as forms from "../src/forms";
import * as people from "../src/people";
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
  it("goes on in the same thread from the finished work, and tells the person when it has ended", () =>
    world(async (c) => {
      const { posts, send } = window();
      host(c, "studio");
      const id = start(c);
      end(c, id, `Done.\nPR: https://git.example.test/${APP}/pull/7`);
      await slack.project(c, send);
      expect(buttons(posts.at(-1)).map((b: any) => b.url ?? b.value)).toEqual([
        `https://git.example.test/${APP}/pull/7`,
        id,
      ]);
      expect(forms.opens(c, "U1", "change", id)).toMatchObject({ callback_id: "change" });
      expect(change(c, id, "Handle <@U2> too")).toBeNull();
      expect(tasks.get(c, "T-2")).toMatchObject({ contextId: id, assignee: "studio", follows: [id] });
      expect(tasks.inbox(c, "studio").at(-1)).toMatchObject({ kind: "offer", taskId: "T-2", body: { changes: id } });
      const { epoch } = routing.claim(c, "T-2", "studio") as any;
      await slack.project(c, send);
      expect(posts.map((p) => p.text).join("\n")).toContain("Handle &lt;@U2&gt; too");
      // The card's button stops the changes: the first work has ended.
      expect(buttons(posts[0])[0]).toMatchObject({ action_id: "stop", value: "T-2" });
      tasks.complete(c, "T-2", "studio", epoch, "completed", "Faster.");
      await slack.project(c, send);
      expect(posts.at(-1).text).toMatch(/^<@U1> \*T-2\* done/);
      expect(new Set(posts.slice(1).map((p) => p.thread_ts))).toEqual(new Set([posts[0].ts]));
      // Any result in the thread leads on from where the work stands now.
      expect(change(c, id)).toBeNull();
      expect(tasks.get(c, "T-3")!.follows).toEqual(["T-2", id]);
    }));

  it("is one at a time, and only for whoever the work is for, while they are in its channel", () =>
    world(async (c) => {
      channels.command(c, "U1", "C1", "project", `add ${APP}`);
      await channels.learn(c, read, "T0", "C1", "U1");
      host(c, "studio");
      const id = start(c, { channel: "C1" });
      end(c, id);
      expect(forms.opens(c, "U2", "change", id)).not.toHaveProperty("callback_id");
      expect(why(change(c, id, "x", "U2"))).toContain("Nothing was sent.");
      expect(change(c, id)).toBeNull();
      expect(why(change(c, id))).toContain("T-2 is at work on this now");
      // One that failed leaves the work as it was: the next goes on from what was finished.
      end(c, "T-2", "No.", "failed");
      expect(change(c, id)).toBeNull();
      expect(tasks.get(c, "T-3")!.follows).toEqual([id]);
      end(c, "T-3");
      c.sql.exec("DELETE FROM slack_members WHERE channel = 'C1'");
      expect(why(change(c, id))).toContain("did not confirm that you are still in the channel");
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

  it("goes back to the session that did the work, and to no other", () =>
    world((c) => {
      host(c, "studio");
      session(c, "web");
      const id = start(c, { assignee: "web" });
      end(c, id);
      expect(change(c, id)).toBeNull();
      expect(tasks.inbox(c, "web").at(-1)).toMatchObject({ taskId: "T-2", body: { changes: id } });
      end(c, "T-2");
      // Another session under the same name is another session.
      c.sql.exec("UPDATE agents SET session = 'one' WHERE name = 'web'");
      expect(why(change(c, id))).toContain("only that session can go on with it");
    }));
});
