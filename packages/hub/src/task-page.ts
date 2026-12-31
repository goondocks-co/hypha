// One task on the hub's own pages: all of what was asked, what it waits for with the buttons for it, what came of it, and
// what happened. What is pressed or typed here goes through the functions that take it from a person's Home in Slack
// (slack.ts, forms.ts), so who may do what, and that a question is answered once, is decided there.
import { isTerminal, type Task } from "@hypha/protocol";
import { esc } from "@hypha/ui";
import * as changes from "./changes";
import { first, rows, type Ctx } from "./db";
import * as forms from "./forms";
import * as handoffs from "./handoffs";
import * as markdown from "./markdown";
import type { Sent, Wrong } from "./mine";
import * as own from "./own";
import * as people from "./people";
import * as pipeline from "./pipeline";
import * as slack from "./slack";
import * as tasks from "./tasks";

const form = (f: Sent, inside: string, cls = "") =>
  `<form method="post" action="/pipeline/do"${cls && ` class="${cls}"`}>${Object.entries(f)
    .map(([k, v]) => `<input type="hidden" name="${k}" value="${esc(v)}">`)
    .join("")}${inside}</form>`;
const press = (label: string, action: string, value: string, cls = "") =>
  form({ do: "task-press", press: action, about: value }, `<button${cls && ` class="${cls}"`}>${esc(label)}</button>`);
const write = (act: string, about: string, label: string, button: string, wrong?: Wrong) => {
  const mine = wrong?.sent.do === act ? wrong.sent : undefined;
  return form(
    { do: act, about, once: mine?.once ?? crypto.randomUUID() },
    `<textarea name="text" rows="2" maxlength="3000" required aria-label="${label}" placeholder="${label}">${esc(mine?.text ?? "")}</textarea><button class="go">${button}</button>`,
    "write",
  );
};

const NONE = {
  title: "Task",
  body: '<p class="alert">There is no such task, or it is not yours to see.</p>',
  live: false,
};
/** `live`: nothing can be typed on it, so it may be loaded again by itself. */
export function render(c: Ctx, person: string, workspace: string, id: string, wrong?: Wrong) {
  const t = tasks.get(c, id);
  if (!t || !pipeline.sees(c, person, t)) return NONE;
  const prose = (s: string) => `<div class="prose">${markdown.html(named(c, s))}</div>`,
    // What someone says yes to is shown to the letter: a mark in it can be part of a command.
    exact = (s: string) => `<div class="prose exact">${esc(named(c, s))}</div>`,
    link = (x: Task) => `<a class="id" href="/pipeline?view=task&amp;id=${x.id}">${x.id}</a>`,
    when = (at: number) =>
      new Date(at).toLocaleString("en-US", {
        timeZone: own.zone(c, person) ?? "UTC",
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      });
  const th = first(c, "SELECT channel, thread_ts FROM slack_threads WHERE context_id = ?", t.contextId),
    parent = t.parentId ? tasks.get(c, t.parentId) : undefined,
    parts = rows(c, "SELECT id FROM tasks WHERE parent_id = ? ORDER BY rowid", t.id).map((r) =>
      tasks.get(c, String(r.id))!,
    );
  const facts = [
    t.project && esc(t.project),
    t.lease || t.assignee ? `on ${esc(t.lease?.holder ?? t.assignee!)}` : isTerminal(t.state) ? "" : "no host yet",
    parent && `part of ${link(parent)}`,
    th?.thread_ts &&
      `<a href="${esc(pipeline.threadLink(workspace)(String(th.channel), String(th.thread_ts)))}" rel="noreferrer">Thread in Slack</a>`,
  ].filter(Boolean);
  const asks = t.state === "input-required" || t.state === "auth-required",
    { id: asked, choices } = forms.asking(c, t.id),
    about = `${t.id} ${asked}`,
    owner = t.gate ? people.agent(c, t.gate)?.owner : undefined;
  const yesNo = `<div class="answers">${press("Approve", "approve", about, "go")}${press("Decline", "decline", about, "danger")}</div>`;
  const question = !asks
    ? ""
    : `<section class="card asks"><h2>${t.state === "auth-required" ? "Waiting for a yes or no" : "Waiting for an answer"}</h2>${exact(t.question ?? "")}${
        t.gate && owner !== person
          ? `<p class="dim">Only ${esc(owner ? people.nameOf(c, owner) : "the host’s owner")} can decide this.</p>`
          : t.state === "auth-required"
            ? yesNo
            : `${choices.length ? `<div class="answers">${choices.map((x, i) => press(x, `choose-${i}`, `${about} ${i}`)).join("")}</div>` : ""}${write("task-answer", about, choices.length ? "Or answer in your own words" : "Your answer", "Answer", wrong)}`
      }</section>`;
  // Changes are asked for in the thread, whichever task of it this is. A part has none of its own.
  const now = t.parentId ? t : (tasks.current(c, t.contextId) ?? t);
  const changing =
    now.id === t.id ? "" : `<p>Changes to this are in ${link(now)}: ${esc(slack.stateWords(c, now))}.</p>`;
  const stop =
    !isTerminal(t.state) && t.stopBy === null
      ? `<details><summary>Stop this task</summary><div class="answers">Its agent is told to stop and gets a minute to report. ${press("Stop it", "stop", t.id, "danger")}</div></details>`
      : "";
  const told = slack.told(c, t);
  return {
    title: t.id,
    live: !isTerminal(t.state) && !asks,
    body: `<div class="task"><p>${pipeline.tag(slack.stateWords(c, t), t.state === "completed" ? "ok" : t.state === "failed" ? "bad" : asks ? "warn" : "")} ${facts.join(" · ")}</p>
${wrong ? `<p class="alert">${esc(wrong.words)}</p>` : ""}${question}
<section class="card"><h2>Asked</h2>${(t.state === "auth-required" ? exact : prose)(t.checkpoint ? handoffs.about(c, t) : t.ask)}</section>
${t.result !== null ? `<section class="card"><h2>Result</h2>${t.result ? prose(t.result) : '<p class="dim">It ended without words.</p>'}${changing}${now.id === t.id && changes.changeable(t) ? write("task-change", t.id, "Ask for changes to this", "Ask", wrong) : ""}</section>` : ""}
${parts.length ? `<section class="card"><h2>Parts</h2>${parts.map((p) => `<p>${link(p)} ${pipeline.tag(slack.stateWords(c, p))} ${esc(named(c, handoffs.about(c, p)).slice(0, 200))}</p>`).join("")}</section>` : ""}
<section class="card"><h2>What happened</h2><dl class="told">${told.map((x) => `<dt>${when(x.at)}</dt><dd>${prose(x.lead)}${x.body ? (x.exact ? exact : prose)(x.body) : ""}</dd>`).join("")}</dl></section>
${stop}</div>`,
  };
}
/** People by name. Nothing else is changed: what someone says yes to is what was asked, to the letter. */
const named = (c: Ctx, s: string) => s.replace(/<@([A-Z0-9]+)>/g, (_, id) => people.nameOf(c, id));

const OVER = "That question has been answered, or its task has ended.";
/** Which task something sent from its page is about, or null when it is not from there. */
export const about = (sent: Sent): string | null =>
  /^task-(press|answer|change)$/.test(sent.do ?? "") ? (sent.about ?? "").split(" ")[0]! : null;
/** Do it. What comes back is what is wrong. */
export function act(c: Ctx, person: string, sent: Sent): string | undefined {
  const value = sent.about ?? "";
  if (sent.do === "task-press") {
    if (!/^(approve|decline|stop|choose-\d+)$/.test(sent.press ?? "")) return OVER;
    const done = slack.onAction(c, {
      user: { id: person },
      container: { type: "view" },
      actions: [{ action_id: sent.press!, value }],
    });
    return done ? undefined : OVER;
  }
  const reply = forms.sent(c, person, {
    id: `web-${sent.once ?? ""}`,
    callback_id: sent.do === "task-change" ? "change" : "answer",
    private_metadata: value,
    state: { values: { text: { text: { value: sent.text ?? "" } } } },
  });
  return reply?.response_action === "errors" ? Object.values(reply.errors)[0] : undefined;
}
