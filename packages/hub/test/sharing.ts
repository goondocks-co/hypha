// A workspace to try sharing in: made-up people, their hosts, what they say in Slack, and a stand-in for
// what Slack answers when asked who is in a channel. Used by the tests of channels, pools, usage and routing.
import { env, runInDurableObject } from "cloudflare:test";
import { used } from "./used";
import type { Task } from "@hypha/protocol";
import * as api from "../src/api";
import * as channels from "../src/channels";
import type { Read } from "../src/channels";
import { first, type Ctx } from "../src/db";
import * as people from "../src/people";
import * as slack from "../src/slack";
import * as tasks from "../src/tasks";

export type Call = { method: string; body: any };
export interface World {
  c: Ctx;
  clock: { at: number };
  /** A host that is here and taking work. `card` adds to what it says of itself (`pool: true`, `tasks`). */
  host(owner: string, name: string, card?: Record<string, unknown>): void;
  /** A person mentions Hypha in a channel. Returns the task that came of it. */
  say(user: string, channel: string, text: string): Promise<Task>;
  /** A person says something in a task's thread. */
  reply(user: string, task: Task, text: string): Promise<void>;
  /** A person presses Approve or Decline on a task. */
  press(user: string, task: Task, action: "approve" | "decline"): void;
  /** `/hypha <text>` typed in a channel. */
  cmd(user: string, channel: string, text: string): string;
  /** Tool calls as one of a person's agents. */
  as(person: string): Promise<(tool: string, args?: unknown) => Promise<any>>;
  /** What Slack would answer: who is in each channel, and what each person is. `down`: it answers nothing. */
  slackSays: {
    members: Record<string, string[]>;
    users: Record<string, Record<string, unknown>>;
    down: boolean;
    asked: string[];
  };
  /** Read from Slack who is in a channel and what kind of person this is, as the hub does before it needs to know. */
  learn(channel: string, person: string): Promise<void>;
  /** Show Slack everything not yet shown. Returns what was posted since the last time. */
  shown(): Promise<string[]>;
  get(id: string): Task;
}

let n = 0;
export const WORKSPACE = "T0";
export const PROJECT = "acme/app";

/** Two people can offer work to one another's sessions in this project. */
export async function shareProject(c: Ctx) {
  slack.onCommand(c, "U1", "project add " + PROJECT, "C1");
  await channels.learnMembers(c, async () => ({ ok: true, members: ["U1", "U2"] }), "C1");
}

export async function world<T>(fn: (w: World) => Promise<T>): Promise<T> {
  const stub = await used(env.HUB.getByName(`sharing-${++n}`));
  return runInDurableObject(stub, (_obj, state) => {
    const clock = { at: 1_800_000_000_000 },
      c: Ctx = { sql: state.storage.sql, now: () => clock.at };
    const slackSays: World["slackSays"] = { members: {}, users: {}, down: false, asked: [] };
    const calls: Call[] = [];
    let ev = 0,
      ts = 100,
      seen = 0;
    // Slack gives a channel's people two at a time here, so reading them all takes more than one call.
    const read: Read = async (method, p) => {
      slackSays.asked.push(`${method} ${p.channel ?? p.user}${p.cursor ? ` from ${p.cursor}` : ""}`);
      if (slackSays.down) return { ok: false, error: "ratelimited" };
      if (method === "conversations.members") {
        const all = slackSays.members[p.channel!],
          from = Number(p.cursor ?? 0);
        return all
          ? {
              ok: true,
              members: all.slice(from, from + 2),
              response_metadata: { next_cursor: from + 2 < all.length ? String(from + 2) : "" },
            }
          : { ok: false, error: "channel_not_found" };
      }
      const u = slackSays.users[p.user!];
      return u ? { ok: true, user: { id: p.user, team_id: WORKSPACE, ...u } } : { ok: false, error: "user_not_found" };
    };
    const send: slack.Send = async (method, body) => {
      calls.push({ method, body });
      return { ok: true, ts: `${++ts}.0` };
    };
    const newest = () => tasks.get(c, first(c, "SELECT id FROM tasks ORDER BY rowid DESC LIMIT 1")!.id as string)!;
    const said = async (event: Record<string, unknown>) => {
      const envelope = { event_id: `Ev${++ev}`, api_app_id: "A1", team_id: WORKSPACE, event };
      await slack.before(c, read, envelope);
      slack.onEvent(c, envelope);
    };
    const shown = async () => {
      await slack.project(c, send);
      const out = calls
        .slice(seen)
        .filter((x) => x.method === "chat.postMessage")
        .map((x) => x.body.text as string);
      seen = calls.length;
      return out;
    };
    return fn({
      c,
      clock,
      slackSays,
      shown,
      learn: (channel, person) => channels.learn(c, read, WORKSPACE, channel, person),
      host: (owner, name, card = {}) => {
        people.declare(c, owner, {
          name,
          kind: "host",
          available: true,
          card: { projects: [PROJECT], tasks: { limit: 2, running: 0, waiting: 0 }, ...card },
        });
      },
      say: async (user, channel, text) => {
        await said({ type: "app_mention", user, channel, text: `<@UBOT> ${text}`, ts: `${++ts}.0` });
        return newest();
      },
      reply: async (user, task, text) => {
        await shown(); // the thread exists once Slack has been shown the task
        const th = first(c, "SELECT channel, thread_ts FROM slack_threads WHERE context_id = ?", task.contextId)!;
        await said({ type: "message", user, channel: th.channel, thread_ts: th.thread_ts, text });
      },
      press: (user, task, action) =>
        slack.onAction(c, {
          user: { id: user },
          actions: [
            {
              action_id: action,
              value: `${task.id} ${first(c, "SELECT MAX(id) AS id FROM events WHERE task_id = ? AND type IN ('asked', 'gate_asked')", task.id)?.id}`,
            },
          ],
        }),
      cmd: (user, channel, text) => slack.onCommand(c, user, text, channel).text,
      as: async (person) => {
        const who = (await people.whoIs(c, await people.issue(c, person, "test")))!;
        return (tool, args) => api.call(c, who, tool, args, undefined, read);
      },
      get: (id) => tasks.get(c, id)!,
    });
  });
}

/** What a run used, as a host would post it: tokens in, on one model, through one key. */
export const usedText = (run: number, input: number, model = "model-x", more: Record<string, unknown> = {}) =>
  JSON.stringify({
    run,
    counted: [
      { secret: "POOL_KEY", host: "api.example.test", model, input, cached: 0, written: 0, output: 0, calls: 1 },
    ],
    reported: null,
    ...more,
  });
