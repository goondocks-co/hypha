// A person's bots: agents that run at their maker's. Grok Bot is called at an address of its own (wake.ts). Muse has
// none, so it looks in by itself, every so often. What its person has set up is kept here, and Home says from it
// which step is missing. How it is told is one message its person pastes into its chat.
import { isTerminal, type Task } from "@hypha/protocol";
import { first, rows, type Ctx, type Row } from "./db";
import * as directory from "./directory";
import * as people from "./people";
import * as routing from "./routing";
import { escape, when } from "./slack-text";
import * as tasks from "./tasks";
import * as wake from "./wake";

export const MAKERS = { grok: "Grok Bot", muse: "Meta Muse" } as const;
export type Maker = keyof typeof MAKERS;
/** How often a bot that nobody can call may look in, in minutes. */
export const EVERY = [15, 30, 60];
/** A bot that missed this many looks is said to be missing. */
const MISSED = 3;
/** A test this old is not called about again: a new one takes its place. */
const TEST_FRESH_MS = 60 * 60_000;
/** A run that was here this long ago and took nothing takes nothing any more. */
const LEFT_MS = 3 * 60_000;

export interface Bot {
  agent: people.Agent;
  /** Nothing for one that set itself up and that its person has not said more about. */
  maker: Maker | null;
  projects: string[];
  every: number | null;
  /** It has been heard from. */
  came: boolean;
  test?: Task;
}

const FROM = "FROM agents a LEFT JOIN bots b ON b.name = a.name WHERE a.kind = 'cloud' AND a.owner = ?";
const COLS = "SELECT a.name AS agent, a.seen_at, b.maker, b.projects, b.every, b.added_at, b.test";

function read(c: Ctx, r: Row): Bot {
  const agent = people.agent(c, String(r.agent))!,
    test = r.test ? tasks.get(c, String(r.test)) : undefined;
  return {
    agent,
    maker: (r.maker as Maker | null) ?? null,
    projects: r.projects ? JSON.parse(String(r.projects)) : directory.projectsOf(agent),
    every: r.every as number | null,
    came: Number(r.seen_at) > Number(r.added_at ?? 0),
    ...(test && { test }),
  };
}
export const list = (c: Ctx, person: string): Bot[] =>
  rows(c, `${COLS} ${FROM} ORDER BY a.name`, person).map((r) => read(c, r));
export function get(c: Ctx, person: string, name: string): Bot | undefined {
  const r = first(c, `${COLS} ${FROM} AND a.name = ?`, person, name);
  return r && read(c, r);
}

/** Is it started by a call? Otherwise it comes by itself. */
const called = (b: Bot) => (b.maker ? b.maker === "grok" : !!b.agent.woken);
export const needsAddress = (b: Bot) => called(b) && !b.agent.woken;

/** What its person said of it. New, it is on the list from now on, and work can wait for it before it first comes. */
export function save(
  c: Ctx,
  person: string,
  a: { name: string; maker: Maker; projects: string[]; every: number | null },
  isNew: boolean,
): { field: "name"; why: string } | null {
  const was = people.agent(c, a.name);
  if (isNew && was)
    return {
      field: "name",
      why:
        was.owner === person && was.kind === "cloud"
          ? "You have a bot with this name. Press Change beside it."
          : "This name is taken. Choose another one.",
    };
  if (!isNew && !get(c, person, a.name)) return { field: "name", why: "This bot is no longer on your list." };
  if (isNew) {
    const made = people.declare(c, person, { name: a.name, kind: "cloud", available: true });
    if (!made.ok) return { field: "name", why: made.message };
  }
  c.sql.exec(
    `INSERT INTO bots (name, maker, projects, every, added_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (name) DO UPDATE SET maker = excluded.maker, projects = excluded.projects, every = excluded.every`,
    a.name,
    a.maker,
    JSON.stringify(a.projects),
    a.maker === "muse" ? (a.every ?? EVERY[0]!) : null,
    isNew ? c.now() : 0,
  );
  // Nobody calls Muse: an address from when it was said to be another bot is not kept.
  if (a.maker === "muse") wake.set(c, person, a.name, null, null);
  c.sql.exec(
    "UPDATE agents SET card = json_remove(json_set(card, '$.projects', json(?)), '$.project') WHERE name = ?",
    JSON.stringify(a.projects),
    a.name,
  );
  return null;
}

/** Send it a small task, so that its person sees that work reaches it. One that still waits is called about again. */
export function test(c: Ctx, person: string, name: string): void {
  const b = get(c, person, name);
  if (!b?.agent.available) return;
  if (b.test && !isTerminal(b.test.state)) {
    if (c.now() - b.test.createdAt < TEST_FRESH_MS) return wake.again(c, name);
    tasks.close(c, b.test, "canceled", "A newer test took its place.", `person:${person}`);
  }
  const made = routing.open(c, {
    ask: `This is a test from Hypha, to see that work reaches you${b.projects[0] ? `. It counts as work in ${b.projects[0]}, so it is yours to take` : ""}. Change nothing. Claim it as ${name} and complete it with one line that says hello.`,
    createdBy: `person:${person}`,
    channel: null,
    assignee: name,
    project: b.projects[0] ?? null,
  });
  if (made.ok)
    c.sql.exec(
      "INSERT INTO bots (name, test) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET test = excluded.test",
      name,
      made.task.id,
    );
}

/** The open work it has or is offered, beside a test. */
export const work = (c: Ctx, b: Bot): string[] =>
  rows(
    c,
    `SELECT id FROM tasks WHERE ${tasks.OPEN_SQL} AND (holder = ? OR assignee = ?) AND id IS NOT ? ORDER BY created_at`,
    b.agent.name,
    b.agent.name,
    b.test?.id ?? null,
  ).map((r) => String(r.id));

export function remove(c: Ctx, person: string, name: string): void {
  const b = get(c, person, name);
  if (!b || work(c, b).length) return;
  if (b.test && !isTerminal(b.test.state))
    tasks.close(c, b.test, "canceled", "The bot was taken off the list.", `person:${person}`);
  people.forget(c, person, [name], (n) => people.agent(c, n));
}

// ---------- how it stands ----------

export interface Standing {
  /** All is well, or nothing says otherwise. */
  ok: boolean;
  /** What to say of it: one line when all is well, else its steps, and what is wrong. */
  text: string;
  /** The button that leads on: its label, and the form it opens. */
  next?: [label: string, action: "bot-paste" | "bot-address"];
}

export function standing(c: Ctx, b: Bot): Standing {
  const { agent: a, test: t, came } = b,
    name = `\`${a.name}\``,
    status = a.woken?.status ?? null,
    refused = status !== null && status >= 400 && status < 500 && status !== 429,
    trying = !!t && !isTerminal(t.state),
    answered = t?.state === "completed";
  const since = came ? a.seenAt : (t?.createdAt ?? c.now()),
    late = !!b.every && c.now() - since > MISSED * b.every * 60_000;
  const step = (done: boolean | null, words: string) => `${done ? "✓" : done === null ? "○" : "✕"} ${words}`;
  const steps = (o: { knows?: false; calls?: false; test?: string; failed?: true; wrong?: string }) =>
    [
      step(came || (o.knows ?? null), "It knows its name"),
      ...(called(b) ? [step(o.calls ?? (a.woken ? true : null), "Hypha can call it")] : []),
      step(o.failed ? false : answered || null, o.test ?? "It answered a test"),
      ...(o.wrong ? [`:warning: ${o.wrong}`] : []),
    ].join("\n");
  const unpasted = `Nobody named ${name} has come to Hypha yet. Paste the message into its chat.`;
  const show: Standing["next"] = ["Show the message", "bot-paste"];

  if (needsAddress(b)) return { ok: false, text: steps({}), next: ["Continue", came ? "bot-address" : "bot-paste"] };
  if (refused)
    return {
      ok: false,
      text: steps({
        calls: false,
        wrong: `Its address refused the last call (${status}). The address or the key is not right, or its routine is gone.`,
      }),
      next: ["Enter them again", "bot-address"],
    };
  if (a.woken?.away || late) {
    const wrong = !came
      ? unpasted
      : late
        ? `It last looked in ${when(a.seenAt)}. Check that its recurring task is on, and that it may use Hypha without asking you.`
        : `It was called ${wake.WAKE_TRIES} times and did not come. Check that its Hypha routine is on, and that Hypha's tools are set to “Always allow”.`;
    return { ok: false, text: steps({ ...(!came && { knows: false }), wrong }), next: show };
  }
  if (b.maker && !came && !trying) return { ok: false, text: steps({}), next: ["Continue", "bot-paste"] };
  // It was here after the test was sent and has ended since, and the test still waits.
  if (t?.state === "submitted" && a.seenAt > t.createdAt && c.now() - a.seenAt > LEFT_MS)
    return {
      ok: false,
      text: steps({
        wrong: `It came at ${when(a.seenAt)} and left the test lying. Its own app shows what it did then. Paste the message into its chat again if it holds other instructions.`,
      }),
      next: show,
    };
  if (trying) {
    const how = b.every ? `, at its next look (up to ${b.every} minutes)` : "";
    const late = status === 0 || status === 429 || Number(status) >= 500;
    const wrong = late ? "The last call did not get through. Hypha tries again by itself." : undefined;
    return { ok: false, text: steps({ test: `Answering the test${how} …`, ...(wrong && { wrong }) }) };
  }
  if (t && !answered)
    return {
      ok: false,
      text: steps({
        failed: true,
        wrong: `${t.state === "rejected" ? "It declined the last test" : "The last test ended without an answer"}: ${escape((t.result ?? "").slice(0, 300)) || "no reason given"}. Press Test to try again.`,
      }),
    };
  const comes = a.woken ? "Starts when something arrives" : b.every ? `Looks in every ${b.every} minutes` : "";
  const heard = a.here ? "here now" : `last heard from ${when(a.seenAt)}`;
  const facts = [comes, a.available ? "" : "not taking work", heard].filter(Boolean).join(" · ");
  return { ok: true, text: facts[0]!.toUpperCase() + facts.slice(1) };
}

/** What it is, in one line for Home. */
export const title = (b: Bot): string =>
  `*${b.agent.name}*${b.maker ? ` · ${MAKERS[b.maker]}` : ""} · ${b.projects.map((p) => `\`${escape(p)}\``).join(", ") || "any project"}`;

// ---------- what it is told ----------

/** Whether its person must first add Hypha in the bot's own app. One connection there serves all their Grok Bots. */
export const needsConnector = (c: Ctx, person: string, b: Bot): boolean =>
  b.maker === "grok" && !b.came && !list(c, person).some((x) => x.maker !== "muse" && x.came);

const DEAL =
  "deal with every item: answer a message with message; take an offer with claim, do the work, and end it with complete and the result, passing the task id and epoch each time, or say no to it with decline and the reason. An offer says which project it is for; one that names none is for you to judge. Leave no item without an answer. When a person must decide, ask with ask_human and end the run. Pass the ids of what you dealt with as ack.";

/** The message its person pastes into its chat. Pasted again, it changes what is different and repeats nothing. */
export function message(b: Bot, hub: string): string {
  const { name } = b.agent;
  const only = b.projects.length
    ? `Only work in ${b.projects.join(" and ")}, and decline anything else with the reason.`
    : "You may take work in any project.";
  const known = `remember this: in Hypha your name is ${name}, and never another name you find there. ${only} In Hypha, call whoami, then declare as ${name} with kind cloud and available true.`;
  const parts: string[] = [];
  if (b.maker === "muse") {
    // Its connector's own client goes by a name that Cloudflare turns away before the hub sees the call.
    if (!b.came)
      parts.push(
        `Use your built-in Custom Connector feature to add a connector called Hypha. Don't write your own client to sign in, and don't use curl or your cloud computer for it. The server is ${hub}/mcp over remote Streamable HTTP, with OAuth 2.1, PKCE and dynamic client registration. Leave the client ID and secret empty. Send the header User-Agent: Muse-Hypha/1.0 with every request. Start the secure sign-in flow so I can approve it in my browser.`,
      );
    parts.push(b.came ? `R${known.slice(1)}` : `Once it is connected, ${known}`);
    parts.push(
      `Then ${b.came ? "set the recurring task for Hypha to run" : "make a recurring task that runs"} every ${b.every} minutes:\nLook in Hypha. Call whoami, declare and inbox as ${name}. If nothing waits, end without a word to me. Otherwise ${DEAL}`,
    );
  } else {
    parts.push(`R${known.slice(1)}`);
    parts.push(
      `Then, if you have no routine named "Hypha" yet, make one with a webhook trigger and this instruction:\nSomething is waiting for you in Hypha. Call whoami, declare and inbox as ${name}. Then ${DEAL} Then end.`,
    );
  }
  return parts.join("\n\n");
}
