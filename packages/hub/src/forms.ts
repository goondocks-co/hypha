// The forms Hypha opens in Slack. Slack gives an app three seconds from a press to open one, so a form is made
// from what the hub already knows, and what is typed into it is checked when it comes back.
import * as conversations from "./conversations";
import { first, type Ctx } from "./db";
import * as directory from "./directory";
import * as people from "./people";
import * as pipeline from "./pipeline";
import { escape } from "./slack-text";
import * as tasks from "./tasks";

const plain = (text: string) => ({ type: "plain_text", text, emoji: false });
const FIELD = "text";
type View = Record<string, unknown>;
/** What Slack does with a form that was sent: close it, show what is wrong under a field, or show something else. */
export type Reply =
  { response_action: "errors"; errors: Record<string, string> } | { response_action: "update"; view: View } | null;

const form = (callback_id: string, about: string, title: string, intro: string, label: string): View => ({
  type: "modal",
  callback_id,
  private_metadata: about,
  title: plain(title),
  submit: plain("Send"),
  close: plain("Cancel"),
  blocks: [
    { type: "section", text: { type: "mrkdwn", text: intro } },
    {
      type: "input",
      block_id: FIELD,
      label: plain(label),
      element: { type: "plain_text_input", action_id: FIELD, multiline: true, max_length: 3000 },
    },
  ],
});
const note = (title: string, text: string): View => ({
  type: "modal",
  title: plain(title),
  close: plain("Close"),
  blocks: [{ type: "section", text: { type: "mrkdwn", text } }],
});

/** The question a task last asked a person, as the event that asked it. */
export const asking = (c: Ctx, taskId: string): { id: number; choices: string[] } => {
  const r = first(
    c,
    "SELECT id, data FROM events WHERE task_id = ? AND type IN ('asked', 'gate_asked') ORDER BY id DESC LIMIT 1",
    taskId,
  );
  return { id: Number(r?.id ?? 0), choices: r ? (JSON.parse(String(r.data)).choices ?? []) : [] };
};
/** The task a form on a person's Home is about, while it still waits for that answer and is still theirs to see. */
const waitsFor = (c: Ctx, person: string, id: string, asked: string | undefined) => {
  const t = tasks.get(c, id);
  return t?.state === "input-required" && asking(c, id).id === Number(asked) && pipeline.sees(c, person, t)
    ? t
    : undefined;
};
const byAddress = (c: Ctx, address: string) => {
  const name = first(c, "SELECT name FROM directory WHERE address = ?", address)?.name;
  return name ? people.agent(c, String(name)) : undefined;
};

/** The form a press asks for. Nothing when the button is not one that opens a form. */
export function opens(c: Ctx, person: string, action: string, value: string): View | undefined {
  if (action === "write") {
    const a = byAddress(c, value);
    if (!a || a.owner !== person || !conversations.reachable(a))
      return note(
        "Message a session",
        "That session has ended, or no longer takes messages. Open Home again to see who is here.",
      );
    return form(
      "write",
      value,
      "Message a session",
      `To *${a.name}*${directory.projectOf(a) ? ` · ${escape(directory.projectOf(a))}` : ""}\nThis is a message, not a task. The answer comes in your messages with Hypha.`,
      "Message",
    );
  }
  if (action === "answer") {
    const [id = "", asked] = value.split(" "),
      t = waitsFor(c, person, id, asked);
    if (!t) return note("Answer", "That question has been answered, or its task has ended.");
    return form(
      "answer",
      value,
      `Answer ${id}`,
      (t.checkpoint ? escape(t.question ?? "") : (t.question ?? "")).slice(0, 2900),
      "Your answer",
    );
  }
}

/** A form that was sent. */
export function sent(
  c: Ctx,
  person: string,
  view: {
    callback_id?: string;
    private_metadata?: string;
    state?: { values?: Record<string, Record<string, { value?: string | null }>> };
  },
): Reply {
  const about = view.private_metadata ?? "",
    text = view.state?.values?.[FIELD]?.[FIELD]?.value?.trim() ?? "";
  const wrong = (why: string): Reply => ({ response_action: "errors", errors: { [FIELD]: why } });
  if (!text) return wrong("Write something first.");
  if (view.callback_id === "write") {
    const a = byAddress(c, about);
    if (!a || a.owner !== person || !conversations.reachable(a))
      return wrong("That session has ended, or no longer takes messages. Nothing was sent.");
    conversations.write(c, person, a, text);
    return {
      response_action: "update",
      view: note(
        "Message a session",
        `Sent to *${a.name}*.${a.here ? "" : " It is away now and reads this when it is back."} The answer comes in your messages with Hypha.`,
      ),
    };
  }
  if (view.callback_id === "answer") {
    const [id = "", asked] = about.split(" ");
    if (!waitsFor(c, person, id, asked)) return wrong("That question has been answered, or its task has ended.");
    tasks.answer(c, id, `person:${person}`, text);
  }
  return null;
}
