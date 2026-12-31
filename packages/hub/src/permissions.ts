// A permission belongs to one hook, never a task, an inbox or the directory. Only its receipt and
// state survive a restart. The hook renews the wait with its random id, without sending the words again.
import { z } from "zod";
import { MAX_WAIT_MS } from "@hypha/protocol";
import { first, rows, type Ctx } from "./db";
import * as people from "./people";
import { post, press, whereSent, type Send } from "./slack";
import { cut, escape, richText } from "./slack-text";

const question = z.object({
  tool: z.string().min(1),
  input: z.custom<Record<string, unknown>>((v) => !!v && typeof v === "object" && !Array.isArray(v)),
  reason: z.string().optional(),
  worker: z.string().optional(),
  lead: z.string().optional(),
  machine: z.string().min(1),
  project: z.string().min(1),
});

// Shown as it is, apart from what would not be seen: that is written out as `\u{…}`, and so is a backslash that would
// read as such a mark. Line breaks and tabs stay what they are within a value, which stands in a box of its own.
function visible(s: string, breaks = false) {
  return s.replace(/\\(?=u\{)|[\p{C}\p{Default_Ignorable_Code_Point}\p{Z}\u2800]/gu, (ch) =>
    ch === " " || (breaks && (ch === "\n" || ch === "\t"))
      ? ch
      : "\\u{" + ch.codePointAt(0)!.toString(16).toUpperCase() + "}",
  );
}
/** What the harness itself asks its person, as they would read it there. */
function asked(questions: unknown) {
  if (!Array.isArray(questions)) return;
  return questions
    .map((q) =>
      [q?.question, ...(Array.isArray(q?.options) ? q.options : []).map((o: any) => `- ${o?.label}`)].join("\n"),
    )
    .join("\n\n");
}

/** The most of a question that is shown, and so the longest that can be answered in Slack. */
const SHOWN = 10_000;
/** Slack does not wrap code it colours: a longer line runs out of sight. What someone is asked to allow is all in sight. */
const LINE = 80;
type Part = { name: string; text: string; language?: string };
/** The values, each in a box of its own under its name. */
const boxes = (parts: Part[], coloured: (text: string) => boolean) => ({
  type: "rich_text",
  elements: parts.flatMap(({ name, text, language }) => [
    ...(name ? [{ type: "rich_text_section", elements: [{ type: "text", text: name }] }] : []),
    {
      type: "rich_text_preformatted",
      ...(language && coloured(text) && { language }),
      elements: [{ type: "text", text: text || " " }],
    },
  ]),
});

function message(agent: string, id: string, q: z.infer<typeof question>) {
  const owner = q.lead === undefined ? agent : q.lead ? `${agent} (worker of ${q.lead})` : `${agent} (worker)`;
  const who = q.worker ? `${q.worker} (worker of ${owner})` : owner;
  const where = visible(`${who} · ${q.project} · ${q.machine}`);
  const notice =
    q.tool === "AskUserQuestion" ? "A question for you." : q.tool === "ExitPlanMode" ? "A plan is ready." : "";
  const title = visible(notice || `Permission for ${q.tool}`);
  // Each value under its own name, and the name outside the box: nothing in a value can pass for another one.
  const { command, description, ...rest } = q.input;
  // The input's own names stay the input's: what the harness says of it stands apart, last.
  const said: [string, unknown][] = [
    ["command", command],
    ...Object.entries(rest),
    ["description", description],
    ["Why it is asked", notice ? undefined : q.reason],
  ];
  const parts = said
    .filter(([, v]) => v !== undefined)
    .map(([name, v]): Part => {
      const words = typeof v === "string" ? v : notice && name === "questions" && asked(v);
      return {
        name: visible(name),
        text: visible(words || JSON.stringify(v, null, 1), true),
        ...(!words ? { language: "json" } : name === "command" && q.tool === "Bash" && { language: "bash" }),
      };
    });
  const length = parts.reduce((n, p) => n + p.name.length + p.text.length, where.length + title.length);
  const full = length <= SHOWN && parts.length <= 12;
  const buttons = !notice && full && (q.tool !== "Bash" || (typeof command === "string" && !!command.trim()));
  const head = richText([[title.slice(0, 500), ""], where.slice(0, 500)]);
  const kept: Part[] = [];
  let left = SHOWN;
  for (const { name, text, language } of parts.slice(0, 12)) {
    if (left <= 0) break;
    kept.push({
      name: notice && name === (q.tool === "ExitPlanMode" ? "plan" : "questions") ? "" : name.slice(0, 100),
      text: full || text.length <= left ? text : text.slice(0, left) + "…",
      ...(language && { language }),
    });
    left -= text.length;
  }
  const blocks: Record<string, unknown>[] = [
    ...head,
    boxes(kept, (text) => text.split("\n").every((l) => l.length <= LINE)),
  ];
  // Once nothing is asked any more it folds, so that the next question is not below a page of code.
  const over = [
    ...head,
    {
      type: "container",
      title: { type: "plain_text", text: notice ? "What was asked" : "What it asked to do" },
      width: "full",
      is_collapsible: true,
      default_collapsed: true,
      child_blocks: [boxes(kept, () => true)],
    },
  ];
  if (buttons)
    blocks.push({
      type: "actions",
      elements: [press("Allow", "permission-allow", id, "primary"), press("Deny", "permission-deny", id, "danger")],
    });
  const how = buttons ? "" : full ? "Answer at the computer." : "Too long to show in full. Answer at the computer.";
  if (how) blocks.push(...richText([how]));
  // What a screen reader and a notification say: the same words, not only that there are some.
  // Slack takes no more than 4,000 characters of them.
  const words = escape([title, where, ...parts.map((p) => `${p.name}: ${p.text}`)].join("\n"));
  return { buttons, blocks, over, text: (words.length > 3500 ? cut(words, 3500) + "…" : words) + (how && "\n" + how) };
}

// Retain the original words only in memory so the edit can leave them in the DM. If the object
// restarted, the receipt still lets us replace the buttons with the outcome alone.
export type Messages = Map<string, { text: string; blocks: Record<string, unknown>[] }>;
const receipt = (id: string) => "private:" + id;
export const waitKey = (id: string) => "permission:" + id;
const lease = MAX_WAIT_MS + 35_000;

export function nextDue(c: Ctx) {
  return first(c, "SELECT MIN(due) AS at FROM permissions")?.at as number | null;
}

// Only the first press on the actual DM counts. The hook, not the press, confirms the outcome.
export function choose(c: Ctx, person: string, channel: string, ts: string, id: string, choice: string) {
  if (!ts || (choice !== "allow" && choice !== "deny")) return false;
  const taken = first(
    c,
    `UPDATE permissions SET choice=? WHERE id=? AND person=? AND buttons=1
    AND choice IS NULL AND outcome IS NULL AND due>? AND EXISTS (
      SELECT 1 FROM slack_posts WHERE id=? AND channel=? AND ts=?) RETURNING id`,
    choice,
    id,
    person,
    c.now(),
    receipt(id),
    channel,
    ts,
  );
  if (taken) c.notify?.(waitKey(id));
  return !!taken;
}

export function close(c: Ctx, person: string, session: string, end: string, id?: string) {
  const closed = rows(
    c,
    `UPDATE permissions SET outcome=CASE WHEN choice=? THEN choice WHEN ?='computer' THEN 'computer' ELSE 'gone' END, due=?
    WHERE person=? AND session=? AND (? IS NULL OR id=?) AND outcome IS NULL RETURNING id`,
    end,
    end,
    c.now(),
    person,
    session,
    id ?? null,
    id ?? null,
  );
  for (const r of closed) c.notify?.(waitKey(String(r.id)));
}

const outcomes: Record<string, string> = {
  allow: "Allowed.",
  deny: "Denied.",
  computer: "Answered at the computer.",
  gone: "No longer waiting.",
};

// A dead hook leaves its message to the alarm. Retry only edits, never a new copy of a question.
export async function settle(c: Ctx, send: Send, messages: Messages) {
  const now = c.now();
  const due = rows(
    c,
    `UPDATE permissions SET outcome=COALESCE(outcome,'gone'), due=? WHERE due<=?
    RETURNING id,person,agent,outcome`,
    now + 30_000,
    now,
  );
  for (const row of due) {
    const id = String(row.id);
    c.notify?.(waitKey(id));
    const kept = first(c, "SELECT ts, at FROM slack_posts WHERE id=?", receipt(id)),
      age = now - Number(kept?.at ?? 0);
    if (kept && !kept.ts && age < 30_000) continue; // it may still be on its way
    const done = await whereSent(c, send, receipt(id), String(row.person))
      .then(async (sent) => {
        if (!sent) return true;
        const original = messages.get(id),
          ending = `${row.agent} · ${outcomes[String(row.outcome)]}`;
        const text = original ? `${original.text}\n${escape(ending)}` : escape(ending);
        const blocks = [...(original?.blocks ?? []), ...richText([[ending, ""]])];
        const r = await send("chat.update", { ...sent, text, blocks });
        return r.ok || r.error === "message_not_found";
      })
      .catch(() => false);
    if (!done && age < 3_600_000) continue;
    messages.delete(id);
    c.sql.exec("DELETE FROM permissions WHERE id=?", id);
  }
}

export function listed(c: Ctx, person: string, agent: string, session?: string) {
  return first(
    c,
    `SELECT session FROM agents WHERE owner=? AND name=? AND kind IN ('session','worker')
    AND session IS NOT NULL AND (? IS NULL OR session=?) AND json_extract(card,'$.ended') IS NOT 1`,
    person,
    agent,
    session ?? null,
    session ?? null,
  );
}

export async function open(
  c: Ctx,
  send: Send,
  person: string,
  agent: string,
  session: string,
  id: string,
  raw: string,
  messages: Messages,
) {
  const q = question.parse(JSON.parse(raw));
  const { buttons, blocks, over, text } = message(agent, id, q);
  // Reserve before the first await. Even after the question ends its receipt prevents a replay.
  if (
    first(c, "SELECT 1 FROM slack_posts WHERE id=?", receipt(id)) ||
    !first(
      c,
      "INSERT OR IGNORE INTO permissions(id,person,agent,session,buttons,due) VALUES(?,?,?,?,?,?) RETURNING id",
      id,
      person,
      agent,
      session,
      Number(buttons),
      c.now() + lease,
    )
  )
    return false;
  messages.set(id, { text, blocks: over });
  const body = {
    channel: person,
    text,
    blocks,
    unfurl_links: false,
    unfurl_media: false,
  };
  await post(c, send, receipt(id), body, {});
  return true;
}

export function waiting(c: Ctx, person: string, session: string, id: string) {
  return first(
    c,
    `UPDATE permissions SET due=? WHERE id=? AND person=? AND session=? AND outcome IS NULL AND due>?
    RETURNING choice`,
    c.now() + lease,
    id,
    person,
    session,
    c.now(),
  );
}

export function answer(c: Ctx, person: string, session: string, id: string) {
  return first(
    c,
    `SELECT choice FROM permissions WHERE id=? AND person=? AND session=? AND outcome IS NULL AND due>?`,
    id,
    person,
    session,
    c.now(),
  );
}

export async function callPerson(c: Ctx, send: Send, person: string, agent: string, text: string) {
  const session = listed(c, person, agent)?.session;
  if (!session) return false;
  // The same words within ten minutes are the same call, sent again because its answer was lost.
  const id = receipt(await people.sha256(JSON.stringify([person, session, text, Math.floor(c.now() / 600_000)])));
  const body = {
    channel: person,
    text: escape(`${agent} needs you at the computer.\n${visible(text)}`),
    blocks: richText([[`${agent} needs you at the computer.`, ""], visible(text)]),
    unfurl_links: false,
    unfurl_media: false,
  };
  if (await whereSent(c, send, id, person)) return true;
  if (first(c, "SELECT 1 FROM slack_posts WHERE id=?", id)) throw new Error("Delivery unconfirmed");
  await post(c, send, id, body, {});
  return true;
}
