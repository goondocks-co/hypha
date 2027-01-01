// One of these per Slack workspace. It holds the workspace's tasks and everything decided about them.
import { DurableObject } from "cloudflare:workers";
import { BELL, IDLE_CLOSE_MS, MAX_WAIT_MS, REFUSED, type Result } from "@hypha/protocol";
import * as api from "./api";
import { isAdmin, type Read } from "./channels";
import { RELEASE } from "./release";
import { first, migrate, type Ctx } from "./db";
import * as directory from "./directory";
import * as formPage from "./form-page";
import * as forms from "./forms";
import { peers } from "./peers";
import * as mine from "./mine";
import { slackApi } from "./oauth";
import * as own from "./own";
import * as permissionMessage from "./permission-message";
import * as permissions from "./permissions";
import * as parts from "./page-parts";
import * as people from "./people";
import * as pipeline from "./pipeline";
import { settings } from "./setup";
import * as retention from "./retention";
import * as routing from "./routing";
import * as slack from "./slack";
import * as taskPage from "./task-page";
import * as tasks from "./tasks";
import * as waiting from "./waiting";
import * as waitingMessage from "./waiting-message";
import * as wake from "./wake";

type SlackEvent = Parameters<typeof slack.onEvent>[1] & { team_id?: string };
type SlackAction = Parameters<typeof slack.onAction>[1] & { trigger_id?: string; view?: forms.Shown };
type SlackInput =
  { event: SlackEvent } | { action: SlackAction } | { person: string; save: own.SaveRoutine | own.SaveNote };
/** What someone wrote before they chose whether it answers, and the message that asks them. */
type First = { ev: Record<string, any>; at?: slack.Posted };
const INGRESS_RETRY_MS = 30_000;
const HOUR_MS = 3_600_000;

function duration(configured: string | undefined, unit: number, fallback: number): number {
  const count = Number(configured);
  return Number.isFinite(count) && count > 0 ? Math.min(720, Math.max(1, count)) * unit : fallback;
}

export class Hub extends DurableObject<Env> {
  private c: Ctx;
  /**
   * Has Slack ever spoken for this workspace? Until it has, this object writes nothing: no table, no alarm.
   * The Worker opens one of these by a name read from a bearer or a cookie before anything has checked it
   * (hook.ts, mcp.ts, pipeline.ts), and an object that never wrote is gone when it shuts down. One that wrote
   * stays for good, so a made-up name must not make it write.
   */
  private setUp: boolean;
  /** Calls that are waiting for something to change, by what they wait for. */
  private waiting = new Map<string, Set<() => void>>();
  /** How long a task nobody holds may wait to be taken or approved: a day, or what this deployment sets (an hour to 30 days). */
  private get idleMs(): number {
    return duration(this.env.CLOSE_AFTER_HOURS, HOUR_MS, IDLE_CLOSE_MS);
  }
  private get retainMs(): number {
    return duration(this.env.RETAIN_DAYS, retention.DAY_MS, 90 * retention.DAY_MS);
  }

  /** Where Slack's Web API is. Slack's own, unless this deployment names another (a stand-in, when trying things out). */
  private get slackApi(): string {
    return slackApi(this.env);
  }

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const agent = own.model(env);
    this.c = {
      ...(agent && { own: agent }),
      sql: ctx.storage.sql,
      now: () => Date.now(),
      notify: (key) => {
        const set = this.waiting.get(key);
        this.waiting.delete(key);
        set?.forEach((wake) => wake());
        for (const bell of ctx.getWebSockets(key))
          try {
            // A sign-in can be taken back, and a name go to someone else, while the line stands.
            if (people.mayHear(this.c, bell.deserializeAttachment() as string, key)) bell.send(BELL.ring);
            else bell.close(1008, "This sign-in is not valid here.");
          } catch {
            // It is closing. Whoever held it reads its inbox when it opens the next.
          }
      },
    };
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(BELL.ask, BELL.answer));
    // A read: it leaves nothing behind.
    this.setUp =
      ctx.storage.sql
        .exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '_migrations' LIMIT 1")
        .toArray().length > 0;
    if (this.setUp) ctx.blockConcurrencyWhile(() => this.lay());
  }

  /** A dedicated object exercises the workspace migrations without creating a real workspace or scheduling retention. */
  checkRelease(): string {
    migrate(this.ctx.storage);
    return RELEASE;
  }

  /** The tables as this release has them, and the alarm for what time will next do. */
  private async lay(): Promise<void> {
    migrate(this.ctx.storage);
    this.setUp = true;
    const due = retention.nextDue(this.c),
      alarm = await this.ctx.storage.getAlarm();
    this.alarmAt = alarm;
    if (alarm === null || due < alarm) await this.setAlarm(due);
  }
  /** The alarm as it is set. Each time it is set is a row written, and nearly every call would set it to what it is. */
  private alarmAt: number | null = null;
  private async setAlarm(due: number): Promise<void> {
    const at = Math.max(due, this.c.now());
    if (at === this.alarmAt) return;
    this.alarmAt = at;
    await this.ctx.storage.setAlarm(at);
  }
  /**
   * Before anything that only Slack, or a person Slack has vouched for in this workspace, can have asked for:
   * the first of these is what makes the workspace's object.
   */
  private async begin(): Promise<void> {
    if (!this.setUp) await this.lay();
  }
  /** What a caller with a sign-in is told where there is none: in a workspace nobody has heard from, every one. */
  private static readonly SIGNED_OUT = {
    ok: false as const,
    error: "signed_out" as const,
    message: "This sign-in is not valid here. Sign in again.",
  };

  /** After anything that may have changed something: set the alarm for what time will next do, and show Slack. */
  private async finish<T>(r: T): Promise<T> {
    this.ctx.waitUntil(this.show());
    this.ctx.waitUntil(this.knock());
    this.ctx.waitUntil(this.tellOwn());
    await this.schedule();
    return r;
  }

  private async schedule(projectionFailed = false): Promise<void> {
    const task = tasks.nextDue(this.c, this.idleMs),
      nextWake = wake.nextDue(this.c);
    const call = this.knocking && nextWake !== null ? Math.max(nextWake, Date.now() + wake.WAKE_GAP_MS) : nextWake;
    const pending = first(this.c, "SELECT MIN(retry_at) AS at FROM slack_inbox WHERE input IS NOT NULL")?.at as
      number | null;
    const input =
      pending !== null && this.drainingSlack && pending <= this.c.now() ? this.c.now() + INGRESS_RETRY_MS : pending;
    const output = slack.nextDue(this.c);
    // Leave an alarm even if this object stops while an outbound call is in flight.
    const show =
      output !== null && (this.showing || projectionFailed) && output <= this.c.now() ? this.c.now() + 30_000 : output;
    const at = Math.min(
      permissions.nextDue(this.c) ?? Infinity,
      (this.env.SLACK_BOT_TOKEN && waitingMessage.nextDue(this.c)) || Infinity,
      task ?? Infinity,
      call ?? Infinity,
      input ?? Infinity,
      show ?? Infinity,
      retention.nextDue(this.c),
    );
    await this.setAlarm(at);
  }

  private knocking = false;
  /** Start the agents that run only when called, for what has arrived for them. */
  private async knock(): Promise<void> {
    const due = wake.nextDue(this.c);
    if (this.knocking || due === null || due > this.c.now()) return;
    this.knocking = true;
    try {
      await wake.knock(this.c, async (url, key, body) => {
        if (url === wake.OWN) {
          const { owner } = people.agent(this.c, (body as wake.Call).hypha.agent)!;
          await this.bot(owner).arrived();
          return 200;
        }
        const headers = { authorization: `Bearer ${key}`, "content-type": "application/json" };
        const signal = AbortSignal.timeout(8_000);
        const { status } = await fetch(url, { method: "POST", headers, body: JSON.stringify(body), signal });
        // Refused: its person sees on Home that the address or the key is not right.
        const bot = people.agent(this.c, (body as wake.Call).hypha.agent);
        if (bot && status >= 400) people.stale(this.c, bot.owner);
        return status;
      });
    } catch (e) {
      console.error("wake", String(e));
    } finally {
      this.knocking = false;
      await this.schedule();
    }
  }

  // ---------- Hypha's own agent (bot.ts, own.ts) ----------
  private bot = (person: string) => this.ctx.exports.Bot.getByName(`${this.ctx.id.name}:${person}`);
  private telling = false;
  /** Give each what is new for its history. What fails now goes with the next. */
  private async tellOwn(): Promise<void> {
    if (this.telling || !this.c.own) return;
    this.telling = true;
    try {
      for (const person of own.all(this.c))
        for (let next; (next = own.news(this.c, person));) {
          if (next.said.length) await this.bot(person).keep(next.said);
          if (!own.on(this.c, person)) break;
          own.told(this.c, person, next.told);
          if (!next.more) break;
        }
    } catch (e) {
      console.error("own agent's history", String(e));
    } finally {
      this.telling = false;
    }
  }
  async showOwn(
    person: string,
    lists: { routines: own.Entry[]; notes: own.Note[]; changes: own.Change[]; zone: string },
  ): Promise<void> {
    if (!this.setUp || !own.on(this.c, person)) return;
    const { zone } = lists,
      saved = [lists.routines, lists.notes, lists.changes].map((x) => JSON.stringify(x));
    // Someone can come by the hub's pages first, and never have opened Home.
    this.c.sql.exec("INSERT OR IGNORE INTO slack_home (person) VALUES (?)", person);
    if (
      this.c.sql
        .exec(
          `UPDATE slack_home SET routines = ?, notes = ?, changes = ?, zone = ? WHERE person = ?
           AND (routines IS NOT ? OR notes IS NOT ? OR changes IS NOT ? OR zone IS NOT ?) RETURNING person`,
          ...saved,
          zone,
          person,
          ...saved,
          zone,
        )
        .toArray().length
    ) {
      people.stale(this.c, person);
      await this.finish(undefined);
    }
  }
  /** A person's time zone in Slack. Throws when Slack does not say: a time saved without it would be another time. */
  private async zone(person: string) {
    const info = await this.read("users.info", { user: person });
    if (!info.ok) throw new Error(`users.info: ${String(info.error)}`);
    return (info.user as { tz?: string } | undefined)?.tz;
  }
  /** Have that agent send its lists again, by its person's clock as Slack says it now. */
  private freshOwn = (person: string) =>
    this.zone(person)
      .then((zone) => this.bot(person).publish(zone))
      .catch((e) => console.error("own lists", String(e)));
  /** What that agent does here, as an agent of its person's. For as long as they have it on. */
  async asOwn(person: string, tool: string, args: unknown): Promise<Result<Record<string, unknown>>> {
    if (!this.setUp || !own.on(this.c, person)) return Hub.SIGNED_OUT;
    const who = { person, label: "Hypha", taskId: null, agent: null, epoch: null };
    return this.finish(await api.call(this.c, who, tool, args, undefined, this.read));
  }
  /** What its person may see now, as on the page. */
  async work(person: string) {
    if (!this.setUp || !own.on(this.c, person)) return null;
    return own.work(this.c, person, await this.board(person, this.ctx.id.name ?? ""));
  }
  /** The machine that work on this project goes to, or why there is none. */
  async hostFor(person: string, project: string, named?: string | null) {
    if (!this.setUp || !own.on(this.c, person)) return { no: Hub.SIGNED_OUT.message };
    return own.hostFor(this.c, person, project, named);
  }
  async where(person: string, words: string): Promise<string> {
    return this.setUp && own.on(this.c, person) ? own.where(this.c, person, words) : "";
  }
  /** Where this hub's own pages are, once it has been reached there. */
  async at(): Promise<string> {
    return this.setUp ? pipeline.hubAddress(this.c) : "";
  }
  /** Its answer to `op`, with buttons to these places (forms.PLACES). False when its person has turned it off meanwhile. Throws when Slack may take it later. */
  async say(
    person: string,
    op: string,
    channel: string,
    thread: string | null,
    text: string,
    places: string[] = [],
  ): Promise<boolean> {
    if (!this.setUp || !own.on(this.c, person)) return false;
    const hub = places.some((p) => !forms.PLACES[p]?.form)
      ? await pipeline.entryFor(this.c, person, this.ctx.id.name ?? "")
      : null;
    await slack.answer(this.c, this.send, `${person}:${op}`, channel, thread, text, forms.placed(places, hub));
    return true;
  }
  /** Tell Slack whether Hypha is at work in a thread of its conversation: Slack shows it, with a button to stop it. False
   * when Slack may take it later. An app that is not set up as an agent yet has no such sign, and that is that. */
  async session(channel: string, thread: string, status: "processing" | "active"): Promise<boolean> {
    const at = { channel_id: channel, thread_ts: thread, status };
    const r = await this.read("agents.sessions.setStatus", at).catch(() => null);
    return (
      !!r && (r.ok || !/^(ratelimited|internal_error|fatal_error|service_unavailable|request_timeout)$/.test(r.error))
    );
  }
  /** What a person wrote to it, or pressed about it. Done again when it fails, and once however often it is done. */
  private async toOwn(input: SlackInput, delivery: string): Promise<void> {
    if ("save" in input) {
      const { person, save } = input;
      if (save.action === "note") {
        if (this.c.own && own.on(this.c, person))
          await this.bot(person).changeNote(save.id, save.words, undefined, true);
        return;
      }
      const zone = save.routine.at ? await this.zone(person) : undefined;
      if (this.c.own && own.on(this.c, person)) await this.bot(person).changeRoutine(save, zone, true);
      return;
    }
    if ("event" in input) {
      const ev = input.event.event as Record<string, any>;
      if (input.event.api_app_id) pipeline.keep(this.c, "app", String(input.event.api_app_id));
      if (ev?.type === "agent_session_stopped") {
        if (this.c.own && own.on(this.c, ev.user)) await this.bot(ev.user).stop(String(ev.thread_ts));
        return;
      }
      if (own.asks(this.c, ev)) {
        const key = `first:${ev.user}:${ev.ts}`;
        await this.ctx.storage.put<First>(key, { ev });
        const at = await slack.offer(this.c, this.send, ev, this.home());
        // Unless they chose meanwhile.
        if (await this.ctx.storage.get(key)) await this.ctx.storage.put<First>(key, { ev, at });
        return;
      }
      if (!own.takes(this.c, ev)) return;
      // In an agent's conversation each message begins a thread, and is answered in it.
      const thread = String(ev.thread_ts ?? ev.ts);
      const r = await this.read("users.info", { user: ev.user }).catch(() => null);
      const user = (r?.user ?? {}) as { tz?: string; real_name?: string; profile?: { display_name?: string } };
      const name = user.profile?.display_name || user.real_name;
      if (name) people.sawPerson(this.c, ev.user, name);
      const words = slack.plainWords(this.c, String(ev.text));
      await this.bot(ev.user).said(words, String(ev.ts), String(ev.channel), thread, user.tz || "UTC");
      return;
    }
    const action = input.action.actions?.[0]?.action_id,
      user = input.action.user?.id;
    if (user && this.c.own && (action === "first-on" || action === "first-task" || action === "own-on"))
      return this.chosen(user, action !== "first-task", input.action.container);
    if (user && action?.startsWith("routine-") && this.c.own && own.on(this.c, user)) {
      const id = input.action.actions?.[0]?.value;
      const verb = action.slice("routine-".length);
      if (!id || !own.routines(this.c, user).some((r) => r.id === id)) return;
      if (verb === "run") await this.bot(user).changeRoutine({ action: verb, id, operation: delivery });
      if (verb === "pause" || verb === "resume" || verb === "remove")
        await this.bot(user).changeRoutine({ action: verb, id });
    }
    if (user && action === "note-remove" && this.c.own && own.on(this.c, user))
      await this.bot(user).changeNote(input.action.actions?.[0]?.value ?? "", null);
    if (user && action === "note-undo" && this.c.own && own.on(this.c, user))
      await this.bot(user).undoChange(Number(input.action.actions?.[0]?.value));
    if (user && (action === "own-off" || action === "own-clear") && own.on(this.c, user)) {
      if (action === "own-clear") own.clear(this.c, user);
      await this.bot(user).clear(action === "own-clear");
    }
  }

  private home = () => pipeline.home(this.c, this.ctx.id.name ?? "");
  /** Someone who wrote to it for the first time said what it should do. Then that is done with all they wrote till then. */
  private async chosen(person: string, answers: boolean, pressed?: { channel_id?: string; message_ts?: string }) {
    const waiting = await this.ctx.storage.list<First>({ prefix: `first:${person}:` });
    if (waiting.size) {
      own.turn(this.c, person, "on");
      if (!answers) own.turn(this.c, person, "off"); // on first, so that it is known that they chose
      people.stale(this.c, person);
    }
    const offers = new Map<string, slack.Posted>();
    if (pressed?.channel_id && pressed.message_ts)
      offers.set(pressed.message_ts, { channel: pressed.channel_id, ts: pressed.message_ts });
    for (const [key, { ev, at }] of waiting) {
      const event = { event_id: `first:${ev.channel}:${ev.ts}`, event: ev };
      if (answers) await this.toOwn({ event }, event.event_id);
      else slack.onEvent(this.c, event);
      if (at) offers.set(at.ts, at);
      await this.ctx.storage.delete(key);
    }
    const text = own.on(this.c, person)
      ? `I answer you here now. You can turn this off on ${this.home()}.`
      : `What you write to me here opens a task. You can have me answer instead: turn on *Talk with Hypha* on ${this.home()}.`;
    for (const at of offers.values()) await this.send("chat.update", { ...at, text, blocks: [] }).catch(() => null);
  }

  private showing: Promise<void> | null = null;
  private projectingThread: string | null = null;
  private more = false;
  /** One at a time, so the thread stays in order. */
  private show(): Promise<void> {
    // Asked for while one is under way: that one may already be past the place where it would have seen what
    // has just happened (it ends by drawing people's Homes), so it goes round once more before it stops.
    if (this.showing) {
      this.more = true;
      return this.showing;
    }
    return (this.showing = (async () => {
      let failed = false;
      try {
        const workspace = this.ctx.id.name ?? "";
        const operators = people.operators(this.env.OPERATORS, workspace);
        do {
          this.more = false;
          await this.learnAddress();
          await slack.project(
            this.c,
            this.send,
            (context) => {
              this.projectingThread = context;
            },
            operators,
            workspace,
          );
        } while (this.more);
      } catch (e) {
        failed = true;
        console.error("slack", String(e));
      } finally {
        this.showing = null;
        await this.schedule(failed);
      }
    })());
  }

  /** The workspace's own address at Slack, asked for once by each start of this object, and an hour
   * after Slack gave none: links to threads are made of it, and nothing waits for it twice. */
  private askAddress = 0;
  private async learnAddress() {
    if (this.c.now() < this.askAddress || !this.env.SLACK_BOT_TOKEN) return;
    this.askAddress = this.c.now() + 60 * 60 * 1000;
    const said = await this.read("auth.test", {}).catch(() => null);
    if (!said?.ok || !URL.canParse(said.url)) return;
    pipeline.keep(this.c, "slack", new URL(said.url).origin);
    this.askAddress = Infinity;
  }

  private send: slack.Send = (method, body) => this.sendSlack(method, body, true);
  // Never substitute the configured slash command inside words a person is being asked to approve.
  private direct: slack.Send = (method, body) => this.sendSlack(method, body, false);
  private sendSlack = async (
    method: string,
    body: Record<string, unknown>,
    rename: boolean,
  ): ReturnType<slack.Send> => {
    if (!this.env.SLACK_BOT_TOKEN) return { ok: true, ts: `0.${Date.now()}` }; // not connected to Slack: nothing to show
    const url = new URL(`${this.slackApi}/${method}`),
      headers = { authorization: `Bearer ${this.env.SLACK_BOT_TOKEN}` };
    const signal = AbortSignal.timeout(15_000);
    if (method === "conversations.history" || method === "conversations.replies") {
      for (const [name, value] of Object.entries(body)) url.searchParams.set(name, String(value));
    }
    const res = await fetch(
      url,
      method.startsWith("conversations.")
        ? { headers, signal }
        : {
            method: "POST",
            headers: { ...headers, "content-type": "application/json; charset=utf-8" },
            body: rename ? slack.renamed(JSON.stringify(body), this.env.SLASH_COMMAND) : JSON.stringify(body),
            signal,
          },
    );
    const after = res.headers.get("Retry-After") ?? "0";
    const seconds = Number(after);
    const wait = Number.isFinite(seconds) ? Math.ceil(seconds * 1000) : Date.parse(after) - this.c.now();
    const retryAfterMs = Number.isFinite(wait) ? Math.max(0, wait) : 0;
    if (res.status === 429) return { ok: false, error: "ratelimited", retryAfterMs };
    if (res.status >= 500) throw new slack.FailedCall(method, `HTTP ${res.status}`, retryAfterMs);
    const reply = (await res.json()) as Awaited<ReturnType<slack.Send>>;
    if (typeof reply.ok !== "boolean") throw new Error(`${method}: no Slack response`);
    return { ...reply, retryAfterMs };
  };

  /** Ask Slack something: who is in a channel, what kind of person someone is. Not connected: nothing is learned. */
  private read: Read = (method, params) => this.readSlack(method, params, AbortSignal.timeout(15_000));

  private async readSlack(method: string, params: Record<string, string>, signal: AbortSignal) {
    if (!this.env.SLACK_BOT_TOKEN) return { ok: false, error: "not_connected" };
    signal.throwIfAborted();
    const res = await fetch(`${this.slackApi}/${method}`, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        authorization: `Bearer ${this.env.SLACK_BOT_TOKEN}`,
      },
      body: new URLSearchParams(params).toString(),
      signal,
    });
    return (await res.json()) as Record<string, any>;
  }

  async alarm(): Promise<void> {
    this.alarmAt = null;
    if (!this.setUp) return;
    tasks.tick(this.c, routing.reoffer, this.idleMs);
    this.ctx.storage.transactionSync(() => retention.sweep(this.c, this.retainMs, this.projectingThread));
    this.ctx.waitUntil(this.drainSlack());
    this.ctx.waitUntil(permissionMessage.settle(this.c, this.direct, this.questions));
    if (this.env.SLACK_BOT_TOKEN) this.ctx.waitUntil(waitingMessage.settle(this.c, this.direct));
    await this.finish(undefined);
  }

  /** Resolve when `key` changes or the time is up, whichever is first. */
  private wait(key: string, ms: number): Promise<void> {
    return new Promise((done) => {
      const set = this.waiting.get(key) ?? new Set();
      this.waiting.set(key, set);
      const wake = () => {
        clearTimeout(timer);
        set.delete(wake);
        if (!set.size && this.waiting.get(key) === set) this.waiting.delete(key);
        done();
      };
      const timer = setTimeout(wake, ms);
      set.add(wake);
    });
  }

  /** A tool call from a signed-in caller. `token` is the part of the bearer after the workspace. */
  /**
   * `session`: what a session's hook says it is, when it asks under its name (hook.ts). The name may have
   * gone to another session since; then the call is refused before it does anything, and after a wait too,
   * so that what arrives under a name is given to one session only.
   */
  async call(
    token: string,
    tool: string,
    args: unknown,
    version?: number,
    session?: string,
  ): Promise<Result<Record<string, unknown>>> {
    if (!this.setUp) return Hub.SIGNED_OUT;
    let who = await people.whoIs(this.c, token);
    if (!who) return Hub.SIGNED_OUT;
    const a = (args ?? {}) as { wait_s?: number; agent?: string; task_id?: string; ack?: number[] };
    const renamed = (person: string): Result<Record<string, unknown>> | null =>
      session && typeof a.agent === "string" && people.elsewhere(this.c, person, a.agent, session)
        ? {
            ok: false,
            error: "renamed",
            message: `The name ${a.agent.toLowerCase()} is another of your sessions' now. This session is given a name of its own when it next says it is here.`,
          }
        : null;
    const gone = renamed(who.person);
    if (gone) return gone;
    const was = people.agent(this.c, String(a.agent).toLowerCase());
    // Only the receiving hook knows which of the two concurrent reads made it
    // to the model. Keep the inbox warning until it acknowledges that item.
    let r = await api.call(this.c, who, tool, args, version, this.read);
    // The two tools that wait: for something in an inbox, or for a task to end or need a person.
    const ms = Math.min(MAX_WAIT_MS, Math.max(0, (a.wait_s ?? 0) * 1000));
    if (
      r.ok &&
      ms > 0 &&
      ((tool === "inbox" && (r.items as unknown[]).length === 0) || (tool === "wait_task" && !r.done))
    ) {
      await this.wait(tool === "inbox" ? `agent:${String(a.agent).toLowerCase()}` : `task:${a.task_id}`, ms);
      who = await people.whoIs(this.c, token);
      if (!who) return Hub.SIGNED_OUT;
      const since = renamed(who.person);
      if (since) return since;
      // Read again for the caller, who has said nothing since: this is not word from it (see `answering` in
      // routing.ts, which a host that stopped while its inbox waited would otherwise pass for a while).
      r = await api.call(this.c, who, tool, tool === "inbox" ? { ...a, ack: [] } : args, version, this.read, false);
    }
    if (r.ok && (tool === "declare" || tool === "task_token")) slack.heard(this.c, who.person);
    // An empty inbox, read by one that was here and that nobody calls: nothing has changed, so nothing is due sooner.
    // It is what an idle hub is asked all day.
    if (tool === "inbox" && r.ok && !(r.items as unknown[]).length && !a.ack?.length && was?.here && !was.woken)
      return r;
    return this.finish(r);
  }

  /**
   * A bell (BELL in the protocol): a line that rings when something arrives for an agent. The one thing that comes
   * here as a request, since only a request can carry a WebSocket.
   */
  async fetch(req: Request): Promise<Response> {
    const token = req.headers.get("authorization") ?? "",
      who = this.setUp ? await people.whoIs(this.c, token) : null;
    if (!who) return new Response(Hub.SIGNED_OUT.message, { status: REFUSED.signed_out });
    const as = api.actAs(this.c, who, new URL(req.url).searchParams.get("agent") ?? "");
    if (!as.ok) return new Response(as.message, { status: REFUSED.not_yours });
    const { 0: theirs, 1: ours } = new WebSocketPair();
    this.ctx.acceptWebSocket(ours, [`agent:${as.agent}`]);
    ours.serializeAttachment(await people.sha256(token));
    return this.finish(new Response(null, { status: 101, webSocket: theirs }));
  }

  private questions: permissionMessage.Messages = new Map();

  async permission(
    token: string,
    agent: string,
    session: string,
    id: string,
    o: { question?: string | undefined; end?: string | undefined; now?: boolean },
  ) {
    const { question, end } = o;
    const who = this.setUp ? await people.whoIs(this.c, token) : null;
    if (!who || who.taskId || !this.env.SLACK_BOT_TOKEN) return null;
    const { person } = who;
    const bring = () =>
      permissionMessage
        .open(this.c, this.direct, person, agent, session, id, question!, this.questions)
        .catch(() => false);
    if (end) {
      if (question && permissions.stands(this.c, person, session, id)) await bring();
      permissions.close(this.c, person, session, end, id);
      this.ctx.waitUntil(permissionMessage.settle(this.c, this.direct, this.questions));
      await this.schedule();
      return null;
    }
    if (!permissions.listed(this.c, person, agent, session)) return null;
    if (question) {
      const posting = bring();
      this.ctx.waitUntil(posting);
      await this.schedule();
      if (!(await posting)) return null;
      this.ctx.waitUntil(waitingMessage.settle(this.c, this.direct));
    }
    const row = permissions.heard(this.c, person, session, id, !!o.now);
    if (!row) return null;
    if (o.now) {
      await this.finish(undefined);
      return String(row.choice ?? "wait again");
    }
    if (!row.choice) await this.wait(permissions.waitKey(id), MAX_WAIT_MS);
    if (!(await people.whoIs(this.c, token)) || !permissions.listed(this.c, person, agent, session)) return null;
    const result = permissions.answer(this.c, person, session, id);
    return result ? String(result.choice ?? "wait") : null;
  }

  /** A person typed something in a session of theirs: whatever it waited for them with, they are there now. */
  async wrote(token: string, session: string): Promise<void> {
    const who = this.setUp ? await people.whoIs(this.c, token) : null;
    if (who && !who.taskId && waiting.end(this.c, who.person, session, "Answered in the session"))
      await this.finish(undefined);
  }

  /** The turn of a session ended, with a question to its person or with none. */
  async asks(token: string, agent: string, session: string, words?: string) {
    const who = this.setUp ? await people.whoIs(this.c, token) : null;
    if (!who) return Hub.SIGNED_OUT;
    if (who.taskId || !permissions.listed(this.c, who.person, agent, session))
      return { ok: false as const, error: "renamed" as const, message: "Declare this session again first." };
    if (words) waiting.begin(this.c, who.person, agent, { text: words }, { guessed: true });
    else waiting.met(this.c, who.person, agent, true);
    return this.finish({ ok: true as const });
  }

  async peers(token: string, agent: string, session: string, seen: string | undefined, version: number, turn: boolean) {
    const who = this.setUp ? await people.whoIs(this.c, token) : null;
    if (!who) return Hub.SIGNED_OUT;
    return peers(this.c, who, agent, session, seen, version, this.read, turn);
  }

  /** A session's hook says the session is here, or has ended, and is told its name (api.enter). */
  async enter(token: string, s: Parameters<typeof api.enter>[2], version?: number) {
    const who = this.setUp ? await people.whoIs(this.c, token) : null;
    if (!who) return Hub.SIGNED_OUT;
    const r = api.enter(this.c, who, s, version);
    if (!r.ok) return this.finish(r);
    slack.heard(this.c, who.person);
    if (s.card?.ended === true) {
      waiting.end(this.c, who.person, s.session, "The session has ended");
      permissions.close(this.c, who.person, s.session, "gone");
      this.ctx.waitUntil(permissionMessage.settle(this.c, this.direct, this.questions));
    }
    return this.finish({ ok: true as const, name: r.agent.name });
  }

  /** Where an agent is called to start it, set from a machine signed in as its person. Not a tool: the key must not pass through a model. */
  async setWake(token: string, agent: string, url: string | null, key: string | null) {
    const who = this.setUp ? await people.whoIs(this.c, token) : null;
    if (!who) return Hub.SIGNED_OUT;
    if (who.taskId)
      return {
        ok: false as const,
        error: "not_yours" as const,
        message: "A task's own token cannot set a wake address. Use your person's sign-in.",
      };
    const name = agent.toLowerCase();
    await directory.learnFor(this.c, this.read, who.person, name);
    if (!directory.visible(this.c, who.person, undefined, name).length) return wake.missing(name);
    return this.finish(wake.set(this.c, who.person, name, url, key));
  }
  /** A cloud machine says when the sign-in of a harness there (`of`) ends. Its person is told here, once for each `left`. */
  async signInEnds(token: string, agent: string, day: string, left: number, of: string) {
    const who = this.setUp ? await people.whoIs(this.c, token) : null;
    if (!who) return Hub.SIGNED_OUT;
    const name = agent.toLowerCase(),
      at = Date.parse(day);
    if (who.taskId || people.agent(this.c, name)?.owner !== who.person)
      return { ok: false as const, error: "not_yours" as const, message: `\`${name}\` is not a host of yours.` };
    if (
      !/^\d{4}-\d\d-\d\d$/.test(day) ||
      !Number.isFinite(at) ||
      !Number.isInteger(left) ||
      (of !== "claude" && of !== "codex")
    )
      return {
        ok: false as const,
        error: "invalid" as const,
        message: "Give the day, as 2027-01-27, and the days left, or of which harness it ended.",
      };
    await slack.signInEnds(this.c, this.send, who.person, name, day, left, of);
    return this.finish({ ok: true as const });
  }

  // What the Worker's own routes and the Slack side use. None of these is reachable with a token alone.
  /** For a code a person approved in Slack (index.ts): the command that approved it came to this object first. */
  async issue(person: string, label: string) {
    await this.begin();
    const token = await people.issue(this.c, person, label);
    people.stale(this.c, person);
    return this.finish(token);
  }
  /** No route of the Worker calls this: a person is seen where Slack speaks of them (slack.ts, channels.ts). */
  async sawPerson(id: string, name?: string) {
    await this.begin();
    people.sawPerson(this.c, id, name);
  }
  // For signing in through a browser (oauth.ts).
  /** Has this workspace ever been heard from in Slack? A browser sign-in is not taken for one that has not. */
  known() {
    return this.setUp && !!first(this.c, "SELECT 1 FROM people LIMIT 1");
  }
  async signedIn(token: string) {
    return this.setUp && (await people.whoIs(this.c, token)) !== null;
  }
  // The next three come only after `known` said yes (oauth.ts, pipeline.ts). One that came without it would be
  // refused and write nothing: null, which the caller answers as it does for a workspace that is not known.
  async browserSignIn(person: string, name: string | undefined, label: string) {
    if (!this.setUp) return null;
    people.sawPerson(this.c, person, name);
    const token = await people.issue(this.c, person, label, undefined, true);
    people.stale(this.c, person);
    return this.finish(token);
  }
  keepBrowser(person: string, hashes: string[]) {
    if (!this.setUp) return 0;
    const n = people.keepBrowser(this.c, person, hashes);
    if (n) people.stale(this.c, person);
    return this.finish(n);
  }
  // No route of the Worker calls these two: Slack's commands list and take back sign-ins (slack.ts).
  signIns(person: string) {
    return this.setUp ? people.signIns(this.c, person) : [];
  }
  revoke(person: string, label?: string) {
    if (!this.setUp) return 0;
    const n = people.revoke(this.c, person, label);
    people.stale(this.c, person);
    return this.finish(n);
  }

  // The pipeline page. A browser's secret reads it and does nothing else.
  webSignIn(person: string, name?: string) {
    if (!this.setUp) return null;
    return pipeline.signIn(this.c, person, name);
  }
  /** By the link of a button in Slack, which only its person sees (pipeline.entryFor). `here`: the browser is signed in
   * already, and the link is only used up. */
  async webEnter(secret: string, here: boolean) {
    const person = this.setUp ? await pipeline.useEntry(this.c, secret) : null;
    return person && !here ? pipeline.signIn(this.c, person) : null;
  }
  async webSignedIn(secret: string) {
    return this.setUp && (await pipeline.whoIs(this.c, secret)) !== null;
  }
  webSignOut(secret: string) {
    if (!this.setUp) return;
    return pipeline.signOut(this.c, secret);
  }
  /** The page for whoever this browser is, or null when it is not signed in. `workspace` is this object's own name. */
  async pipeline(workspace: string, secret: string, address: string): Promise<pipeline.Page | null> {
    const person = this.setUp ? await pipeline.whoIs(this.c, secret) : null;
    if (!person) return null;
    const url = new URL(address);
    return url.searchParams.get("view") === "settings"
      ? this.settings(person, workspace, url)
      : this.page(person, workspace, url.searchParams);
  }
  /** A page in the frame that all of them share. */
  private async framed(
    person: string,
    workspace: string,
    q: URLSearchParams,
    again: number,
    of: { title?: string; body?: string | undefined } = {},
  ): Promise<pipeline.Page> {
    return {
      body: pipeline.render(await this.board(person, workspace), q, {
        counts: mine.counts(this.c, person),
        runs: await this.runs(person, workspace),
        title: of.title,
        body: of.body,
      }),
      again,
      title: of.title ?? pipeline.titleOf(q.get("view") ?? ""),
    };
  }
  /** Whether they run this hub: an operator it names, or an admin of the Slack workspace. The menu goes by what Slack said
   * within the hour. The page itself asks. */
  private ran = new Map<string, { at: number; yes: boolean }>();
  private async runs(person: string, workspace: string, ask = false): Promise<boolean> {
    if (people.operators(this.env.OPERATORS, workspace).includes(person)) return true;
    const known = this.ran.get(person);
    if (!ask && known && this.c.now() - known.at < 60 * 60 * 1000) return known.yes;
    const yes = await isAdmin(this.read, workspace, person);
    this.ran.set(person, { at: this.c.now(), yes });
    return yes;
  }
  private async settings(person: string, workspace: string, url: URL): Promise<pipeline.Page> {
    const runs = await this.runs(person, workspace, true),
      operators = people.operators(this.env.OPERATORS, workspace).map((o) => people.nameOf(this.c, o));
    const body = runs
      ? await settings(this.env, url, { operators, model: this.c.own })
      : "<p>This is for those who run the hub: the operators of this Hypha, and admins of the Slack workspace.</p>";
    const page = await this.framed(person, workspace, url.searchParams, 0, { body });
    return runs ? page : { ...page, status: 403 };
  }
  private async page(
    person: string,
    workspace: string,
    q: URLSearchParams,
    wrong?: mine.Wrong,
  ): Promise<pipeline.Page> {
    if (q.get("view") === "form" || q.get("view") === pipeline.LINK) {
      const name = q.get("view") === pipeline.LINK ? pipeline.LINK : (q.get("open") ?? ""),
        about = name === "start" ? "" : (q.get("about") ?? "");
      if (parts.opens(name)) await this.learnForm(workspace, person, name, about);
      return this.formOf(
        person,
        workspace,
        name,
        parts.opens(name) ? forms.opens(this.c, person, name, about) : undefined,
      );
    }
    const view = q.get("view") ?? "",
      id = view === "task" ? (q.get("id") ?? "").toUpperCase() : undefined;
    if (id !== undefined) {
      await this.learnTask(person, id);
      const { title, body, live } = taskPage.render(this.c, person, workspace, id, wrong);
      return this.framed(person, workspace, q, live ? 30 : 0, { title, body });
    }
    if (mine.is(view) && this.c.own && own.on(this.c, person)) {
      // Times are shown by their clock, so the first page waits for it.
      if (!own.zone(this.c, person)) await this.freshOwn(person);
      else if (view !== "talk") this.ctx.waitUntil(this.freshOwn(person));
    }
    const talk = view === "talk" && this.c.own && own.on(this.c, person) ? await this.talk(person, q) : undefined;
    // What someone types is not loaded away.
    const again = !mine.is(view) || view === "bots" ? 30 : talk?.talk?.waits && !talk.before ? 3 : 0;
    return this.framed(person, workspace, q, again, {
      body: mine.is(view) ? mine.render(this.c, person, view, Number(q.get("page")) || 1, wrong, talk) : undefined,
    });
  }
  /** One of the forms that Slack opens too (forms.ts), as a page. */
  private async formOf(
    person: string,
    workspace: string,
    name: string,
    view: formPage.View | undefined,
    o?: Parameters<typeof formPage.render>[4],
  ): Promise<pipeline.Page> {
    const named = view && JSON.parse(slack.renamed(JSON.stringify(view), this.env.SLASH_COMMAND));
    const form = formPage.render(this.c, person, name, named, o);
    return this.framed(person, workspace, new URLSearchParams({ view: "form" }), 0, form);
  }
  /** Whether someone sees a task can depend on who is in its channel. */
  private async learnTask(person: string, id: string) {
    const task = tasks.get(this.c, id);
    if (task) await pipeline.learnVisibility(this.c, this.read, person, task);
  }
  private async talk(person: string, q: URLSearchParams): Promise<mine.Said> {
    const words = (q.get("q") ?? "").trim().slice(0, 200),
      at = Number(q.get("before")),
      one = Number(q.get("entry")),
      asked = {
        words,
        ...(Number.isSafeInteger(at) && at > 0 && { before: at }),
        ...(Number.isSafeInteger(one) && one > 0 && { entry: one }),
      };
    // Just cleared, it starts again, and the first call can still find it stopping.
    for (let i = 0; i < 2; i++)
      try {
        return { talk: await this.bot(person).talk(asked), ...asked };
      } catch (e) {
        console.error("own talk", String(e));
        await new Promise((r) => setTimeout(r, 300));
      }
    return { talk: null, ...asked };
  }
  /** Something pressed on that person's own pages. Done when this returns, so that the page can show it. */
  async fromPage(
    workspace: string,
    secret: string,
    sent: mine.Sent,
  ): Promise<{ view?: string; page?: pipeline.Page; ok?: true } | null> {
    const person = this.setUp ? await pipeline.whoIs(this.c, secret) : null;
    if (!person) return null;
    const task = taskPage.about(sent);
    if (task !== null) {
      await this.learnTask(person, task);
      const words = this.ctx.storage.transactionSync(() => {
        people.sawPerson(this.c, person);
        return taskPage.act(this.c, person, sent);
      });
      await this.finish(undefined);
      return words
        ? { page: await this.page(person, workspace, new URLSearchParams({ view: "task", id: task }), { words, sent }) }
        : { view: `task&id=${encodeURIComponent(task)}` };
    }
    const form = formPage.read(sent);
    if (form) {
      const { name, pick, at } = form;
      await this.learnForm(workspace, person, pick ?? at.callback_id!, at.private_metadata, at);
      const now = formPage.again(this.c, person, at);
      if (pick) return { page: await this.formOf(person, workspace, name, now, { at }), ok: true };
      const wrong = formPage.stray(now, at);
      const reply = wrong
        ? ({ response_action: "errors", errors: wrong } as const)
        : await this.slackForm(person, at, workspace);
      if (reply?.response_action === "errors")
        return { page: await this.formOf(person, workspace, name, now, { at, wrong: reply.errors }) };
      return reply ? { page: await this.formOf(person, workspace, name, reply.view), ok: true } : { view: "board" };
    }
    const r = mine.pressed(this.c, person, sent);
    if (!r) return { view: "routines" };
    const again = async (wrong: mine.Wrong) => ({
      page: await this.page(person, workspace, new URLSearchParams({ view: r.view }), wrong),
    });
    if (r.wrong) return again(r.wrong);
    try {
      if (r.act) {
        const { act } = r;
        this.ctx.storage.transactionSync(() => {
          people.sawPerson(this.c, person);
          slack.onAction(this.c, act);
        });
      }
      if (r.does) await this.toOwn(r.does, `web:${crypto.randomUUID()}`);
      if (r.say) await this.bot(person).write(r.say.id, r.say.words, await this.zone(person).catch(() => undefined));
      if (r.turn && this.c.own) {
        own.turn(this.c, person, r.turn);
        people.stale(this.c, person);
      }
    } catch (e) {
      console.error("own page", String(e));
      return again({ words: "That did not go through. Try it again in a moment.", sent });
    }
    await this.finish(undefined);
    return { view: r.view };
  }
  private async board(person: string, workspace: string) {
    // Who is in the channels this work was opened in, as Slack says now. Kept briefly; not learned counts as not in.
    await directory.learnChannels(this.c, this.read, pipeline.channelsInView(this.c), undefined, 20);
    await directory.learn(this.c, this.read);
    return pipeline.board(this.c, person, workspace);
  }
  /** No route of the Worker calls this: a task is opened by a tool call or from Slack. */
  async createTask(a: tasks.NewTask) {
    await this.begin();
    return this.finish(routing.open(this.c, a));
  }

  // From Slack, after the Worker has checked the signature.
  async slackEvent(envelope: SlackEvent, wait = true, address?: string) {
    if (!envelope.event_id) return;
    await this.begin();
    if (address) pipeline.keep(this.c, "address", address);
    await this.acceptSlack(`event:${envelope.event_id}`, { event: envelope });
    const work = this.drainSlack();
    if (wait) await work;
    else this.ctx.waitUntil(work);
  }

  /** What a form's lists depend on, as far as Slack says it in time. */
  private learnForm(
    workspace: string,
    user: string,
    action: string,
    about?: string,
    sent?: forms.Shown,
    others?: string[],
  ) {
    const signal = AbortSignal.timeout(1_200);
    const read: Read = (method, params) => this.readSlack(method, params, signal);
    return forms
      .learn(this.c, read, workspace, user, action, about, sent, others)
      .catch((e) => console.error("form", String(e)));
  }
  /** What Slack called each open form after our last change to it. */
  private hashes = new Map<string, string>();
  /** Open a form, or put it in place of the one that is open. Answers Slack's error, and nothing when it took the form. */
  private async showForm(
    view: object,
    at: { trigger_id: string } | { view_id: string; hash?: string | undefined },
    ms = 3_000,
  ) {
    const { hash, ...to } = { hash: undefined, ...at },
      params = { ...to, ...(hash && { hash }), view: slack.renamed(JSON.stringify(view), this.env.SLASH_COMMAND) };
    try {
      const r = await this.readSlack("view_id" in at ? "views.update" : "views.open", params, AbortSignal.timeout(ms));
      if (!r.ok) console.error("form", String(r.error));
      const now = (r.view as { id?: string; hash?: string } | undefined) ?? {};
      if (r.ok && now.id && now.hash) {
        this.hashes.delete(now.id);
        this.hashes.set(now.id, now.hash);
        // Slack does not say when a form is closed.
        if (this.hashes.size > 200) this.hashes.delete(this.hashes.keys().next().value!);
      }
      return r.ok ? undefined : String(r.error);
    } catch (e) {
      console.error("form", String(e));
      return "unanswered";
    }
  }

  /** Presses inside one open form, one after another. Each carries all that stands in the form, so only the last counts,
   * and sending the form is one of them: what was still to change in it no longer matters. */
  private pressed = new Map<string, { last: object; before: Promise<void> }>();
  private inTurn(id: string, change: (last: () => boolean) => Promise<void> = async () => {}): Promise<void> {
    const mine = {},
      last = () => this.pressed.get(id)?.last === mine,
      before = this.pressed.get(id)?.before ?? Promise.resolve();
    const done = before
      .then(() => (last() ? change(last) : undefined))
      .catch((e) => console.error("form", String(e)))
      .then(() => {
        if (last()) this.pressed.delete(id);
      });
    this.pressed.set(id, { last: mine, before: done });
    return done;
  }

  async slackAction(payload: SlackAction, delivery: string, workspace = "") {
    await this.begin();
    // A form has to be opened within three seconds of the press, so it does not wait its turn.
    const [a] = payload.actions ?? [],
      user = payload.user?.id,
      action = a?.action_id ?? "";
    if (action.startsWith("permission-")) {
      const at = payload.container;
      const channel = at?.channel_id;
      if (!user || at?.type !== "message" || !channel || !/^D[A-Z0-9]+$/.test(channel)) return;
      if (
        !permissions.choose(
          this.c,
          user,
          channel,
          at.message_ts ?? "",
          a?.value ?? "",
          action.slice("permission-".length),
        )
      ) {
        this.ctx.waitUntil(
          this.direct("chat.postEphemeral", { channel, user, text: "That button is no longer active." }).catch(
            () => null,
          ),
        );
      }
      return;
    }
    if (user && forms.isForm(action)) {
      const at = payload.view;
      const form = async () => {
        await this.learnForm(workspace, user, action, at?.private_metadata || a?.value);
        return forms.opens(this.c, user, action, a?.value ?? "", at);
      };
      const open = async () => {
        const view = await form();
        if (view) await this.showForm(view, { trigger_id: payload.trigger_id ?? "" });
      };
      const change = async (id: string, last: () => boolean) => {
        const view = await form();
        if (!view || !last() || forms.done(this.c, id)) return;
        // Slack refuses this when the form is no longer the one that was pressed in. After an earlier change of ours it
        // still has to be made, to the form as that left it. After the form was sent it must not be: it would take the
        // place of the result. So it always says which form it is for.
        const error = await this.showForm(view, { view_id: id, hash: at?.hash });
        const now = this.hashes.get(id);
        if (error === "hash_conflict" && now && now !== at?.hash && last())
          await this.showForm(view, { view_id: id, hash: now });
      };
      this.ctx.waitUntil(at?.id ? this.inTurn(at.id, (last) => change(at.id!, last)) : open());
      return;
    }
    await this.acceptSlack(`action:${delivery}`, { action: payload });
    const list = action === "signin-drop" ? payload.view?.id : undefined;
    this.ctx.waitUntil(
      this.drainSlack().then(async () => {
        if (user && list) await this.showForm(forms.opens(this.c, user, "signins", "")!, { view_id: list });
      }),
    );
  }

  /** "Hand to Hypha" in a message's own menu: the form to start work opens with what the message says. */
  async slackMessage(user: string, channel: string, message: forms.Message, trigger_id: string, workspace = "") {
    await this.begin();
    const open = async () => {
      await this.learnForm(workspace, user, "start", channel, undefined, forms.named(message));
      await this.showForm(forms.hand(this.c, user, channel, message), { trigger_id });
    };
    this.ctx.waitUntil(open());
  }

  /** Answer Slack here. Only the work of saving a valid routine waits its turn in the inbox. */
  async slackForm(user: string, view: forms.Shown, workspace = "") {
    await this.begin();
    if (view.id) this.ctx.waitUntil(this.inTurn(view.id));
    if (view.callback_id === "routine" || view.callback_id === "note") {
      const save = (view.callback_id === "note" ? forms.submittedNote : forms.submittedRoutine)(this.c, user, view);
      if ("response_action" in save) return save;
      await this.acceptSlack(`${view.callback_id}:${view.id ?? crypto.randomUUID()}`, { person: user, save });
      this.ctx.waitUntil(this.drainSlack());
      return null;
    }
    if (view.callback_id === "link") {
      const r = await this.env.LINKS.getByName("links").approve(forms.codeOf(view), workspace, user);
      this.ctx.storage.transactionSync(() => {
        people.sawPerson(this.c, user);
        people.stale(this.c, user);
      });
      return this.finish(forms.linked(r));
    }
    if (view.callback_id === "bot" || view.callback_id?.startsWith("bot-")) {
      const reply = this.ctx.storage.transactionSync(() => {
        people.sawPerson(this.c, user);
        return forms.sentBot(this.c, user, view);
      });
      people.stale(this.c, user);
      return this.finish(JSON.parse(slack.renamed(JSON.stringify(reply), this.env.SLASH_COMMAND)) as forms.Reply);
    }
    await this.learnForm(workspace, user, view.callback_id ?? "", view.private_metadata, view);
    const reply = this.ctx.storage.transactionSync(() => {
      people.sawPerson(this.c, user);
      return forms.sent(this.c, user, view);
    });
    const renamed = JSON.parse(slack.renamed(JSON.stringify(reply), this.env.SLASH_COMMAND)) as forms.Reply;
    return this.finish(renamed);
  }

  /** `workspace` is this object's own name. */
  async slackCommand(
    user: string,
    text: string,
    channel = "",
    workspace = "",
    delivery?: string,
    address?: string,
    app?: string,
  ) {
    await this.begin();
    // On a new hub a command can come before the first event, which is what keeps the address right after that.
    if (address && !pipeline.hubAddress(this.c)) pipeline.keep(this.c, "address", address);
    if (app) pipeline.keep(this.c, "app", app);
    // Commands return a result in the original response. Leave time for the trip back to Slack.
    const signal = AbortSignal.timeout(1250);
    await slack.beforeCommand(this.c, (method, params) => this.readSlack(method, params, signal), user, text, channel);
    const operators = people.operators(this.env.OPERATORS, workspace);
    const had = own.all(this.c);
    const result = this.ctx.storage.transactionSync(() =>
      slack.onCommand(this.c, user, text, channel, operators, delivery),
    );
    // Taken off the list, or its person's sign-ins were all taken back: it forgets everything.
    for (const person of had.filter((p) => !own.on(this.c, p))) this.ctx.waitUntil(this.bot(person).clear(false));
    const hub = result.menu || result.pipeline ? await pipeline.entryFor(this.c, user, workspace) : null;
    if (result.pipeline && hub) result.text = `<${hub()}|Open the hub>. It shows what you may see and do.`;
    // The command is answered within Slack's three seconds: in words, when the menu has not opened by then.
    if (
      result.menu &&
      delivery &&
      !(await this.showForm(forms.menu(channel, result.menu, hub, this.home()), { trigger_id: delivery }, 1_000))
    )
      result.text = "";
    return this.finish(result);
  }

  private async acceptSlack(id: string, input: SlackInput): Promise<void> {
    const at = this.c.now();
    this.c.sql.exec("DELETE FROM slack_inbox WHERE id = ? AND input IS NULL AND at < ?", id, at - retention.DAY_MS);
    this.c.sql.exec(
      "INSERT OR IGNORE INTO slack_inbox (id, input, at, retry_at) VALUES (?, ?, ?, ?)",
      id,
      JSON.stringify(input),
      at,
      at,
    );
    await this.schedule();
  }

  private drainingSlack: Promise<void> | null = null;
  private drainSlack(): Promise<void> {
    if (this.drainingSlack) return this.drainingSlack;
    return (this.drainingSlack = (async () => {
      try {
        for (;;) {
          const row = first(
            this.c,
            "SELECT id, input FROM slack_inbox WHERE input IS NOT NULL AND retry_at <= ? ORDER BY rowid LIMIT 1",
            this.c.now(),
          );
          if (!row) break;
          await this.applySlack(row.id as string, row.input as string).catch((e) =>
            console.error("slack inbox", String(e)),
          );
        }
      } finally {
        // Let the caller install the running promise even when the inbox was already empty.
        await Promise.resolve();
        this.drainingSlack = null;
        await this.schedule();
      }
    })());
  }

  private async applySlack(id: string, payload: string): Promise<void> {
    this.c.sql.exec("UPDATE slack_inbox SET retry_at = ? WHERE id = ?", this.c.now() + INGRESS_RETRY_MS, id);
    await this.schedule();
    const input = JSON.parse(payload) as SlackInput;
    if ("event" in input) {
      const signal = AbortSignal.timeout(15_000);
      await slack
        .before(this.c, (method, params) => this.readSlack(method, params, signal), input.event)
        .catch((e) => console.error("slack read", String(e))); // not learned: counts as no
    }
    if ("action" in input) {
      const signal = AbortSignal.timeout(15_000);
      await slack
        .beforeAction(this.c, (method, params) => this.readSlack(method, params, signal), input.action)
        .catch((e) => console.error("slack read", String(e))); // not learned: counts as no
    }
    await this.toOwn(input, id);
    this.ctx.storage.transactionSync(() => {
      if ("event" in input) slack.onEvent(this.c, input.event);
      else if ("action" in input) slack.onAction(this.c, input.action);
      this.c.sql.exec("UPDATE slack_inbox SET input = NULL, at = ? WHERE id = ?", this.c.now(), id);
    });
    // Pick up its lists from before the upgrade, or a missed update, without holding up Home.
    if (
      "event" in input &&
      input.event.event?.type === "app_home_opened" &&
      input.event.event.tab !== "messages" &&
      this.c.own
    ) {
      const person = String(input.event.event.user);
      if (own.on(this.c, person)) this.ctx.waitUntil(this.freshOwn(person));
    }
    return this.finish(undefined);
  }
}
