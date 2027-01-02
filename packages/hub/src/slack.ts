// Slack is the window people look through. Two directions, both here:
//  out: what happened to a task is shown in its thread, from the event log, in order, each event once;
//  in:  what a person says to Hypha (a mention, a reply in a task's thread, a command, a button) becomes a
//       call on the core. Agents never read Slack; they get inbox items.
import { renamed } from "@hypha/protocol/slack-manifest";
import { createHash } from "node:crypto";
import { HARNESS_PRODUCTS, hex, isTerminal, nameOf, type Actor, type Task, type TaskEvent } from "@hypha/protocol";
import * as cards from "./card";
import { press } from "./card";
import * as channels from "./channels";
import { first, rows, type Ctx, type Row } from "./db";
import { cut, richText, escape, typed, when } from "./slack-text";
import * as bots from "./bots";
import * as changes from "./changes";
import { begin, byName, OPEN_HUB } from "./forms";
import * as handoffs from "./handoffs";
import * as conversations from "./conversations";
import * as directory from "./directory";
import * as leads from "./leads";
import * as markdown from "./markdown";
import * as messages from "./messages";
import * as own from "./own";
import * as people from "./people";
import * as pipeline from "./pipeline";
import { seen } from "./retention";
import * as pools from "./pools";
import { older, RELEASE, said as releaseSaid, shown } from "./release";
import * as routing from "./routing";
import * as tasks from "./tasks";
import * as usage from "./usage";
import * as waits from "./waiting";
import * as waitingAnswer from "./waiting-answer";
import * as wake from "./wake";

export { renamed };
/** The same for all that is sent, but for what stands in a box to the letter: a command someone is asked to allow. */
export const outgoing = (x: unknown, command?: string): unknown =>
  typeof x === "string"
    ? renamed(x, command)
    : Array.isArray(x)
      ? x.map((y) => outgoing(y, command))
      : x && typeof x === "object" && (x as Record<string, unknown>).type !== "rich_text_preformatted"
        ? Object.fromEntries(Object.entries(x).map(([k, y]) => [k, outgoing(y, command)]))
        : x;

type SlackReply = {
  ok: boolean;
  ts?: string;
  channel?: string;
  error?: string;
  retryAfterMs?: number;
  messages?: { ts?: string; metadata?: { event_type?: string; event_payload?: { delivery_id?: string } } }[];
  has_more?: boolean;
  response_metadata?: { next_cursor?: string };
};

/** Call a Slack Web API method. A refusal is a reply; an interrupted call throws. */
export type Send = (method: string, body: Record<string, unknown>) => Promise<SlackReply>;

export class FailedCall extends Error {
  constructor(
    method: string,
    reason: string,
    readonly retryAfterMs = 0,
  ) {
    super(`${method}: ${reason}`);
  }
}

class Refused extends FailedCall {
  constructor(
    method: string,
    readonly code: string,
    retryAfterMs?: number,
  ) {
    super(method, code, retryAfterMs);
  }
}

async function call(send: Send, method: string, body: Record<string, unknown>): Promise<SlackReply> {
  const reply = await send(method, body);
  if (!reply.ok) throw new Refused(method, reply.error ?? "refused", reply.retryAfterMs);
  return reply;
}

const who = (c: Ctx, a: Actor) =>
  a.startsWith("person:")
    ? `<@${a.slice(7)}>`
    : a.startsWith("agent:") && !own.is(c, a.slice(6))
      ? `\`${a.slice(6)}\``
      : "Hypha";
const STATE_WORDS: Record<Task["state"], string> = {
  submitted: "waiting to be taken",
  working: "being worked on",
  "input-required": "waiting for an answer",
  "auth-required": "waiting for approval",
  completed: "done",
  failed: "failed",
  canceled: "stopped",
  rejected: "declined",
};

/** What a task's state is called. One held back for other tasks says which: nobody has been offered it yet. */
export const stateWords = (c: Ctx, t: Task) =>
  t.stopBy !== null && !isTerminal(t.state)
    ? "stopping"
    : t.waiting && t.state === "submitted"
      ? `waiting for ${tasks.listed(tasks.waitsFor(c, t))}`
      : STATE_WORDS[t.state];
const are = (ids: unknown[]) => (ids.length === 1 ? "is" : "are");

/** The release a host says it runs, after what kind of agent it is: ` 0.11.1`. Nothing when it names none. */
const runs = (a: people.Agent): string => {
  const release = a.kind === "host" ? shown(a.card) : "";
  return release && ` ${release}`;
};

const preview = (c: Ctx, t: Task, length: number) => escape(handoffs.about(c, t).slice(0, length));

/** Something said on Home, with a page in the browser beside it. */
const page = (text: string, label: string, url: string, action = "open") => ({
  type: "section",
  text: { type: "mrkdwn", text },
  accessory: { type: "button", text: { type: "plain_text", text: label }, action_id: action, url },
});
/** A host's settings are on its own page, which only that computer can open: Home leads there, and can't show them itself. */
const settings = (hosts: people.Agent[]) => {
  const { url, others } = people.settingsOf(hosts);
  return page(
    `*Settings.* Each host keeps its own: projects, harnesses, secrets, updates, and setting up a cloud host. This opens the settings of the computer you are on.${others
      .slice(0, HOME_LIST)
      .map((o) => ` On \`${o.name}\` they are at ${o.url}.`)
      .join("")}`,
    "Open settings",
    url,
  );
};
/** Slack itself asks "sure?" before it tells the hub of such a press. */
const sure = (title: string, what: string, yes: string, no: string) => {
  const plain = (text: string) => ({ type: "plain_text", text });
  return { confirm: { title: plain(title), text: plain(what), confirm: plain(yes), deny: plain(no), style: "danger" } };
};
const stopButton = (t: Task) => ({
  ...press("Stop", "stop", t.id, "danger"),
  ...sure(
    `Stop ${t.id}?`,
    "Its agent gets a minute to wrap up. Every task opened under it stops too.",
    "Stop it",
    "Leave it running",
  ),
});
/** The question a task asks, in the frame that every question has. `about` names the task and the question. */
function question(
  title: string,
  where: string,
  about: string,
  q: { ask: string; literal: boolean; choices: string[]; yesNo: boolean; above?: string },
  words?: string,
): cards.Block {
  const buttons = q.yesNo
    ? [press("Approve", "approve", about, "primary"), press("Decline", "decline", about, "danger")]
    : [
        ...q.choices.map((text, i) => press(text, `choose-${i}`, `${about} ${i}`)),
        ...(words ? [press(q.choices.length ? "Answer in words…" : "Answer…", "answer", about)] : []),
      ];
  return cards.frame(title, where, [
    ...(q.above ? richText([q.above]) : []),
    ...(q.literal ? richText([q.ask]) : [cards.rich(markdown.slack(q.ask))]),
    ...(buttons.length ? [{ type: "actions", elements: buttons }] : []),
    ...(words ? [cards.note(words)] : []),
  ]);
}
const stoppable = (t: Task) => !isTerminal(t.state) && t.stopBy === null;

/** A task's pull request, when its result names one of its own project: as its lead says it, or its host. */
export function pullRequest(t: Task): string | undefined {
  const url = t.result?.match(/^\**(?:PR|Pull request):\**\s*(https:\/\/[^\s<>|]+)/im)?.[1],
    repo = url?.match(
      /^(https:\/\/[^/]+\/.+?)\/(?:-\/)?(?:pull|pulls|merge_requests|pull-requests|pullrequest)\/\d+$/,
    )?.[1];
  return t.project && repo && nameOf(repo).toLowerCase() === t.project.toLowerCase() ? url : undefined;
}
/** What can be done with finished work, under its result. */
function finishedButtons(t: Task): Record<string, unknown>[] {
  if (!changes.changeable(t)) return [];
  const url = pullRequest(t);
  return [
    {
      type: "actions",
      elements: [
        ...(url
          ? [{ type: "button", text: { type: "plain_text", text: "Open pull request" }, action_id: "open", url }]
          : []),
        press("Ask for changes…", "change", t.id),
      ],
    },
  ];
}

/** `source`: the message in Slack the work was started from, as a link. */
function card(c: Ctx, t: Task, source = ""): Record<string, unknown>[] {
  // Reserve two of the fifty blocks for the context and the button. The task itself always keeps the full ask.
  const body = t.checkpoint
    ? richText([`${t.id} · ${stateWords(c, t)}`, ...handoffs.movedWork(c, t)]).slice(0, 48)
    : [
        {
          type: "section",
          text: { type: "mrkdwn", text: `*${t.id}* · ${stateWords(c, t)}\n${cut(escape(t.ask), 2800)}` },
        },
      ];
  // Changes asked for to finished work are at work in its thread: the card says so, and stops that.
  const now = tasks.current(c, t.id) ?? t;
  const changing = now.id === t.id ? "" : ` · changes in *${now.id}*: ${stateWords(c, now)}`;
  return [
    ...body,
    {
      type: "context",
      elements: [
        {
          type: "mrkdwn",
          text: `Opened by ${who(c, t.createdBy)}${t.lease ? ` · held by \`${t.lease.holder}\`` : t.assignee ? ` · ${t.state === "completed" || t.state === "failed" ? "run by" : t.waiting ? "for" : "offered to"} \`${t.assignee}\`` : ""}${t.project ? ` · ${t.project}` : ""}${source && ` · from <${source}|a message>`}${changing}`,
        },
      ],
    },
    ...(stoppable(now) ? [{ type: "actions", elements: [stopButton(now)] }] : []),
  ];
}

/**
 * A line that carries text an agent wrote. Agents write Markdown, which Slack's own text marks are not
 * (`**bold**` would show its stars), so the text goes in a markdown block and Slack shows it as written.
 * All such blocks of one message may hold 12,000 characters together.
 */
function said(
  lead: string,
  body: string,
  max = 2900,
  literal = false,
): { text: string; blocks?: Record<string, unknown>[] } {
  const text = body.slice(0, max);
  return text.trim()
    ? {
        text: `${lead} ${literal ? escape(text) : text}`,
        blocks: [
          { type: "section", text: { type: "mrkdwn", text: lead } },
          ...(literal ? richText([text]) : [{ type: "markdown", text }]),
        ],
      }
    : { text: lead };
}

/** What one event looks like in the thread, or null when it is not shown. */
function line(c: Ctx, e: TaskEvent, t: Task): { text: string; blocks?: Record<string, unknown>[] } | null {
  const d = e.data as Record<string, any>,
    child = t.id !== t.contextId,
    sub = child ? `*${t.id}* ` : "";
  // A button answers the question it stands under and no later one: its value names that question.
  const about = `${t.id} ${e.id}`;
  // Slack tells people of a thread only when it names them. This names whoever has to act, and nobody else.
  const whose = routing.asker(c, t).person,
    you = whose ? `<@${whose}> ` : "";
  switch (e.type) {
    // A first task has its card. One opened under it gets a line, which says what it is held back for, if anything.
    case "created":
      if (t.follows) return said(`${sub}${who(c, e.actor)} asks for changes to ${t.follows[0]}:`, t.ask, 2800, true);
      return child
        ? said(
            `${sub}opened by ${who(c, e.actor)}${t.assignee ? ` for \`${t.assignee}\`` : ""}${Array.isArray(d.waits) && d.waits.length ? `, to be offered once ${tasks.listed(d.waits)} ${are(d.waits)} completed` : ""}:`,
            t.ask,
            2800,
          )
        : null;
    case "released": {
      const after: string[] = Array.isArray(d.after) ? d.after : [];
      return {
        text: `${sub}${tasks.listed(after)} ${are(after)} completed: ${d.gate ? `this is offered to \`${d.gate}\` once its owner has said yes` : d.assignee ? `offered to \`${d.assignee}\`` : "this can be taken now"}.`,
      };
    }
    case "claimed":
      return {
        text: `${sub}${who(c, e.actor)} ${d.resume ? "picked this up where it was left" : t.follows ? "picked this up again" : "took this"}.`,
      };
    case "post":
      return d.kind === "usage" ? null : said(`${sub}${who(c, e.actor)}:`, String(d.text), 2900, !!t.checkpoint);
    case "message":
      return said(`${sub}${who(c, e.actor)} to \`${d.to}\`:`, String(d.text), 2900, !!t.checkpoint);
    case "asked": {
      const choices: string[] = d.choices ?? [],
        way = choices.length
          ? "Press one, or answer in your own words here in the thread."
          : "Or reply in this thread.";
      const lead = `${you}${sub}${who(c, e.actor)} ${d.approval ? "needs a yes or no" : "asks"}:`,
        ask = String(d.question);
      return {
        text: `${lead} ${t.checkpoint ? escape(ask) : ask}`,
        blocks: [
          { type: "section", text: { type: "mrkdwn", text: lead } },
          question(
            d.approval ? `${t.id} needs a yes or no` : `${t.id} needs your answer`,
            t.project ?? "",
            about,
            { ask, choices, literal: !!t.checkpoint || !!d.approval, yesNo: !!d.approval },
            d.approval ? undefined : way,
          ),
        ],
      };
    }
    // Whether work may run on someone's host is that person's to say: a button, or "approve" or "decline" typed here.
    case "gate_asked": {
      const text = `${sub}${d.question}`,
        ask = handoffs.about(c, t).slice(0, 1500);
      return {
        text,
        blocks: [
          { type: "section", text: { type: "mrkdwn", text } },
          question(`${t.id} needs a yes or no`, t.project ?? "", about, {
            ask,
            choices: [],
            literal: true,
            yesNo: true,
          }),
        ],
      };
    }
    case "gate_answered":
      return {
        text:
          Array.isArray(d.waits) && d.waits.length
            ? `${sub}${who(c, e.actor)} said yes. It is offered to \`${d.host}\` once ${tasks.listed(d.waits)} ${are(d.waits)} completed.`
            : `${sub}${who(c, e.actor)} said yes. Offered to \`${d.host}\`.`,
      };
    case "gate_not_yours":
      return {
        text: `${sub}Only ${d.owner ? `<@${d.owner}>` : "the host's owner"} can decide whether this runs on \`${d.host}\`.`,
      };
    case "routed":
      return { text: `${sub}Offered to \`${d.host}\` (${d.why}).` };
    case "passed":
      return {
        text: `${sub}\`${d.from}\` will not take this: ${String(d.reason).slice(0, 1500)}\nOffered to \`${d.to}\` (${d.why}).`,
      };
    // An answer typed in the thread is already there to read.
    case "answered":
      return d.inThread
        ? null
        : { text: `${sub}${who(c, e.actor)} answered: ${escape(String(d.text).slice(0, 2900))}` };
    case "stop_requested":
      return {
        text: `${sub}${who(c, e.actor)} asked for this to stop${e.actor === "hub" && d.why ? `: ${String(d.why).slice(0, 1500)}` : "."} The holder has a minute to report.`,
      };
    case "lease_expired":
      return { text: `${sub}\`${d.holder}\` went away. This is offered again.` };
    case "returned":
      return { text: `${sub}${who(c, e.actor)} is back, and goes on with this where it was.` };
    case "breaker_tripped":
      return {
        text: `This thread is paused: its agents sent ${d.count} messages in ten minutes. \`/hypha go ${t.id}\` lets them continue.`,
      };
    case "breaker_reset":
      return { text: `${who(c, e.actor)} let this thread continue.` };
    case "completed":
    case "failed":
    case "canceled":
    case "rejected": {
      // Whoever asked for the work is told that it is over, unless they ended it. A holder reports a stop that
      // someone else asked for, so who asked is looked up.
      const stop =
        e.type === "canceled" &&
        first(
          c,
          "SELECT actor FROM events WHERE task_id = ? AND type = 'stop_requested' AND id < ? ORDER BY id DESC LIMIT 1",
          t.id,
          e.id,
        );
      const news =
        !t.parentId &&
        (t.createdBy.startsWith("person:") || own.left(c, t.createdBy)) &&
        (stop ? stop.actor : e.actor) !== t.createdBy;
      // The hub's own reasons may name them already.
      const named =
        e.actor === "hub" &&
        String(d.result ?? "")
          .slice(0, 2900)
          .includes(you.trim());
      const lead = `${news && !named ? you : ""}${sub}${STATE_WORDS[e.type]}`;
      // "Stopped by" says it all. Without a holder the person ended the task; a host puts "Stopped:" before the reason.
      const by = e.type === "canceled" ? (stop ? stop.actor : e.actor) : "";
      const over = String(d.result ?? "")
        .replace(/^Stopped: /, "")
        .match(/^(Stopped|Cancelled) by <@([UW][A-Z0-9]+)>\.\s*([\s\S]*)$/);
      if (over && by === `person:${over[2]}`) {
        const ended = `${news ? you : ""}${sub}${over[1]} by <@${over[2]}>.`;
        return over[3] ? said(ended, over[3], t.checkpoint ? 12000 : 11_000, !!t.checkpoint) : { text: ended };
      }
      // The hub's own reasons are short and name people the way Slack does. A result is an agent's, and may be long.
      if (e.actor === "hub") return { text: `${lead}: ${String(d.result ?? "").slice(0, 2900)}` };
      const end = said(
        `${lead} (${who(c, e.actor)}):`,
        String(d.result ?? ""),
        t.checkpoint ? 12000 : 11_000,
        !!t.checkpoint,
      );
      const buttons = finishedButtons(t);
      if (!buttons.length) return end;
      const shown = end.blocks ?? [{ type: "section", text: { type: "mrkdwn", text: end.text } }];
      return { ...end, blocks: [...shown, ...buttons] };
    }
    default:
      return null;
  }
}

/** `exact`: words that someone decides on or decided with, to be shown to the letter. */
type Told = { at: number; lead: string; body: string; exact?: true };
/** What happened to a task, for its page on the hub: each line as in the thread, and apart from it what was said. */
export function told(c: Ctx, t: Task): Told[] {
  const marks = (s: string) => s.replace(/(^|\s)\*(T-\d+)\*/g, "$1**$2**");
  return tasks.events(c, t.id).flatMap((e) => {
    const d = e.data as Record<string, any>,
      by = who(c, e.actor),
      at = e.at;
    if (e.type === "created") return [{ at, lead: `Opened by ${by}.`, body: "" }];
    if (e.type === "answered") return [{ at, lead: `${by} answered:`, body: String(d.text), exact: true }];
    if (e.type === "asked")
      return [
        { at, lead: `${by} ${d.approval ? "needs a yes or no" : "asks"}:`, body: String(d.question), exact: true },
      ];
    const shown = line(c, e, t);
    if (!shown) return [];
    // What an agent wrote stands in blocks of its own under a line that says who did. A result has its own place.
    // A message in Slack holds only so much of it, so the words come from what was recorded.
    const lead = String((shown.blocks?.[0] as any)?.text?.text ?? shown.text),
      body = e.type === "post" || e.type === "message" ? String(d.text) : "";
    const ended = isTerminal(e.type as Task["state"]);
    return [
      {
        at,
        lead: marks(
          ended ? lead.replace(/^<@\w+>\s*/, "").replace(/:$/, ".") : body || shown.blocks ? lead : shown.text,
        ),
        body,
      },
    ];
  });
}

/** Where a new thread of work shows: the channel it was opened in, else a direct message to whoever it is for. */
function home(c: Ctx, root: Task): string | null {
  if (root.createdBy.startsWith("person:")) return root.createdBy.slice(7);
  return people.agent(c, root.createdBy.slice(6))?.owner ?? null;
}

/** Slack's ways of saying a conversation or a message in it is not there to post to. */
const GONE =
  /: (channel_not_found|not_in_channel|is_archived|message_not_found|thread_not_found|cant_update_message|channel_is_archived|user_not_found|cannot_dm_bot|messages_tab_disabled)\b/;
const NO_HISTORY =
  /^(missing_scope|not_allowed_token_type|method_not_supported_for_channel_type|no_permission|not_in_channel|channel_not_found|thread_not_found)$/;
const DM = /^D[A-Z0-9]+$/;
const RETRY_MS = 30_000;
const MAX_RETRY_MS = 15 * 60_000;
const FAIL_FOR_MS = 24 * 60 * 60_000;
const HEADS = `
  SELECT q.event_id, MAX(q.retry_at, COALESCE(t.retry_at, 0)) AS due
  FROM slack_outbox q LEFT JOIN slack_threads t USING (context_id)
  WHERE NOT EXISTS (SELECT 1 FROM slack_outbox p WHERE p.context_id = q.context_id AND p.event_id < q.event_id)
`;

export function nextDue(c: Ctx): number | null {
  return first(
    c,
    `SELECT MIN(due) AS at FROM (
    SELECT due FROM (${HEADS})
    UNION ALL SELECT retry_at FROM slack_home WHERE stale = 1
    UNION ALL SELECT 0 WHERE EXISTS (SELECT 1 FROM events WHERE id > ? AND (task_id IS NOT NULL OR (conversation IS NOT NULL AND (actor NOT LIKE 'person:%' OR json_extract(data, '$.form')))))
  )`,
    cursor(c),
  )!.at as number | null;
}

const cursor = (c: Ctx) => Number(first(c, "SELECT v FROM meta WHERE k = 'slack_cursor'")?.v ?? 0);

function status(c: Ctx, key: "slack_error" | "slack_skipped", error: unknown, task?: string): void {
  c.sql.exec(
    "INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v",
    key,
    JSON.stringify({
      at: c.now(),
      task,
      error: String(error)
        .replace(/^Error: /, "")
        .slice(0, 200),
    }),
  );
}

const delay = (error: unknown) => (error instanceof FailedCall ? error.retryAfterMs : 0);

function retry(c: Ctx, row: Row, error: unknown) {
  if (GONE.test(String(error))) return null;
  const now = c.now();
  const rateLimited = error instanceof Refused && error.code === "ratelimited";
  // A run of rate limits pauses a failure window that has started. It cannot start one on its own.
  const paused = row.rate_limited_at == null ? 0 : Math.max(0, now - Number(row.rate_limited_at));
  const deadline =
    row.failure_deadline == null ? (rateLimited ? null : now + FAIL_FOR_MS) : Number(row.failure_deadline) + paused;
  if (!rateLimited && deadline !== null && now >= deadline) return null;
  const attempts = Number(row.attempts);
  const backoff = Math.min(MAX_RETRY_MS, RETRY_MS * 2 ** attempts);
  return {
    attempts: attempts + 1,
    at: now + Math.max(backoff, delay(error)),
    deadline,
    rateLimitedAt: rateLimited ? now : null,
  };
}

export async function project(
  c: Ctx,
  send: Send,
  activeThread?: (context: string | null) => void,
  operators: string[] = [],
  workspace = "",
): Promise<void> {
  const from = cursor(c);
  const to = Number(first(c, "SELECT MAX(id) AS id FROM events WHERE id > ?", from)?.id ?? from);
  if (to > from) {
    c.sql.exec(
      `INSERT OR IGNORE INTO slack_outbox (event_id, context_id)
      SELECT e.id, COALESCE(t.context_id,e.conversation) FROM events e LEFT JOIN tasks t ON t.id = e.task_id WHERE e.id > ? AND e.id <= ?
      AND (t.id IS NOT NULL OR (e.conversation IS NOT NULL AND (e.actor NOT LIKE 'person:%' OR json_extract(e.data, '$.form'))))`,
      from,
      to,
    );
    // A state change can be shown on Home even while this thread is waiting to be tried again.
    for (const row of rows(
      c,
      "SELECT DISTINCT task_id FROM events WHERE id > ? AND id <= ? AND task_id IS NOT NULL AND type NOT IN ('post', 'message')",
      from,
      to,
    )) {
      const t = tasks.get(c, row.task_id as string),
        root = t && tasks.get(c, t.contextId);
      if (t) for (const person of about(c, t, root ?? t)) people.stale(c, person);
    }
    c.sql.exec(
      "INSERT INTO meta (k, v) VALUES ('slack_cursor', ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v",
      String(to),
    );
  }

  for (;;) {
    const r = first(
      c,
      `SELECT e.* FROM (${HEADS}) q JOIN events e ON e.id = q.event_id
      WHERE q.due <= ? ORDER BY q.event_id LIMIT 1`,
      c.now(),
    );
    if (!r) break;
    const e: TaskEvent = {
      id: r.id as number,
      at: r.at as number,
      taskId: r.task_id as string,
      type: r.type as string,
      actor: r.actor as Actor,
      data: JSON.parse(r.data as string),
      traceparent: r.traceparent as string | null,
    };
    const t = e.taskId ? tasks.get(c, e.taskId) : undefined,
      context = t?.contextId ?? (r.conversation as string);
    if (context) {
      activeThread?.(context);
      try {
        await show(c, send, e, context, workspace, t);
      } catch (err) {
        holdThread(c, context, err);
        const state = first(
          c,
          "SELECT attempts, failure_deadline, rate_limited_at FROM slack_outbox WHERE event_id = ?",
          e.id,
        )!;
        const next = retry(c, state, err);
        if (next) {
          c.sql.exec(
            "UPDATE slack_outbox SET attempts = ?, retry_at = ?, failure_deadline = ?, rate_limited_at = ? WHERE event_id = ?",
            next.attempts,
            next.at,
            next.deadline,
            next.rateLimitedAt,
            e.id,
          );
          if (next.rateLimitedAt === null) status(c, "slack_error", err);
          continue;
        }
        status(c, "slack_skipped", err, t?.id ?? context);
      } finally {
        activeThread?.(null);
      }
    }
    c.sql.exec("DELETE FROM slack_outbox WHERE event_id = ?", e.id);
    c.sql.exec("DELETE FROM slack_posts WHERE id = ?", `event:${e.id}`);
  }
  await homes(c, send, operators, workspace);
  if (!first(c, "SELECT 1 FROM slack_outbox WHERE failure_deadline IS NOT NULL LIMIT 1")) {
    c.sql.exec("DELETE FROM meta WHERE k = 'slack_error'");
  }
}

function holdThread(c: Ctx, context: string, error: unknown): void {
  if (delay(error) > 0)
    c.sql.exec("UPDATE slack_threads SET retry_at = ? WHERE context_id = ?", c.now() + delay(error), context);
}

async function findPost(
  send: Send,
  channel: string,
  thread: string | undefined,
  delivery: string,
  at: number,
): Promise<string | undefined> {
  // A user ID can send a new DM, but history requires its conversation ID.
  if (!channels.isChannel(channel) && !DM.test(channel)) return;
  const method = thread ? "conversations.replies" : "conversations.history";
  const params = { channel, ...(thread && { ts: thread }), include_all_metadata: true, limit: 100 };
  const seen = new Set<string>();
  let oldest = String(Math.max(0, at - 60_000) / 1000),
    latest = "";
  let cursor = "";
  try {
    for (;;) {
      const page = await call(send, method, {
        ...params,
        oldest,
        ...(latest && { latest }),
        ...(cursor && { cursor }),
      });
      if (!Array.isArray(page.messages)) throw new Error(`${method}: no message list`);
      const found = page.messages.find(
        (m) => m.metadata?.event_type === "hypha_task" && m.metadata.event_payload?.delivery_id === delivery,
      );
      if (found?.ts) return found.ts;
      cursor = page.response_metadata?.next_cursor?.trim() ?? "";
      if (!cursor && !page.has_more) return;
      if (cursor) {
        if (seen.has(cursor)) throw new Error(`${method}: repeated history cursor`);
        seen.add(cursor);
      } else {
        const last = page.messages.at(-1)?.ts;
        if (!last || !(Number(last) > Number(oldest)) || (latest && !(Number(last) < Number(latest)))) {
          throw new Error(`${method}: incomplete history`);
        }
        if (thread) oldest = last;
        else latest = last;
      }
    }
  } catch (err) {
    // An install that cannot read this conversation keeps the ordinary retry path.
    if (err instanceof Refused && NO_HISTORY.test(err.code)) return;
    throw err;
  }
}

/** Where a direct message that was sent stands, also when Slack's answer to it was lost. Null: it is not there, or Hypha
 * cannot look. Throws when Slack does not answer now. */
export async function whereSent(c: Ctx, send: Send, id: string, person: string) {
  const row = first(c, "SELECT * FROM slack_posts WHERE id = ?", id);
  if (!row) return null;
  if (row.ts) return { ts: row.ts as string, channel: row.channel as string };
  const channel = first(c, "SELECT channel FROM slack_dms WHERE person = ?", person)?.channel as string | undefined;
  const ts = channel && (await findPost(send, channel, undefined, row.delivery as string, row.at as number));
  if (!channel || !ts) return null;
  c.sql.exec("UPDATE slack_posts SET ts = ?, channel = ? WHERE id = ?", ts, channel, id);
  return { ts, channel };
}

/** Change a message that was sent, however its sending went. False: not yet, so ask again. */
export async function revise(
  c: Ctx,
  send: Send,
  id: string,
  person: string,
  body: { text: string; blocks: Record<string, unknown>[] },
  /** When what it says came to be, where that can be long after it was sent: it is tried for an hour from then. */
  since?: number,
): Promise<boolean> {
  const kept = first(c, "SELECT ts, at FROM slack_posts WHERE id=?", id),
    age = c.now() - Number(kept?.at ?? 0);
  if (kept && !kept.ts && age < 30_000) return false; // it may still be on its way
  const done = await whereSent(c, send, id, person)
    .then(async (sent) => {
      if (!sent) return true;
      const r = await send("chat.update", { ...sent, ...body });
      return r.ok || r.error === "message_not_found";
    })
    .catch(() => false);
  return done || c.now() - (since ?? Number(kept?.at ?? 0)) >= 3_600_000;
}

export async function post(
  c: Ctx,
  send: Send,
  id: string,
  body: { channel: string; thread_ts?: string; text: string; blocks?: Record<string, unknown>[] },
  meta: Record<string, unknown>,
) {
  const pending = first(c, "SELECT * FROM slack_posts WHERE id = ?", id);
  if (pending?.ts) return { ts: pending.ts as string, channel: pending.channel as string };
  const known = first(c, "SELECT channel FROM slack_dms WHERE person = ?", body.channel)?.channel as string | undefined;
  const channel = known ?? body.channel;
  const delivery = (pending?.delivery as string | undefined) ?? crypto.randomUUID();
  if (!pending) c.sql.exec("INSERT INTO slack_posts (id, delivery, at) VALUES (?, ?, ?)", id, delivery, c.now());
  // Keep the marker written before the call until Slack confirms it, including across an object restart.
  let ts = pending ? await findPost(send, channel, body.thread_ts, delivery, pending.at as number) : undefined;
  let sentTo = channel;
  if (!ts) {
    try {
      const sent = await call(send, "chat.postMessage", {
        ...body,
        metadata: { event_type: "hypha_task", event_payload: { ...meta, delivery_id: delivery } },
      });
      if (!sent.ts) throw new Error("chat.postMessage: no message timestamp");
      ts = sent.ts;
      sentTo = sent.channel ?? body.channel;
    } catch (err) {
      if (err instanceof Refused) c.sql.exec("DELETE FROM slack_posts WHERE id = ?", id);
      throw err;
    }
  }
  c.sql.exec("UPDATE slack_posts SET ts = ?, channel = ? WHERE id = ?", ts, sentTo, id);
  rememberDM(c, body.channel, sentTo);
  return { ts, channel: sentTo };
}

/** An answer of Hypha's own agent. Sent once however often it is asked for with this id; throws when it may still go through later. */
export async function answer(
  c: Ctx,
  send: Send,
  id: string,
  channel: string,
  thread: string | null,
  text: string,
  buttons: Record<string, unknown>[] = [],
) {
  const words = text.slice(0, 11_900);
  const body = {
    channel,
    ...(thread && { thread_ts: thread }),
    text: escape(words.slice(0, 2900)),
    blocks: [{ type: "markdown", text: words }, ...(buttons.length ? [{ type: "actions", elements: buttons }] : [])],
    unfurl_links: false,
  };
  await post(c, send, `own:${id}`, body, { own: true }).catch((e) => {
    if (!GONE.test(String(e))) throw e;
    console.error("own agent", String(e)); // the person or their messages are not there any more
  });
}

export type Posted = { channel: string; ts: string };
/** Ask someone who writes to Hypha for the first time whether it is to answer, or to open a task from what they write. */
export async function offer(c: Ctx, send: Send, ev: Record<string, any>, home: string): Promise<Posted> {
  const text = `*Should I answer you here, or open a task from what you write?*\n\nIf I answer, a model on Cloudflare (\`${c.own?.split("/").pop()}\`) reads what you write and what you may see in Hypha. You can change this on ${home}.`;
  return post(
    c,
    send,
    `offer:${ev.channel}:${ev.ts}`,
    {
      channel: ev.channel,
      thread_ts: ev.thread_ts ?? ev.ts,
      text: "Should I answer you here, or open a task?",
      blocks: [
        { type: "section", text: { type: "mrkdwn", text } },
        {
          type: "actions",
          elements: [press("Answer me here", "first-on", "own", "primary"), press("Open a task", "first-task", "own")],
        },
      ],
    },
    { offer: true },
  );
}

/** Tell a person that Claude Code's sign-in on their cloud machine ends, or has. */
export async function signInEnds(
  c: Ctx,
  send: Send,
  person: string,
  host: string,
  day: string,
  left: number,
  of: "claude" | "codex",
) {
  const its = `${HARNESS_PRODUCTS[of]}'s sign-in on your cloud host \`${host}\``;
  const on = new Date(day).toLocaleDateString("en-GB", { timeZone: "UTC", day: "numeric", month: "long" });
  const text = `${
    left > 0
      ? `${its} ends on ${on}, in ${left} day${left === 1 ? "" : "s"}.`
      : `${its} has ended. No work there can run on it until it has a new one.`
  } To give it one, open *Cloud host* in the settings of the computer you set it up from, or run \`hypha-host cloud signin ${of}\` there.`;
  await post(
    c,
    send,
    `ends:${host}:${day}:${left}${of === "claude" ? "" : `:${of}`}`,
    { channel: person, text },
    { ends: host },
  );
}

function rememberDM(c: Ctx, person: string, channel: string): void {
  if (/^[UW][A-Z0-9]+$/.test(person) && DM.test(channel)) {
    c.sql.exec(
      "INSERT INTO slack_dms (person, channel) VALUES (?, ?) ON CONFLICT (person) DO UPDATE SET channel = excluded.channel",
      person,
      channel,
    );
  }
}

/** As much of an answer as is written under its question. A longer one is a message of its own. */
const ANSWER_SHOWN = 300;

/** Slack will never take this edit: the message is gone, or can no longer be changed. */
const NO_EDIT = /message_not_found|cant_update_message|edit_window_closed|is_inactive/;
/**
 * The buttons under a question go once it is no longer the one its task waits on, whatever ended the wait. They would
 * do nothing, and look as if they did. The question is kept until Slack has taken the edit, and a refusal goes to the thread's own retries (project).
 * Answers the event that is now written under the question, and keeps that for a retry.
 */
async function settle(c: Ctx, send: Send, t: Task): Promise<number | undefined> {
  const kept = first(c, "SELECT v FROM meta WHERE k = ?", "asked:" + t.id);
  if (!kept) return;
  const { asked, blocks, under, ...message } = JSON.parse(String(kept.v)) as {
    asked: number;
    blocks: Record<string, unknown>[];
    under?: number;
  };
  if (under !== undefined) return under;
  if ((t.state === "input-required" || t.state === "auth-required") && waits.asking(c, t.id).id === asked) return;
  // By what settled this question, which a retry may come to only after later events.
  const e = first(
    c,
    `SELECT id, type, actor, data FROM events WHERE task_id = ? AND id > ?
    AND type IN ('answered', 'gate_answered', 'claimed', 'completed', 'failed', 'canceled', 'rejected') ORDER BY id LIMIT 1`,
    t.id,
    asked,
  );
  const d = JSON.parse(String(e?.data ?? "{}")),
    by = who(c, (e?.actor ?? "hub") as Actor);
  const answered = e?.type === "answered" && String(d.text).slice(0, ANSWER_SHOWN),
    person = /^person:(.+)$/.exec(String(e?.actor ?? ""))?.[1];
  // In a frame's title nothing is marked up, so a person stands there by name.
  const name = person ? people.nameOf(c, person) : "";
  const folds = answered
    ? `${name && `${name}: `}${answered}`
    : e?.type === "gate_answered"
      ? `${name || "Its owner"} said yes`
      : "No longer waiting";
  const how =
    !e || e.type === "claimed"
      ? "This question no longer waits: the work was taken up again without an answer."
      : answered
        ? `${by}: ${escape(answered)}`
        : e.type === "gate_answered"
          ? `${by} said yes.`
          : e.type === "rejected"
            ? String(d.result ?? "").slice(0, 300)
            : `${t.id} ended before an answer.`;
  try {
    await call(send, "chat.update", {
      ...message,
      blocks: [
        ...blocks
          .filter((b) => b.type !== "actions")
          .map((b) => (b.type === "container" ? cards.folded(b, `${t.id} · ${folds}`) : b)),
        // A whole answer is in the frame's title, unless it is longer than fits there.
        ...(answered && answered.length < 100 && blocks.some((b) => b.type === "container") ? [] : [cards.note(how)]),
      ],
    });
  } catch (err) {
    if (!NO_EDIT.test(String(err))) throw err;
    c.sql.exec("DELETE FROM meta WHERE k = ?", "asked:" + t.id);
    return;
  }
  const id = Number(e?.id ?? 0);
  c.sql.exec("UPDATE meta SET v = ? WHERE k = ?", JSON.stringify({ asked, under: id }), "asked:" + t.id);
  return id;
}

/** In a thread that a person keeps with one session of theirs, what the session writes is for that person. */
function alone(c: Ctx, id: string, e: TaskEvent): string {
  if (!e.actor.startsWith("agent:")) return "";
  const all = conversations.participants(c, id),
    channel = first(c, "SELECT channel FROM slack_threads WHERE context_id = ?", id)?.channel;
  return all.length === 1 && !channels.isChannel(channel as string) ? `<@${all[0]!.info.owner}> ` : "";
}

async function show(c: Ctx, send: Send, e: TaskEvent, context: string, workspace: string, t?: Task): Promise<void> {
  const front = t && (tasks.get(c, context) ?? t);
  let th = first(c, "SELECT * FROM slack_threads WHERE context_id = ?", context);
  if (!th) {
    if (!front) return;
    const channel = home(c, front);
    if (!channel) return; // nowhere to show it
    c.sql.exec(
      "INSERT INTO slack_threads (context_id, channel, opened_by) VALUES (?, ?, ?)",
      context,
      channel,
      front.createdBy,
    );
    th = first(c, "SELECT * FROM slack_threads WHERE context_id = ?", context)!;
  }
  const meta = t ? { task_id: t.id, event: e.type } : { conversation: context, event: e.type };
  const blocks = context.startsWith("H-") && handoffs.blocks(c, context, when, pipeline.threadLink(c, workspace));
  const handoff = blocks ? { channel: String(th.channel), text: handoffs.spoken(blocks), blocks } : undefined;
  // Retire the old controls before posting another card. Slack retries this thread in order.
  // If the post was interrupted, the saved timestamp tells us which step remains.
  if (handoff && th.thread_ts && e.type === "handoffs_asked" && e.data.previous === th.thread_ts) {
    const text = "A newer card took the place of this one. See your latest handoffs below.";
    try {
      await call(send, "chat.update", { channel: th.channel, ts: th.thread_ts, text, blocks: [] });
    } catch (error) {
      if (!(error instanceof Refused && error.code === "message_not_found")) throw error;
    }
    c.sql.exec("UPDATE slack_threads SET thread_ts=NULL WHERE context_id=?", context);
    th.thread_ts = null;
  }
  if (handoff && th.thread_ts) {
    await call(send, "chat.update", { ...handoff, ts: th.thread_ts });
    return;
  }
  const [from = "", at = ""] = String(th.source ?? "").split(" "),
    source = at && pipeline.threadLink(c, workspace)(from, at);
  if (!th.thread_ts) {
    // The card opens the thread. It always shows the task as it is now.
    const made = await post(
      c,
      send,
      `root:${context}`,
      handoff ??
        (front
          ? {
              channel: th.channel as string,
              text: `${front.id}: ${preview(c, front, 200)}`,
              blocks: card(c, front, source),
            }
          : {
              channel: String(th.channel),
              text: escape(String(e.data.introduction ?? context)),
              blocks: richText(
                String(e.data.introduction ?? context)
                  .split("\n")
                  .map((l) => {
                    const at = l.indexOf(" — "); // after a name, what that lead is doing
                    return at < 0 ? l : [l.slice(0, at), l.slice(at + 1)];
                  }),
              ),
            }),
      meta,
    );
    // A message sent to a person lands in a conversation with its own id, and replies there name that id.
    c.sql.exec(
      "UPDATE slack_threads SET thread_ts = ?, channel = ? WHERE context_id = ?",
      made.ts,
      made.channel,
      context,
    );
    c.sql.exec("DELETE FROM slack_posts WHERE id = ?", `root:${context}`);
    // A reply in the same event gets its own failure window once the card is visible.
    c.sql.exec(
      `UPDATE slack_outbox SET attempts = 0, retry_at = 0, failure_deadline = NULL, rate_limited_at = NULL
      WHERE event_id = ? AND attempts > 0`,
      e.id,
    );
    th = { ...th, thread_ts: made.ts, channel: made.channel };
    // A delayed first post may have left the handoff showing a question without a link.
    if (t?.checkpoint && tasks.get(c, t.id)?.question) tasks.refreshFor(c, [t.id]);
  }
  if (handoff) return;
  // A short answer is written under its question. It is a message of its own when it does not stand there: there were
  // no buttons, the question never came to be posted, or Slack does not let it be changed.
  let stands = false;
  if (t && e.type === "answered" && !e.data.inThread && String(e.data.text).length <= ANSWER_SHOWN) {
    stands = (await settle(c, send, t)) === e.id;
  }
  const l = t
    ? stands
      ? null
      : line(c, e, t)
    : e.type === "breaker_tripped"
      ? { text: "This conversation is paused. Reply here to let the agents continue." }
      : said(
          `${alone(c, context, e)}${who(c, e.actor)}`,
          String(e.data.text),
          2900,
          e.actor.startsWith("agent:T-") || !!e.data.form,
        );
  const posted =
    l &&
    (await post(
      c,
      send,
      `event:${e.id}`,
      { channel: th.channel as string, thread_ts: th.thread_ts as string, ...l },
      meta,
    ));
  // Kept until the question is settled, wherever that happens: here, on Home or by the task's end.
  if (t && (e.type === "asked" || e.type === "gate_asked")) {
    if (posted && l.blocks?.some((b) => b.type === "actions" || b.type === "container"))
      c.sql.exec(
        "INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)",
        "asked:" + t.id,
        JSON.stringify({ asked: e.id, channel: posted.channel, ts: posted.ts, ...l }),
      );
    else c.sql.exec("DELETE FROM meta WHERE k = ?", "asked:" + t.id);
  }
  // The card follows the state of the thread's first task, and of changes asked for since. A failure here is not worth
  // holding the thread up for.
  const top = t && (t.id === context || t.follows) ? tasks.get(c, context) : undefined;
  if (top && e.type !== "post" && e.type !== "message") {
    await call(send, "chat.update", {
      channel: th.channel,
      ts: th.thread_ts,
      text: `${top.id}: ${preview(c, top, 200)}`,
      blocks: card(c, top, source),
    }).catch((err) => {
      holdThread(c, context, err);
      console.error("card", String(err));
    });
  }
  const under = t && (await settle(c, send, t));
  // What is written there has had its own turn in the thread by now, so nothing asks for it again.
  if (t && under !== undefined && under <= e.id) c.sql.exec("DELETE FROM meta WHERE k = ?", "asked:" + t.id);
}

// ---------- out: a person's Home tab ----------

const roster = (c: Ctx, person: string): string =>
  createHash("sha256").update(people.shown(c, person)).digest("base64url");

/**
 * An agent of this person's said that it is here. That alone changes nothing on their Home, and hosts say it every
 * minute. What does is anything else in the list: what an agent says, one that went silent, one that left.
 */
export const heard = (c: Ctx, person: string): void => {
  const home = first(c, "SELECT roster FROM slack_home WHERE person = ?", person);
  if (home && home.roster !== roster(c, person)) people.stale(c, person);
};

const owner = (c: Ctx, a: string | null | undefined): string | null =>
  !a || a === "hub"
    ? null
    : a.startsWith("person:")
      ? a.slice(7)
      : (people.agent(c, a.replace(/^agent:/, ""))?.owner ?? null);

/** Everyone with a part in a task: who opened it or its thread, who it is offered to, and whoever has acted on it. */
function about(c: Ctx, t: Task, root: Task): Set<string> {
  const actors = rows(c, "SELECT DISTINCT actor FROM events WHERE task_id = ?", t.id).map((r) => r.actor as string);
  return new Set(
    [t.createdBy, root.createdBy, t.assignee, t.gate, t.lease?.holder, ...actors]
      .map((a) => owner(c, a))
      .filter((p): p is string => !!p),
  );
}

/** The agent a host runs for its tasks (`studio-lead`) is part of that host, and not a machine of its own. */
const partOf = (names: Set<string>) => (a: people.Agent) => {
  const host = a.name.match(/^(.+)-lead(-\d+)?$/)?.[1];
  return a.kind === "lead" && !!host && names.has(host);
};

const HOME_LIST = 15;
/** Slack refuses a view above 250 KB. */
const HOME_SIZE = 200_000;
const PER_PAGE = 3;
const LISTS = { routine: "routines", note: "memories", bot: "bots" };
/** Which of a list a Home shows, and the buttons to the rest. */
function pageOf(count: number, asked: number, of: keyof typeof LISTS) {
  const start = Math.min(asked, Math.max(0, Math.ceil(count / PER_PAGE) - 1)) * PER_PAGE,
    end = Math.min(start + PER_PAGE, count);
  const turning = [
    ...(start ? [press(`Previous ${LISTS[of]}`, `${of}-back`, String(start / PER_PAGE - 1))] : []),
    ...(end < count ? [press(`Next ${LISTS[of]}`, `${of}-next`, String(end / PER_PAGE))] : []),
  ];
  return { start, end, turning };
}

const listed = (lines: string[], none: string) =>
  lines.length
    ? `${lines.slice(0, HOME_LIST).join("\n")}${lines.length > HOME_LIST ? `\nand ${lines.length - HOME_LIST} more` : ""}`
    : none;

/** How long a person's Home says that an operator took their sign-ins back. */
const ENDED_SHOWN_MS = 30 * 24 * 60 * 60 * 1000;

/** A person's Home: what is waiting on them, their open work, their agents and what they have signed in. */
export function homeView(
  c: Ctx,
  person: string,
  operators: string[] = [],
  workspace = "",
  hub = pipeline.entry(c),
): { type: "home"; blocks: Record<string, any>[] } {
  const names = new Set(people.agentsOf(c, person));
  const mine = (a: string | null | undefined) =>
    !!a && (a === `person:${person}` || names.has(a.replace(/^agent:/, "")));
  const open = rows(c, `SELECT id FROM tasks WHERE ${tasks.OPEN_SQL} ORDER BY updated_at DESC, id`).map((r) =>
    tasks.get(c, r.id as string)!,
  );
  const thread = (t: Task) => (t.id === t.contextId ? t : tasks.get(c, t.contextId));
  const where = (t: Task) => {
    const channel = first(c, "SELECT channel FROM slack_threads WHERE context_id = ?", t.contextId)?.channel as
      string | undefined;
    return channels.isChannel(channel) ? `in <#${channel}>` : "in your messages with Hypha";
  };
  const header = (text: string) => ({ type: "header", text: { type: "plain_text", text } });
  const section = (text: string) => ({ type: "section", text: { type: "mrkdwn", text: text.slice(0, 2950) } });
  const link = pipeline.threadLink(c, workspace);
  const opens = (t: Task) => {
    const th = first(c, "SELECT channel, thread_ts FROM slack_threads WHERE context_id = ?", t.contextId);
    return th?.thread_ts ? `<${link(String(th.channel), String(th.thread_ts))}|Open its thread>` : "";
  };

  const waiting = waits.list(c, person, pipeline.sees);
  const blocks: Record<string, any>[] = [begin("", hub), header("Waiting on you")];
  if (!waiting.length) blocks.push(section("_Nothing is waiting on you._"));
  let afterWaiting = blocks.length;

  const work = open.filter(
    (t) =>
      (mine(t.createdBy) || mine(thread(t)?.createdBy) || mine(t.assignee) || mine(t.lease?.holder)) &&
      pipeline.sees(c, person, t),
  );
  blocks.push({ type: "divider" }, header("Open work"));
  for (const t of work.sort((a, b) => byName(b.id, a.id)).slice(0, HOME_LIST))
    blocks.push({
      ...section(
        `*${t.id}* · ${stateWords(c, t)}${t.lease ? ` · held by \`${t.lease.holder}\`` : t.assignee ? ` · ${t.waiting ? "for" : "offered to"} \`${t.assignee}\`` : ""}\n${preview(c, t, 200).replace(/\s+/g, " ")}\n${opens(t)}`,
      ),
      ...(stoppable(t) && { accessory: stopButton(t) }),
    });
  if (!work.length) blocks.push(section("_Nothing open._"));
  if (work.length > HOME_LIST) blocks.push(section(`and ${work.length - HOME_LIST} more`));

  // Only so many are listed. Those here now come first, then those started when something arrives, then the
  // ones away, the one heard from last first: a host that is here is not left out behind names that are not.
  const order = (a: people.Agent) => (a.here ? 0 : a.woken ? 1 : 2);
  const agents = [...names]
    .map((n) => people.agent(c, n)!)
    .sort((a, b) => order(a) - order(b) || (order(a) === 2 ? b.seenAt - a.seenAt : 0) || a.name.localeCompare(b.name));
  let newest = RELEASE;
  for (const a of operators.includes(person) ? people.agents(c) : agents) {
    const release = a.kind === "host" ? releaseSaid(a.card) : null;
    if (release && older(newest, release)) newest = release;
  }
  if (newest !== RELEASE) {
    afterWaiting++;
    blocks.unshift(
      section(
        `This hub runs Hypha \`${RELEASE}\`, and a host runs \`${newest}\`. Settings on the hub says why. For a manual update, run \`hypha-host update\`, then \`hypha-host hub update\`.`,
      ),
    );
  }
  const list = leads.roster(c, person, agents, link),
    quiet = list.filter((a) => a.state === "quiet"),
    here = list.filter((a) => a.state === "here").sort((a, b) => byName(a.name, b.name)),
    sessions = [...here, ...list.filter((a) => a.state === "away")];
  blocks.push({ type: "divider" }, header("Your sessions"));
  for (const a of sessions.slice(0, HOME_LIST).sort((a, b) => byName(a.name, b.name))) {
    const agent = agents.find((x) => x.name === a.name);
    const facts = [
      a.state === "here" ? "here" : `away, last heard from ${when(a.heard)}`,
      a.workers && `${a.workers} worker${a.workers === 1 ? "" : "s"}`,
      a.work && a.said && `said ${when(a.said)}`,
      a.handoff?.text.startsWith("H-") && escape(a.handoff.text),
    ];
    blocks.push({
      ...section(leads.inSlack(a, facts)),
      ...(agent &&
        people.reachable(agent) && {
          accessory: press("Message", "write", directory.address(c, agent.name)!),
        }),
    });
  }
  if (!sessions.length)
    blocks.push(section("_None open. A session shows here as soon as it starts in a project that takes part._"));
  const more = [
    sessions.length > HOME_LIST && `${sessions.length - HOME_LIST} more`,
    quiet.length && `${quiet.length} not heard from for a day or longer`,
  ].filter(Boolean);
  if (more.length) blocks.push({ type: "context", elements: [{ type: "mrkdwn", text: `and ${more.join(", ")}` }] });

  const part = partOf(names),
    machines = agents.filter((a) => !["session", "worker", "standing", "cloud"].includes(a.kind) && !part(a));
  blocks.push(
    { type: "divider" },
    header("Your hosts"),
    ...machines.slice(0, HOME_LIST).map((a) => {
      const answers = directory.answers(c, a);
      return {
        ...section(
          `\`${a.name}\` (${a.kind}${runs(a)}) · ${a.here ? "here" : a.woken ? wake.state(a.woken) : `away, last heard from ${when(a.seenAt)}`}${a.available ? " · taking work" : ""}${directory.browser(a) ? " · can use your browser" : ""}`,
        ),
        ...(answers?.available && { accessory: press("Message", "write", directory.address(c, answers.name)!) }),
      };
    }),
    ...(machines.length
      ? []
      : [
          section(
            "_None yet. A host is a computer or virtual machine that takes work for you. It appears here once `hypha-host` runs on it with one of your sign-ins._",
          ),
        ]),
    ...(machines.length > HOME_LIST ? [section(`and ${machines.length - HOME_LIST} more`)] : []),
    ...(machines.length ? [settings(machines)] : []),
    { type: "actions", elements: [press("Sign a host in", "link", "home")] },
  );

  const theirs = bots.list(c, person),
    turned = Number(first(c, "SELECT bot_page FROM slack_home WHERE person = ?", person)?.bot_page ?? 0),
    shownBots = pageOf(theirs.length, turned, "bot");
  blocks.push(
    { type: "divider" },
    header("Your bots"),
    section(
      theirs.length
        ? "Ask one for work with `@Hypha its-name: …`, or let a session hand it some."
        : "_None yet._ A bot runs at its maker's, like Grok Bot or Meta Muse, and takes work from Hypha.",
    ),
  );
  for (const b of theirs.slice(shownBots.start, shownBots.end)) {
    const { ok, text, next } = bots.standing(c, b),
      busy = bots.work(c, b),
      { name } = b.agent;
    blocks.push(
      section(
        `${bots.title(b)}\n${text}${busy.length ? `\nHas ${busy.slice(0, 5).join(", ")}${busy.length > 5 ? ` and ${busy.length - 5} more` : ""}` : ""}`,
      ),
      {
        type: "actions",
        elements: [
          ...(next ? [press(next[0], next[1], name, "primary")] : []),
          ...(b.agent.available && (ok || !next || next[0] !== "Continue") ? [press("Test", "bot-test", name)] : []),
          press("Change", "bot-edit", name),
          ...(busy.length
            ? []
            : [
                {
                  ...press("Remove", "bot-remove", name),
                  ...sure(
                    "Remove this bot?",
                    `Hypha takes ${name} off the list and no longer calls it. In its own app, delete its Hypha routine, or it comes back.`,
                    "Remove",
                    "Keep it",
                  ),
                },
              ]),
        ],
      },
    );
  }
  blocks.push({ type: "actions", elements: [press("Add a bot", "bot-add", "new"), ...shownBots.turning] });

  if (c.own) {
    const isOn = own.on(c, person);
    blocks.push(
      { type: "divider" },
      header("Talk with Hypha"),
      section(
        isOn
          ? "*On.* Write to Hypha under *Messages*, in your own words. It tells you what is going on, has work started on your hosts, and does things at the times you set."
          : `*Off.* Talk with Hypha needs Cloudflare’s Workers Paid plan. A message to Hypha opens a task. Turn this on, and Hypha answers it: ask what is going on, have work started, or be told something every morning. A model on Cloudflare (\`${c.own.split("/").pop()}\`) then reads what you write and what you may see in Hypha. What was said, and what became of your tasks, is kept until you clear it.`,
      ),
      {
        type: "actions",
        elements: isOn
          ? [
              {
                ...press("Clear what was said", "own-clear", "own"),
                ...sure(
                  "Clear what was said?",
                  "Hypha forgets your conversation and what it knows of past work. Its memory of how you want things and your routines stay, and so do the messages in Slack.",
                  "Clear it",
                  "Keep it",
                ),
              },
              {
                ...press("Turn off", "own-off", "own"),
                ...sure(
                  "Turn it off?",
                  "Hypha forgets your conversation, its memory and your routines. Work that is under way goes on.",
                  "Turn it off",
                  "Leave it on",
                ),
              },
            ]
          : [press("Turn on", "own-on", "own", "primary")],
      },
    );
    if (isOn) {
      if (hub)
        blocks.push(
          page(
            "The hub has all of this too: the whole talk with a search, what came of each run, and its memory.",
            "Open in the hub",
            hub("talk"),
            OPEN_HUB,
          ),
        );
      const list = own.routines(c, person);
      const pages = first(c, "SELECT routine_page, note_page FROM slack_home WHERE person = ?", person);
      const { start, end, turning } = pageOf(list.length, Number(pages?.routine_page ?? 0), "routine");
      blocks.push(
        section(
          !list.length
            ? "A routine tells Hypha what to do and when, like checking your tasks every morning."
            : list.length > PER_PAGE
              ? `*Your routines* · ${start + 1}–${end} of ${list.length}`
              : "*Your routines*",
        ),
      );
      for (const r of list.slice(start, end)) {
        const words = r.what.replace(/\s+/g, " ").trim();
        const preview = words.length > 140 ? words.slice(0, 139).replace(/[\uD800-\uDBFF]$/, "") + "…" : words;
        const last = r.runs?.[0];
        blocks.push(
          section(
            `${r.title ? `*${escape(r.title)}*\n` : ""}${escape(preview)}\n${own.repeats(r)} · ${own.status(r, "Paused", when)}${last ? `\nLast run ${when(last.at)}: ${cut(escape(last.did.replace(/\s+/g, " ")), 140)}` : ""}`,
          ),
          {
            type: "actions",
            elements: [
              press("Change", "routine-edit", r.id),
              r.paused ? press("Resume", "routine-resume", r.id) : press("Pause", "routine-pause", r.id),
              ...(!r.paused ? [press("Run now", "routine-run", r.id)] : []),
              {
                ...press("Remove", "routine-remove", r.id),
                ...sure("Remove this routine?", cut(escape(preview), 300), "Remove", "Keep it"),
              },
            ],
          },
        );
      }
      blocks.push({
        type: "actions",
        elements: [press("Add routine", "routine-add", "new"), ...turning],
      });
      const notes = own.notes(c, person),
        at = pageOf(notes.length, Number(pages?.note_page ?? 0), "note");
      blocks.push(
        section(
          !notes.length
            ? "*Memory* is what Hypha always keeps in mind for you, like how you want things done. It adds to it and keeps it up to date from what you write. You can tell it to remember something, or add it here."
            : `*Memory*${notes.length > PER_PAGE ? ` · ${at.start + 1}–${at.end} of ${notes.length}` : ""}\nHypha keeps this up to date from what you write.`,
        ),
      );
      for (const n of notes.slice(at.start, at.end))
        blocks.push(section(`${escape(n.words)}\nSince ${when(n.at)}${n.until ? ` · Until ${escape(n.until)}` : ""}`), {
          type: "actions",
          elements: [
            press("Change", "note-edit", n.id),
            {
              ...press("Remove", "note-remove", n.id),
              ...sure("Remove this memory?", cut(escape(n.words), 300), "Remove", "Keep it"),
            },
          ],
        });
      blocks.push({ type: "actions", elements: [press("Add memory", "note-add", "new"), ...at.turning] });
      const changes = own.changes(c, person);
      if (changes.length) blocks.push(section("*Changed by Hypha lately*"));
      for (const x of changes) {
        const was = x.was.map((n) => `~${escape(n.words)}~`),
          now = x.now ? [`${was.length ? "Now" : "New"}: ${escape(x.now.words)}`] : [];
        blocks.push({
          ...section([...was, ...now, `${escape(x.why)} · ${when(x.at)}`].join("\n")),
          accessory: press("Undo", "note-undo", String(x.id)),
        });
      }
    }
  }

  const ended = first(
    c,
    "SELECT at, actor, data FROM events WHERE type = 'signins_ended' AND task_id IS NULL AND json_extract(data, '$.person') = ? AND at > ? ORDER BY id DESC LIMIT 1",
    person,
    c.now() - ENDED_SHOWN_MS,
  );
  blocks.push({ type: "divider" }, header("Your sign-ins"));
  if (ended) {
    const n = Number(JSON.parse(ended.data as string).count);
    blocks.push(
      section(
        `:warning: <@${(ended.actor as string).replace(/^person:/, "")}>, an operator of this Hypha, took back ${n} sign-in${n === 1 ? "" : "s"} of yours ${when(ended.at as number)}. A host that was signed in has to sign in again.`,
      ),
    );
  }
  const signed = people.signIns(c, person),
    labels = [...new Set(signed.map((s) => `\`${s.label}\``))];
  blocks.push(
    signed.length
      ? {
          ...section(
            `${signed.length} in use: ${labels.slice(0, HOME_LIST).join(", ")}${labels.length > HOME_LIST ? ` and ${labels.length - HOME_LIST} more` : ""}`,
          ),
          accessory: press("Details", "signins", "home"),
        }
      : section("_None. A host shows a code when you sign it in. Press *Sign a host in* above and type it there._"),
  );
  if (hub && (!operators.length || operators.includes(person)))
    blocks.push(
      { type: "divider" },
      header("This hub"),
      page(
        `It runs Hypha \`${RELEASE}\`. Settings there shows its updates, how it is set up and the Slack app's manifest, to those who run it.`,
        "Hub settings",
        hub("settings"),
        OPEN_HUB,
      ),
    );
  blocks.push({
    type: "context",
    elements: [{ type: "mrkdwn", text: `As of ${when(c.now())}. Opening this tab again brings it up to date.` }],
  });
  const asksIn = (t: Task): cards.Block[] => {
    const { id, choices } = waits.asking(c, t.id),
      yesNo = t.state === "auth-required",
      ask = (t.question ?? "").slice(0, 1500),
      stands = [opens(t), where(t)].filter(Boolean).join(" · ");
    return [
      question(
        `${t.id} needs ${yesNo ? "a yes or no" : "your answer"}`,
        t.project ?? "",
        `${t.id} ${id}`,
        {
          // Hypha's own words when it asks for a host: they name people. Who may say yes to a run on their host reads
          // what would run, beside the buttons.
          ask: t.gate ? ask.replace(/<@([A-Z0-9]+)>/g, (_, p) => people.nameOf(c, p)) : ask,
          ...(t.gate && { above: handoffs.about(c, t).slice(0, 600) }),
          literal: !!t.checkpoint || (yesNo && !t.gate),
          choices,
          yesNo,
        },
        stands,
      ),
    ];
  };
  const questions: cards.Block[] = [];
  let shown = 0;
  for (const w of waiting.slice(0, HOME_LIST)) {
    const question = w.task
      ? asksIn(w.task)
      : w.asks
        ? cards.asked(w.id, `${w.who} needs you`, w.project, w.asks)
        : [cards.frame(`${w.who} needs you`, w.project, richText([w.words]))];
    // Leave room for the number left out. Keep a question, its buttons and its context together.
    const inside = (all: cards.Block[]) => all.reduce((n, b) => n + 1 + (b.child_blocks?.length ?? 0), 0);
    if (blocks.length + inside(questions) + inside(question) + Number(shown + 1 < waiting.length) > 100) break;
    if (new TextEncoder().encode(JSON.stringify([blocks, questions, question])).length > HOME_SIZE) break;
    questions.push(...question);
    shown++;
  }
  if (shown < waiting.length) questions.push(section(`and ${waiting.length - shown} more`));
  blocks.splice(afterWaiting, 0, ...questions);
  return { type: "home", blocks };
}

/** Retry each Home independently. Publishing replaces the view, and a change during a call is still due. */
async function homes(c: Ctx, send: Send, operators: string[], workspace: string): Promise<void> {
  for (const r of rows(c, "SELECT person FROM slack_home WHERE stale = 1 AND retry_at <= ?", c.now())) {
    const person = r.person as string;
    const current = first(
      c,
      "SELECT generation, attempts, failure_deadline, rate_limited_at FROM slack_home WHERE person = ?",
      person,
    )!;
    let hold = 0;
    const list = roster(c, person);
    const hub = await pipeline.entryFor(c, person, workspace);
    try {
      await call(send, "views.publish", { user_id: person, view: homeView(c, person, operators, workspace, hub) });
    } catch (err) {
      const next = retry(c, current, err);
      if (next) {
        c.sql.exec(
          "UPDATE slack_home SET attempts = ?, retry_at = ?, failure_deadline = ?, rate_limited_at = ? WHERE person = ?",
          next.attempts,
          next.at,
          next.deadline,
          next.rateLimitedAt,
          person,
        );
        if (next.rateLimitedAt === null) console.error("home", String(err));
        continue;
      }
      hold = c.now() + delay(err);
      console.error("home", String(err));
    }
    c.sql.exec(
      `UPDATE slack_home SET stale = CASE WHEN generation = ? THEN 0 ELSE 1 END, attempts = 0,
      retry_at = ?, failure_deadline = NULL, rate_limited_at = NULL, roster = ? WHERE person = ?`,
      current.generation!,
      hold,
      list,
      person,
    );
  }
}

// ---------- in ----------

const threadTask = (c: Ctx, channel: string, threadTs: string): Task | undefined => {
  const th = first(c, "SELECT context_id FROM slack_threads WHERE channel = ? AND thread_ts = ?", channel, threadTs);
  if (!th) return undefined;
  // A reply is for whichever task in the thread is waiting for a person, else for the thread's work as it stands.
  const waiting = first(
    c,
    "SELECT id FROM tasks WHERE context_id = ? AND state IN ('input-required', 'auth-required') ORDER BY updated_at LIMIT 1",
    th.context_id as string,
  );
  return waiting ? tasks.get(c, String(waiting.id)) : tasks.current(c, String(th.context_id));
};

export const plainWords = (c: Ctx, s: string) => typed(s, (person) => people.nameOf(c, person));
const requestText = (c: Ctx, ev: Record<string, any>) =>
  plainWords(c, String(ev.text ?? "").replace(/<@[A-Z0-9]+>/g, "")).trim();
const destination = (text: string) => text.match(/^([a-z][a-z0-9-]{1,39})\s*([:,])\s+([\s\S]+)$/i);

/** One delivery from Slack's Events API. Slack sends again when it gets no quick answer, so each is handled once. */
export function onEvent(
  c: Ctx,
  envelope: { event_id?: string; event?: Record<string, any>; api_app_id?: string },
): void {
  const ev = envelope.event;
  if (!ev || !envelope.event_id) return;
  if (seen(c, envelope.event_id)) return;
  // Hypha's own posts come back as events, and so do other apps'. Only people open or steer work here.
  if (ev.bot_id || ev.subtype || !ev.user || (ev.app_id && ev.app_id === envelope.api_app_id)) return;
  const by: Actor = `person:${ev.user}`,
    text = requestText(c, ev);
  people.sawPerson(c, ev.user);
  if ((ev.channel_type === "im" || ev.type === "app_home_opened") && typeof ev.channel === "string")
    rememberDM(c, ev.user, ev.channel);
  if (own.takes(c, ev) || own.asks(c, ev)) return; // Hypha's own agent has it (hub.ts)

  if (ev.type === "app_home_opened") {
    // Opening the tab is what asks for it: from now on this person's Home is kept up to date.
    if (ev.tab !== "messages")
      c.sql.exec(
        "INSERT INTO slack_home (person, stale) VALUES (?, 1) ON CONFLICT (person) DO UPDATE SET stale = 1, generation = generation + 1",
        ev.user,
      );
    return;
  }
  if (ev.thread_ts) {
    if (ev.type !== "message" && ev.type !== "app_mention") return;
    const conversation = first(
      c,
      "SELECT context_id FROM slack_threads WHERE channel=? AND thread_ts=? AND context_id LIKE 'C-%'",
      ev.channel,
      ev.thread_ts,
    );
    if (conversation) {
      // A reply that mentions the app can arrive as both a message and a mention.
      if (ev.ts && seen(c, `reply:${ev.channel}:${ev.ts}`)) return;
      if (String(ev.text ?? "").trim())
        conversations.reply(c, String(conversation.context_id), ev.user, plainWords(c, String(ev.text)));
      return;
    }
    const t = threadTask(c, ev.channel, ev.thread_ts);
    if (!t || isTerminal(t.state)) return;
    if (t.gate) {
      // Only what plainly reads as a yes or a no is an answer, and only the owner's counts. The rest is people
      // talking. A yes is the whole reply, so that "ok, what is this for?" lets nothing run; a no may give its reason.
      const said = text.toLowerCase().replace(/[.!]+$/, "");
      const yes = ["approve", "approved", "yes", "ok", "okay", "go ahead"].includes(said),
        no = said === "no" || /^(decline|declined|deny|denied)\b/.test(said);
      if (yes || no) routing.settle(c, t.id, ev.user, yes);
      else if (stopSaid(text)) stopTask(c, ev.user, routing.rootOf(c, t), `Stopped by <@${ev.user}>.`);
      return;
    }
    if (t.state === "input-required" || t.state === "auth-required") {
      // A reply here is the answer to the question, even one that begins with "stop". The one word alone stops the task.
      if (stopSaid(text)) stopTask(c, ev.user, routing.rootOf(c, t), `Stopped by <@${ev.user}>.`);
      else if (text) tasks.answer(c, t.id, by, text, true);
      return;
    }
    if (stopSaid(text)) stopTask(c, ev.user, routing.rootOf(c, t), `Stopped by <@${ev.user}>.`);
    return; // other talk in a thread is between people
  }
  // Work is opened by a mention where Hypha is, or by a message sent to Hypha itself, which is personal: it has
  // no channel, so nothing attached to one applies and only the person's own hosts take it.
  const direct = ev.type === "message" && ev.channel_type === "im";
  if ((ev.type === "app_mention" || direct) && text) {
    // Slack may tell of one message twice, as a mention and as a message. It opens one task.
    const key = `msg:${ev.channel}:${ev.ts}`;
    if (seen(c, key)) return;
    // A colon explicitly addresses an agent even when the name is wrong. A comma also
    // works for known names, while "please, ..." remains ordinary text.
    const m = destination(text);
    const name = m?.[1]?.toLowerCase();
    const recipient = name ? directory.visible(c, ev.user, undefined, name)[0] : undefined;
    const named = name && (m?.[2] === ":" || recipient) ? name : null;
    const ask = named ? m![3]!.trim() : text;
    const project = routing.projectIn(c, ev.user, ev.channel, ask, recipient);
    let made = routing.open(c, { ask, createdBy: by, channel: ev.channel, assignee: named, project });
    // Work that may not be opened is still shown where the person asked: closed, with the reason.
    if (!made.ok) {
      const why = made.message;
      made = tasks.create(c, {
        ask,
        createdBy: by,
        project,
        channel: channels.isChannel(ev.channel) ? ev.channel : null,
      });
      if (made.ok) tasks.close(c, made.task, "rejected", why, "hub");
    }
    // The card goes in the channel where the person asked.
    if (made.ok)
      c.sql.exec(
        "INSERT INTO slack_threads (context_id, channel, opened_by) VALUES (?, ?, ?)",
        made.task.id,
        ev.channel,
        by,
      );
  }
}

/**
 * Before looking up a named session or project, learn who shares it, even for a direct message.
 * A mention where someone else's host is offered also needs to know what kind of person this is.
 */
export async function before(
  c: Ctx,
  read: channels.Read,
  envelope: { team_id?: string; event?: Record<string, any> },
): Promise<void> {
  const ev = envelope.event;
  if (!ev || ev.bot_id || ev.subtype || !ev.user) return;
  if (!ev.thread_ts && (ev.type === "app_mention" || (ev.type === "message" && ev.channel_type === "im"))) {
    const text = requestText(c, ev);
    const name = destination(text)?.[1]?.toLowerCase();
    if (text.includes("/")) await directory.learn(c, read);
    else if (name) await directory.learnFor(c, read, ev.user, name);
  }
  if (!channels.isChannel(ev.channel)) return;
  if (ev.thread_ts && (ev.type === "message" || ev.type === "app_mention") && stopSaid(requestText(c, ev))) {
    const task = threadTask(c, ev.channel, ev.thread_ts);
    if (task) await pipeline.learnVisibility(c, read, ev.user, task);
    return;
  }
  if (ev.type !== "app_mention" || ev.thread_ts) return;
  if (!channels.offered(c, ev.channel).some((o) => people.agent(c, o.host)?.owner !== ev.user)) return;
  await channels.learn(c, read, envelope.team_id ?? "", ev.channel, ev.user);
}

type Press = {
  state?: handoffs.Selections;
  user?: { id?: string };
  actions?: { action_id?: string; value?: string }[];
  /** Where the button stands: a `message`, or a `view`, which is a person's Home. */
  container?: { type?: string; channel_id?: string; message_ts?: string };
};
/** Whether someone may stop a task can depend on who is in its channel. */
export async function beforeAction(c: Ctx, read: channels.Read, p: Press): Promise<void> {
  const a = p.actions?.[0],
    task = a?.action_id === "stop" ? tasks.get(c, a.value ?? "") : undefined;
  if (task && p.user?.id) await pipeline.learnVisibility(c, read, p.user.id, task);
}

/** A button on something Hypha posted, or on a person's Home. True when the press settled a question or stopped a task. */
export function onAction(c: Ctx, p: Press): boolean {
  const a = p.actions?.[0],
    user = p.user?.id;
  if (user && a?.action_id === OPEN_HUB) people.stale(c, user);
  if (!user || !a?.value || !a.action_id) return false;
  handoffs.press(c, user, a.action_id, a.value, p.state);
  const list = /^(routine|note|bot)-(?:back|next)$/.exec(a.action_id)?.[1];
  if (list && (list === "bot" || own.on(c, user))) {
    if (/^\d{1,8}$/.test(a.value))
      c.sql.exec(`UPDATE slack_home SET ${list}_page = ? WHERE person = ?`, Number(a.value), user);
    people.stale(c, user);
    return false;
  }
  if (a.action_id === "bot-test" || a.action_id === "bot-remove") {
    (a.action_id === "bot-test" ? bots.test : bots.remove)(c, user, a.value);
    people.stale(c, user);
    return false;
  }
  if (a.action_id === "signin-drop") {
    people.revoke(c, user, a.value);
    people.stale(c, user);
    return false;
  }
  if (a.action_id === "own-on" || a.action_id === "own-off") {
    if (c.own) own.turn(c, user, a.action_id === "own-on" ? "on" : "off");
    people.stale(c, user);
    return false;
  }
  if (a.action_id.startsWith("wait-choose-")) {
    people.stale(c, user);
    return waitingAnswer.press(c, user, a.value);
  }
  if (a.action_id === "stop") return stopTask(c, user, tasks.get(c, a.value), `Stopped by <@${user}>.`).ok;
  const chosen = a.action_id.startsWith("choose-");
  if (a.action_id !== "approve" && a.action_id !== "decline" && !chosen) return false;
  const [id = "", asked = "", n = ""] = a.value.split(" "),
    question = waits.asking(c, id);
  // Buttons can stay in view after they are used. Only those under the question now waiting count.
  if (question.id !== Number(asked)) return false;
  // Slack shows a thread's buttons to those who can read it. A Home may be older than what its person may see now.
  const about = tasks.get(c, id);
  if (p.container?.type === "view" && !(about && pipeline.sees(c, user, about))) return false;
  // The same two buttons ask an owner whether work may run on their host. There, only the owner's press counts.
  if (about?.gate) return !chosen && routing.settle(c, id, user, a.action_id === "approve").ok;
  const text = chosen ? question.choices[Number(n)] : a.action_id === "approve" ? "Approved." : "Declined.";
  return !!text && tasks.answer(c, id, `person:${user}`, text).ok;
}

const HELP = [
  "`/hypha` who is here · `/hypha link <code>` sign a host in as you · `/hypha unlink <label>` take a sign-in back (with no label: every sign-in of yours) · `/hypha forget <agent>` take an agent of yours off the list · `/hypha cancel T-n` stop a task · `/hypha go T-n` or `/hypha go C-n` let a paused thread continue",
  "`/hypha away [owner/name]` prepare handoffs · `/hypha back H-n` ask to finish or take work back",
  "`/hypha hub` the hub in your browser · `/hypha pool` shared hosts · `/hypha usage` who used what · `/hypha price` the price list",
  "In a channel: `/hypha here` what is attached · `/hypha project add|remove owner/name` · `/hypha offer|withdraw <host>` let the people here ask your host · `/hypha pool attach|detach <name>` let the people here use a pool",
].join("\n");

const OPERATOR_HELP =
  "You are an operator of this Hypha: `/hypha unlink @person` takes back every sign-in of theirs, `/hypha unlink @person <label>` the ones with that label.";
const help = (user: string, operators: string[]) => (operators.includes(user) ? `${HELP}\n${OPERATOR_HELP}` : HELP);

/** Every sign-in is taken back: the browsers reading the pipeline page too, and Hypha's own agent acts for them no more. */
function leave(c: Ctx, person: string): void {
  pipeline.signOutAll(c, person);
  own.turn(c, person, "off");
}

/**
 * An operator takes back someone else's sign-ins, all or those with one label: a person who has left, a
 * machine that is lost. It is written down, and the person's Home says who did it. It does not keep anyone out: whoever is still in
 * the Slack workspace can sign in again, since who a person is stays Slack's to say.
 */
function unlinkOther(c: Ctx, by: string, person: string, label: string | undefined, operators: string[]): string {
  if (!operators.includes(by))
    return operators.length
      ? `Only an operator of this Hypha takes back someone else's sign-ins: ${operators.map((o) => `<@${o}>`).join(", ")}. \`/hypha unlink\` with no name takes back your own.`
      : "Nobody can take back someone else's sign-ins here: this Hypha names no operator. Whoever deployed the hub names them in its `OPERATORS` setting.";
  const n = people.revoke(c, person, label);
  if (!label) leave(c, person);
  if (!n) {
    const theirs = people.signIns(c, person).map((s) => `\`${s.label}\``);
    return label && theirs.length
      ? `<@${person}> has no sign-in labelled \`${label}\`. Theirs: ${theirs.join(", ")}.`
      : `<@${person}> has no sign-ins to take back.`;
  }
  tasks.record(c, null, "signins_ended", `person:${by}`, { person, count: n, ...(label && { label }) });
  people.stale(c, person);
  return `Took back ${n} sign-in${n === 1 ? "" : "s"} of <@${person}>'s. Their Home tab says that you did. They can sign in again for as long as they are in this workspace.`;
}

/** Slack may send an address or a link with its own wrapping. What the person typed is what is meant. */
const plain = (text: string) =>
  text.replace(/<mailto:[^|>]+\|([^>]+)>/g, "$1").replace(/<https?:\/\/[^|>]+\|([^>]+)>/g, "$1");

/** `/hypha …`. `channel` is where it was typed. Returns what to tell the person, and what the Worker must still do outside this workspace. */
/** The one word, alone: "stop that habit" is talk between people, and a task stopped by mistake loses its run. */
const stopSaid = (text: string) => /^(stop|cancel)[.!]*$/i.test(text);

function stopTask(c: Ctx, user: string, task: Task | undefined, why: string) {
  if (!task || !pipeline.sees(c, user, task)) return { ok: false as const, message: "That task is not yours to stop." };
  return tasks.stop(c, task.id, `person:${user}`, why);
}

export async function beforeCommand(
  c: Ctx,
  read: channels.Read,
  user: string,
  typed: string,
  channel: string,
): Promise<void> {
  const [verb = "", arg = ""] = plain(typed).trim().split(/\s+/, 2);
  if (verb.toLowerCase() === "project" && channels.isChannel(channel)) return channels.learnName(c, read, channel);
  if (!verb || verb.toLowerCase() === "forget") return directory.learn(c, read);
  if (verb.toLowerCase() !== "cancel" && verb.toLowerCase() !== "go") return;
  const task = tasks.get(c, arg.toUpperCase());
  if (task) await pipeline.learnVisibility(c, read, user, task);
}

/** What `/hypha` alone has to say: trouble showing things in Slack, and who is here. */
function overview(c: Ctx, user: string): string {
  const all = directory.visible(c, user),
    part = partOf(new Set(all.map((a) => a.name)));
  const here = all.filter((a) => (a.here || a.woken) && a.kind !== "standing" && !part(a)); // an agent started by a call can be reached though it is not running
  const failed = first(c, "SELECT v FROM meta WHERE k = 'slack_error'"),
    f = failed ? (JSON.parse(failed.v as string) as { at: number; error: string }) : null;
  const behind = first(
    c,
    `SELECT COUNT(*) AS n, MIN(at) AS since FROM events
    WHERE (task_id IS NOT NULL AND id > ?) OR id IN (SELECT event_id FROM slack_outbox)`,
    cursor(c),
  )!;
  const skip = first(c, "SELECT v FROM meta WHERE k = 'slack_skipped'"),
    k = skip ? (JSON.parse(skip.v as string) as { at: number; task?: string; error: string }) : null;
  const skipped = k?.task ? tasks.get(c, k.task) : undefined;
  const left =
    k && skipped && pipeline.sees(c, user, skipped) && k.at > c.now() - 24 * 60 * 60 * 1000
      ? `:warning: Part of ${k.task}'s thread could not be shown (\`${k.error}\`, ${when(k.at)}).\n`
      : "";
  const quiet =
    left +
    (f
      ? `:warning: Slack refused what Hypha last tried to show (\`${f.error}\`, ${when(f.at)}). Threads are behind until that is put right.\n`
      : Number(behind.n) && Number(behind.since) < c.now() - 120_000
        ? `:warning: ${behind.n} thing${Number(behind.n) === 1 ? " has" : "s have"} not been shown in Slack since ${when(Number(behind.since))}.\n`
        : "");
  return `${quiet}${here.length ? `*Here now*\n${here.map((a) => `• \`${a.name}\` (${a.kind}${runs(a)}, <@${a.owner}>)${a.here || !a.woken ? "" : ` · ${wake.state(a.woken)}`}${a.available ? "" : " · not taking work"}`).join("\n")}` : "Nobody is connected right now."}`;
}

export function onCommand(
  c: Ctx,
  user: string,
  typed: string,
  channel = "",
  operators: string[] = [],
  delivery?: string,
): { text: string; menu?: string; link?: string; pipeline?: boolean } {
  people.sawPerson(c, user);
  people.stale(c, user); // a command may change what their Home shows (a sign-in taken back)
  const text = plain(typed).trim(),
    [verb = "", arg = ""] = text.split(/\s+/, 2);
  let rest = text.slice(verb.length).trim();
  // A retry of a request to finish may arrive after the task ends. Only a fresh command gives the work back.
  if (delivery && /^(away|back)$/i.test(verb) && seen(c, "slash:" + delivery))
    return { text: "Already received. See your handoffs in your direct messages." };
  switch (verb.toLowerCase()) {
    case "away":
      return { text: handoffs.ask(c, user, rest) };
    case "back":
      return { text: handoffs.back(c, user, rest.toUpperCase()) };
    // The Worker opens the menu. When Slack does not take it, the text says the same.
    case "": {
      const now = overview(c, user);
      return { text: `${now}\n${help(user, operators)}`, menu: now };
    }
    case "link":
      return arg ? { text: "", link: arg } : { text: "Give the code the host showed: `/hypha link ABCD-EFGH`" };
    case "unlink": {
      // Slack sends a member ID only when someone picks a person. A typed @name is not a sign-in label.
      if (arg.startsWith("@"))
        return {
          text: "A person is named by picking them from the list Slack shows as you type `@`: a name typed out in full is not read as one. Nothing was taken back.",
        };
      const [, other, label] = rest.match(/^<@([UW][A-Z0-9]+)(?:\|[^>]*)?>(?:\s+(.+))?$/) ?? [];
      if (other && other !== user) return { text: unlinkOther(c, user, other, label, operators) };
      if (other) rest = label ?? ""; // their own name: as if it were not there
      const n = people.revoke(c, user, rest || undefined);
      if (!rest) leave(c, user);
      return {
        text: n
          ? `Took back ${n} sign-in${n === 1 ? "" : "s"}. ${people.signIns(c, user).length} left.`
          : `Nothing to take back. Your sign-ins: ${
              people
                .signIns(c, user)
                .map((s) => `\`${s.label}\``)
                .join(", ") || "none"
            }.`,
      };
    }
    case "forget":
      return {
        text: people.forget(
          c,
          user,
          rest.split(/[\s,]+/).filter(Boolean),
          (name) => directory.visible(c, user, undefined, name)[0],
        ),
      };
    case "cancel": {
      const r = stopTask(c, user, tasks.get(c, arg.toUpperCase()), `Cancelled by <@${user}>.`);
      return {
        text: r.ok
          ? `${r.task.id} ${r.task.state === "canceled" ? "is stopped." : "has been told to stop."}`
          : r.message,
      };
    }
    case "go": {
      const id = arg.toUpperCase();
      if (id.startsWith("C-")) {
        const r = messages.reset(c, id, `person:${user}`);
        return { text: r.ok ? `${id} may continue.` : r.message };
      }
      const task = tasks.get(c, arg.toUpperCase());
      if (!task || !pipeline.sees(c, user, task)) return { text: "That task is not yours to continue." };
      const r = messages.reset(c, task.contextId, `person:${user}`);
      return { text: r.ok ? `${task.contextId} may continue.` : r.message };
    }
    case "project":
    case "offer":
    case "withdraw":
      return { text: channels.command(c, user, channel, verb.toLowerCase(), rest) };
    case "pool":
      return { text: pools.command(c, user, channel, rest) };
    case "here":
      return {
        text: channels.isChannel(channel)
          ? channels.here(
              c,
              channel,
              pools
                .attached(c, channel)
                .map((p) => `\`${p}\``)
                .join(", "),
            )
          : "Type this in a channel to see what is attached to it.",
      };
    case "usage":
      return { text: usage.report(c, user, channels.isChannel(channel) ? channel : null) };
    case "price":
      return { text: usage.priceCommand(c, user, rest, pools.mayPrice(c, user)) };
    case "hub":
    case "pipeline":
      return { text: "", pipeline: true }; // the hub writes the link (hub.ts)
    default:
      return { text: help(user, operators) };
  }
}

// ---------- the Worker's side ----------

/** Is this request from Slack? https://docs.slack.dev/authentication/verifying-requests-from-slack */
export async function fromSlack(req: Request, body: string, secret: string, now = Date.now()): Promise<boolean> {
  const ts = req.headers.get("x-slack-request-timestamp") ?? "",
    sig = req.headers.get("x-slack-signature") ?? "";
  if (!secret || !/^\d+$/.test(ts) || Math.abs(now / 1000 - Number(ts)) > 300) return false;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`v0:${ts}:${body}`)));
  const mine = `v0=${hex(mac)}`;
  if (mine.length !== sig.length) return false;
  let diff = 0;
  for (let i = 0; i < mine.length; i++) diff |= mine.charCodeAt(i) ^ sig.charCodeAt(i);
  return diff === 0;
}
