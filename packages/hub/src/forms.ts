// The forms Hypha opens in Slack. Slack gives an app three seconds from a press to open one, so a form is made
// from what the hub already knows, and what is typed into it is checked when it comes back.
import type { Given } from "@hypha/protocol";
import * as bots from "./bots";
import * as changes from "./changes";
import * as card from "./card";
import * as channels from "./channels";
import * as conversations from "./conversations";
import { first, rows, type Ctx } from "./db";
import * as directory from "./directory";
import * as handoffs from "./handoffs";
import * as leads from "./leads";
import * as markdown from "./markdown";
import * as own from "./own";
import * as people from "./people";
import * as pipeline from "./pipeline";
import { seen } from "./retention";
import * as routing from "./routing";
import { escape, typed as spoken, when } from "./slack-text";
import * as tasks from "./tasks";
import * as waiting from "./waiting";
import { give, OVER } from "./waiting-answer";
import * as wake from "./wake";

const plain = (text: string) => ({ type: "plain_text", text, emoji: false });
const short = (text: string, most = 75) => (text.length > most ? `${text.slice(0, most - 1)}…` : text);
const section = (text: string) => ({ type: "section", text: { type: "mrkdwn", text: text.slice(0, 3000) } });
const context = (text: string) => ({ type: "context", elements: [{ type: "mrkdwn", text }] });
const button = (label: string, action_id: string, value: string, primary = false) => ({
  type: "button",
  text: plain(label),
  action_id,
  value,
  ...(primary && { style: "primary" }),
});
const option = (text: string, value: string) => ({ text: plain(short(text)), value });
type Option = ReturnType<typeof option>;
const select = (action_id: string, options: Option[], initial?: Option, placeholder = "Choose", first = 0) => ({
  type: "static_select",
  action_id,
  placeholder: plain(placeholder),
  // Slack takes a hundred in one list, and a hundred groups of a hundred. `first`: how many stand apart at the top.
  ...(first && options.length > first
    ? {
        option_groups: [
          { label: plain("Lately"), options: options.slice(0, first) },
          ...(options.length - first > 100
            ? grouped(options.slice(first)).slice(0, 99)
            : [{ label: plain("All others"), options: options.slice(first) }]),
        ],
      }
    : options.length > 100
      ? { option_groups: grouped(options) }
      : { options }),
  ...(initial && { initial_option: initial }),
});
/** Projects by their owner, or in plain hundreds when there are too many owners. The list can be typed into. */
function grouped(options: Option[]) {
  const pages = Array.from({ length: Math.ceil(options.length / 100) }, (_, i) =>
    options.slice(i * 100, (i + 1) * 100),
  );
  const by = new Map<string, Option[]>();
  for (const o of options) {
    const owner = o.value.split("/")[0]!;
    by.set(owner, [...(by.get(owner) ?? []), o]);
  }
  const groups = [...by].flatMap(([owner, all]) =>
    Array.from({ length: Math.ceil(all.length / 100) }, (_, i) => ({
      label: plain(short(owner)),
      options: all.slice(i * 100, (i + 1) * 100),
    })),
  );
  if (groups.length <= 100) return groups;
  return pages.slice(0, 100).map((all) => ({ label: plain(short(`From ${all[0]!.value}`)), options: all }));
}
const input = (block_id: string, label: string, element: object, hint = "", tells = false) => ({
  type: "input",
  block_id,
  label: plain(label),
  element,
  ...(hint && { hint: plain(hint) }),
  ...(tells && { dispatch_action: true }),
});
/** The most that can be typed into a form. */
const LONGEST = 3000;
const writing = (label: string, text = "", hint = "", longest = LONGEST) =>
  input(
    FIELD,
    label,
    {
      type: "plain_text_input",
      action_id: FIELD,
      multiline: true,
      max_length: longest,
      ...(text && { initial_value: text }),
    },
    hint,
  );

const FIELD = "text";
type View = Record<string, unknown>;
type Chosen = {
  selected_time?: string | null;
  selected_options?: { value: string }[];
  value?: string | null;
  selected_option?: { value?: string } | null;
};
/** A form as Slack sends it back, when it is sent and when something in it is pressed. */
export type Shown = {
  hash?: string;
  id?: string;
  type?: string;
  callback_id?: string;
  private_metadata?: string;
  state?: { values?: Record<string, Record<string, Chosen>> };
};
/** What Slack does with a form that was sent: close it, show what is wrong under a field, or show something else. */
export type Reply =
  { response_action: "errors"; errors: Record<string, string> } | { response_action: "update"; view: View } | null;

const modal = (title: string, blocks: object[], more: View = {}): View => ({
  type: "modal",
  title: plain(title),
  close: plain(more.submit ? "Cancel" : "Close"),
  ...more,
  blocks,
});
const form = (callback_id: string, about: string, title: string, intro: string, label: string): View =>
  modal(title, [section(intro), writing(label)], { callback_id, private_metadata: about, submit: plain("Send") });
const note = (title: string, text: string): View => modal(title, [section(text)]);
/** That it went out, with the words as they came: what a form lost on the way is seen at once. */
const gone = (title: string, a: people.Agent, said: string[], more = "", away = !a.here): View =>
  modal(title, [
    section(`Sent to *${a.name}*.${away ? " It is away now and reads this when it is back." : ""}${more}`),
    ...said.map((text) => ({ type: "section", text: { type: "plain_text", text, emoji: false } })),
  ]);

/** What stands in a form's fields, by the name of the field. */
const filled = (view: Shown): Record<string, string> =>
  Object.fromEntries(
    Object.values(view.state?.values ?? {})
      .flatMap((block) => Object.entries(block))
      .map(([name, v]) => [name, v.selected_option?.value ?? v.value?.trim() ?? ""]),
  );
/** Under a field Slack shows plain text: no mentions, and no marks around a name. */
const bare = (c: Ctx, text: string) =>
  text
    .replace(/<@([A-Z0-9]+)>/g, (_, id) => people.nameOf(c, id))
    .replace(/<#([A-Z0-9]+)>/g, (_, id) => (channels.named(c, id) ? `#${channels.named(c, id)!.name}` : "that channel"))
    .replaceAll("`", "");

/** The task a form on a person's Home is about, while it still waits for that answer and is still theirs to see. */
const waitsFor = (c: Ctx, person: string, id: string, asked: string | undefined) => {
  const t = tasks.get(c, id);
  return t?.state === "input-required" && waiting.asking(c, id).id === Number(asked) && pipeline.sees(c, person, t)
    ? t
    : undefined;
};

// ---------- Start work ----------

// No agent, project or channel can have these names.
const ONLY_ME = "-me",
  ANY = "-any";
/** How much a form asks Slack at one time, and for how long. It has to be open within three seconds. What was answered is
 * kept for some minutes, so the next choice in the form goes on with the rest. */
const READS = 40,
  READ_MS = 1_200;

/** Channels this person's work could show in, likeliest first: where they typed, where they opened work before, those
 * of the projects they have, and then the others with something attached. */
function near(c: Ctx, person: string, typed: string): string[] {
  const own = rows(
    c,
    "SELECT channel FROM tasks WHERE created_by = ? AND channel IS NOT NULL GROUP BY channel ORDER BY MAX(created_at) DESC LIMIT 20",
    `person:${person}`,
  );
  const have = new Set(carried(people.agentsOf(c, person).map((n) => people.agent(c, n))).map((p) => p.toLowerCase()));
  const attached = rows(c, "SELECT channel, project FROM channel_projects ORDER BY at, rowid"),
    mine = attached.filter((r) => have.has(String(r.project).toLowerCase()));
  const offered = rows(c, "SELECT channel FROM channel_hosts UNION SELECT channel FROM channel_pools ORDER BY channel");
  return [...new Set([typed, ...[...own, ...mine, ...attached, ...offered].map((r) => String(r.channel))])].filter(
    channels.isChannel,
  );
}
/** The projects these hosts carry and these sessions are in. */
const carried = (list: (people.Agent | undefined)[]) =>
  list
    .flatMap((a) =>
      a?.kind === "host" && Array.isArray(a.card.projects) ? a.card.projects.map(String) : [directory.projectOf(a)],
    )
    .filter(Boolean);
const bothIn = (c: Ctx, person: string, ch: string) =>
  !!channels.named(c, ch)?.member && channels.inChannel(c, ch, person);
/** Of those, the ones both the person and Hypha are in, as many as fit in a list. */
const places = (c: Ctx, person: string, typed: string) =>
  near(c, person, typed)
    .filter((ch) => bothIn(c, person, ch))
    .slice(0, 99);

/** Of these, the ones this person had work or a session in most recently, the latest first. A host carries every folder
 * it was given, so the few that are in use would be lost among them. */
function lately(c: Ctx, person: string, all: Option[]): Option[] {
  const worked = rows(
    c,
    "SELECT project, MAX(created_at) AS at FROM tasks WHERE created_by = ? AND project IS NOT NULL GROUP BY project COLLATE NOCASE",
    `person:${person}`,
  ).map((r) => ({ project: String(r.project), at: Number(r.at) }));
  const open = people
    .agentsOf(c, person)
    .map((n) => people.agent(c, n))
    .filter((a) => a?.kind === "session")
    .map((a) => ({ project: directory.projectOf(a), at: a!.seenAt }));
  const names = [...worked, ...open].sort((a, b) => b.at - a.at).map((x) => x.project.toLowerCase());
  return [...new Set(names)].flatMap((p) => all.find((o) => o.value.toLowerCase() === p) ?? []).slice(0, 6);
}
/** Projects there is a machine or a session of theirs for, or that a channel of theirs brings. */
function projects(c: Ctx, person: string, open: string[]): Option[] {
  // Someone else's machine is offered to the channel, not all it carries: `visible` leaves out what is not shared.
  const hosts = open.flatMap((ch) =>
    channels.offered(c, ch).map((o) => directory.visible(c, person, undefined, o.host)[0]),
  );
  const all = carried([...people.agentsOf(c, person).map((n) => people.agent(c, n)), ...hosts]);
  const by = new Map([...open.flatMap((ch) => channels.projects(c, ch)), ...all].map((p) => [p.toLowerCase(), p]));
  return [...by.values()]
    .filter((p) => p.length <= 150)
    .sort((a, b) => a.localeCompare(b))
    .map((p) => option(p, p));
}

/** Who may take this work now: machines first, then open sessions in the project. */
function takers(c: Ctx, person: string, project: string, channel: string | null): Option[] {
  const whose = (a: people.Agent) => (a.owner === person ? "" : ` · ${people.nameOf(c, a.owner)}’s`);
  const machines = routing
    .candidates(c, { person, channel }, project, [])
    // A pool may take work on a project it does not show this person. Then Hypha chooses it without the list saying so.
    .filter((x) => directory.visible(c, person, project, x.host.name).length)
    .map((x) => option(`${x.host.name}${x.gate ? `${whose(x.host)}, who is asked first` : ""}`, x.host.name));
  const sessions = directory
    .leads(directory.visible(c, person, project))
    .filter((a) => a.here && a.available && directory.projectOf(a).toLowerCase() === project.toLowerCase())
    .sort((a, b) => Number(b.owner === person) - Number(a.owner === person))
    .map((a) => option(`${a.name} (${a.owner === person ? "your open session" : `open session${whose(a)}`})`, a.name));
  return [...machines, ...sessions];
}

/** What a form to start work keeps with it: the channel it was opened in and, when it was opened from a message, which
 * one and what of it could not be taken along. */
const origin = (about = "") => {
  const [channel = "", source = "", left = ""] = about.split(" ");
  return { channel, source, left };
};

function startForm(c: Ctx, person: string, about: string, now: Record<string, string> = {}): View {
  const { channel: typed, source, left } = origin(about);
  const lost = [
    left.includes("c") && "The message is longer than a form takes: its end is missing here.",
    left.includes("f") && "Files in the message are not taken along.",
  ].filter(Boolean);
  const open = places(c, person, typed),
    all = projects(c, person, open);
  if (!all.length)
    return note(
      "Start work",
      "There is no project to choose yet. A host with a sign-in of yours brings its projects once `hypha-host` runs there. For everyone in a channel, `/hypha project add owner/name` typed there attaches one.",
    );
  const recent = lately(c, person, all);
  const here = [option("Only to me", ONLY_ME), ...open.map((ch) => option(`#${channels.named(c, ch)!.name}`, ch))];
  const attached = channels.projects(c, typed);
  const project = all.find((o) => o.value === (now.project ?? (attached.length === 1 ? attached[0] : "")));
  const place = here.find((o) => o.value === (now.place ?? typed)) ?? here[0]!;
  const channel = place.value === ONLY_ME ? null : place.value;
  const who = [option("Let Hypha choose", ANY), ...(project ? takers(c, person, project.value, channel) : [])].slice(
    0,
    100,
  );
  return modal(
    "Start work",
    [
      writing("What do you want done?", source && now.text, lost.join(" ")),
      input(
        "project",
        "Project",
        select("project", [...new Set([...recent, ...all])], project, "Choose a project", recent.length),
        "",
        true,
      ),
      // A new block for each project and place, so that a choice which no longer applies is not kept.
      input(
        `who ${project?.value ?? ""} ${place.value}`,
        "Who does it",
        select("who", who, who[0]),
        project ? "A session is offered the work and can say no." : "Choose a project to see its hosts and sessions.",
      ),
      input("place", "Where it shows", select("place", here, place), "", true),
    ],
    { callback_id: "start", private_metadata: about, submit: plain("Start") },
  );
}

function start(c: Ctx, person: string, view: Shown): Reply {
  const { text = "", project = "", who = ANY, place = ONLY_ME } = filled(view);
  const wrong = (field: string, why: string): Reply => ({
    response_action: "errors",
    errors: { [Object.entries(view.state?.values ?? {}).find(([, v]) => field in v)?.[0] ?? FIELD]: bare(c, why) },
  });
  if (!text) return wrong(FIELD, "Write what you want done.");
  if (!project) return wrong("project", "Choose a project.");
  if (place !== ONLY_ME && !bothIn(c, person, place))
    return wrong("place", "Slack did not confirm that you and Hypha are both in that channel. Nothing was started.");
  const channel = place === ONLY_ME ? null : place;
  // The list can be older than what is chosen beside it, and than the machine's own word.
  if (who !== ANY && !takers(c, person, project, channel).some((o) => o.value === who))
    return wrong("who", `${who} cannot take work on ${project} there now. Choose again. Nothing was started.`);
  const made = routing.open(c, {
    ask: text,
    createdBy: `person:${person}`,
    channel,
    assignee: who === ANY ? null : who,
    project,
  });
  if (!made.ok) return wrong("who", `${made.message} Nothing was started.`);
  const t = made.task,
    from = origin(view.private_metadata);
  // The card links to the message only where those who read the card can read that too.
  const source = from.source && (!channel || channel === from.channel) ? `${from.channel} ${from.source}` : null;
  if (channel || source)
    c.sql.exec(
      "INSERT INTO slack_threads (context_id, channel, opened_by, source) VALUES (?, ?, ?, ?)",
      t.id,
      channel ?? person,
      `person:${person}`,
      source,
    );
  const stands = t.gate
    ? `waits for a yes from <@${people.agent(c, t.gate)?.owner}>, whose host \`${t.gate}\` is`
    : t.assignee
      ? `is offered to \`${t.assignee}\``
      : "waits to be taken";
  return {
    response_action: "update",
    view: note(
      "Start work",
      `*${t.id}* ${stands}. Follow it ${channel ? `in <#${channel}>` : "in your messages with Hypha"}. You are mentioned when it needs you and when it has ended.`,
    ),
  };
}

/** A message as Slack gives it to an app that is used from the message's own menu. */
export type Message = {
  ts?: string;
  thread_ts?: string;
  text?: string;
  files?: unknown[];
  blocks?: unknown[];
  attachments?: { pretext?: string; title?: string; text?: string; fallback?: string; blocks?: unknown[] }[];
};
const mentioned = (m: Message) => [...words(m).matchAll(/<@([UW][A-Z0-9]+)/g)].map((x) => x[1]!);
/** The words that blocks show, a line for each part. What stands on a button says nothing of the message. */
const shown = (blocks: unknown): string => {
  const said = (x: any): string => {
    if (typeof x === "string") return x;
    if (Array.isArray(x)) return x.map(said).join("");
    if (x?.type === "user") return `<@${x.user_id}>`;
    // What was typed, as it was typed: the rest of this is in Slack's own markup.
    if (x?.type === "text") return escape(String(x.text ?? ""));
    if (x?.type === "link") return `<${x.url}${x.text ? `|${escape(String(x.text))}` : ""}>`;
    if (!x || x.type === "button") return "";
    const parts = [x.text ?? x.url, ...(x.elements ?? []), ...(x.fields ?? [])].map(said).filter((y) => y.trim());
    // What a line is made of stands beside each other; everything else is a line of its own.
    return ["rich_text_section", "rich_text_quote", "rich_text_preformatted"].includes(x.type)
      ? (x.elements ?? []).map(said).join("")
      : parts.join("\n");
  };
  return (Array.isArray(blocks) ? blocks : [])
    .map(said)
    .filter((y) => y.trim())
    .join("\n");
};
/** A line without what only marks it up: the same words can be marked up in more than one way. */
const plainly = (line: string) => line.toLowerCase().replace(/[\s*_~`•]/g, "");
/** The message in words. One an app posted may say a part of it, or everything, in blocks or in what is attached. */
const words = (m: Message) => {
  const all: string[] = [],
    had = new Set<string>();
  /** What is not there yet, line by line. */
  const add = (more: string) => {
    const lines = more.split("\n").filter((line) => !plainly(line) || !had.has(plainly(line)));
    if (!lines.some(plainly)) return;
    all.push(lines.join("\n").trim());
    for (const line of lines) had.add(plainly(line));
  };
  const text = m.text?.trim() ?? "";
  add(text);
  // Slack gives what was typed as text and as rich text both, each spelled its own way.
  add(shown(text && Array.isArray(m.blocks) ? m.blocks.filter((b: any) => b?.type !== "rich_text") : m.blocks));
  for (const a of m.attachments ?? []) {
    const parts = [[a.pretext, a.title, a.text].filter(Boolean).join("\n"), shown(a.blocks)].filter(Boolean);
    for (const part of parts.length ? parts : [a.fallback ?? ""]) add(part);
  }
  return all.join("\n\n");
};
/** Who a message names, to be asked for before the form shows their names. */
export const named = (m: Message) => [...new Set(mentioned(m))];
/** What Slack calls the entry in a message's own menu (`callback_id` in the app's manifest). */
export const HAND = "hand";
/** "Hand to Hypha" on a message: the form to start work, with what the message says. */
export function hand(c: Ctx, person: string, channel: string, m: Message): View {
  const text = spoken(words(m), (p) => people.nameOf(c, p)).trim();
  // Slack counts a character outside the first plane as two, as a string here does. One is not cut in half.
  const fits = text.slice(0, LONGEST).replace(/[\uD800-\uDBFF]$/, "");
  const left = `${fits.length < text.length ? "c" : ""}${m.files?.length ? "f" : ""}`;
  const about = `${channel} ${m.thread_ts ?? m.ts ?? ""} ${left}`.trim();
  return startForm(c, person, about, { text: fits });
}

// ---------- I'm stepping away ----------

const STAY = "-";
const AWAY = "I’m stepping away";
/** Slack takes a hundred blocks in a form. */
const MOST = 90;

function awayForm(c: Ctx, person: string): View {
  const all = handoffs.movable(c, person).sort((a, b) => byName(a.lead.name, b.lead.name)),
    can = all.filter((s) => s.hosts.length);
  if (!all.length) return note(AWAY, "None of your sessions is open and can be reached. There is nothing to prepare.");
  if (!can.length)
    return note(
      AWAY,
      "None of your hosts that is here can take over a session of yours. A host can when it takes work and has the session’s project.",
    );
  const none = all.filter((s) => !s.hosts.length).map((s) => `*${s.lead.name}*`);
  return modal(
    AWAY,
    [
      section("Each session pushes its work and says what comes next. Nothing moves until you press Move."),
      ...can.slice(0, MOST).map(({ lead, address, project, hosts }) => {
        const options = [
          ...hosts.slice(0, 98).map((h) => option(h.same ? `${h.name} (the same host)` : h.name, h.name)),
          option("Leave it where it is", STAY),
        ];
        return input(
          address,
          `${lead.name} · ${project}`,
          select("host", options, hosts[0]!.same ? options.at(-1) : options[0]),
          short(lead.working_on ?? "", 150),
        );
      }),
      ...(can.length > MOST
        ? [context(`and ${can.length - MOST} more. \`/hypha away owner/name\` asks all those in one project.`)]
        : []),
      ...(none.length ? [context(short(`No host of yours that is here can take over ${none.join(", ")}.`, 2000))] : []),
    ],
    { callback_id: "away", submit: plain("Prepare") },
  );
}

function away(c: Ctx, person: string, view: Shown): Reply {
  const picked = new Map(
    Object.entries(view.state?.values ?? {}).flatMap(([address, block]) => {
      const host = block.host?.selected_option?.value;
      return host && host !== STAY ? [[address, host] as const] : [];
    }),
  );
  if (!picked.size)
    return {
      response_action: "errors",
      errors: {
        [Object.keys(view.state?.values ?? {})[0] ?? FIELD]: "Choose a host for at least one session, or cancel.",
      },
    };
  return { response_action: "update", view: note(AWAY, handoffs.ask(c, person, "", picked)) };
}

// ---------- Who's working on what ----------

const TEAM = "Who’s working on what";
const TEAM_SHOWN = 45;
function team(c: Ctx, person: string, project = ""): View {
  const seen = directory.visible(c, person),
    owners = new Map(seen.map((a) => [a.name, a.owner]));
  const all = leads.roster(c, person, seen, () => "").filter((a) => a.state !== "quiet" && a.project);
  const names = new Map(all.map((a) => [a.project.toLowerCase(), a.project]));
  const options = [
    option("All projects", ANY),
    ...[...names.values()].sort((a, b) => a.localeCompare(b)).map((p) => option(p, p)),
  ];
  const chosen = options.find((o) => o.value.toLowerCase() === project.toLowerCase()) ?? options[0]!;
  const list = all
    .filter((a) => chosen.value === ANY || a.project.toLowerCase() === chosen.value.toLowerCase())
    .sort(
      (a, b) =>
        Number(b.state === "here") - Number(a.state === "here") ||
        a.project.localeCompare(b.project) ||
        byName(a.name, b.name),
    );
  return modal(
    TEAM,
    [
      ...(names.size > 1
        ? [{ type: "actions", block_id: "team", elements: [select("team-project", options, chosen)] }]
        : []),
      ...list
        .slice(0, TEAM_SHOWN)
        .map((a) =>
          section(
            leads.inSlack(a, [
              a.whose === "yours" ? "yours" : `<@${owners.get(a.name)}>`,
              a.state !== "here" && `away, last heard from ${when(a.heard)}`,
              a.said && a.work && `said ${when(a.said)}`,
            ]),
          ),
        ),
      ...(list.length
        ? []
        : [
            section(
              "_No session is open that you can see. You see your own, and those of people in a project’s channel._",
            ),
          ]),
      ...(list.length > TEAM_SHOWN
        ? [context(`and ${list.length - TEAM_SHOWN} more. Choose a project above, or open \`/hypha hub\`.`)]
        : []),
    ],
    { callback_id: "team" },
  );
}
/** Names in the order a person reads them: web-2 before web-10. */
export const byName = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true });

// ---------- the menu, and a person's sign-ins ----------

/** Pressing a button that leads to the hub. Its link is used up then, so Home gets a new one. */
export const OPEN_HUB = "open-hub";
/** What a button under an answer of Hypha's own agent can open: a page of the hub, or the form of that name. On the hub's
 * own page `view` is where the same is found. */
export const PLACES: Record<string, { label: string; view: string; form?: true }> = {
  hub: { label: "Open hub", view: "board" },
  leads: { label: "Leads", view: "leads" },
  agreements: { label: "Agreements", view: "agreements" },
  finished: { label: "Finished work", view: "finished" },
  hosts: { label: "Hosts", view: "hosts" },
  routines: { label: "Routines", view: "routines" },
  memory: { label: "Memory", view: "memory" },
  bots: { label: "Bots", view: "bots" },
  settings: { label: "Hub settings", view: "settings" },
  start: { label: "Start work", view: "board", form: true },
  away: { label: "I’m stepping away…", view: "leads", form: true },
  link: { label: "Sign a host in", view: "link", form: true },
  signins: { label: "Your sign-ins", view: "hosts", form: true },
  "routine-add": { label: "Add routine", view: "routines", form: true },
  "note-add": { label: "Add memory", view: "memory", form: true },
  "bot-add": { label: "Add a bot", view: "bots", form: true },
};
/** The buttons to these places. Each has an action id of its own, as Slack wants within one message. */
export const placed = (places: string[], hub: pipeline.Entry | null): Record<string, unknown>[] =>
  places.flatMap((name): Record<string, unknown>[] => {
    const at = PLACES[name];
    if (!at) return [];
    if (at.form) return [button(at.label, name, "home")];
    return hub ? [{ type: "button", text: plain(at.label), action_id: `${OPEN_HUB}-${name}`, url: hub(at.view) }] : [];
  });
/** What to begin with, on Home and in the menu. `from` is the channel it was asked for in, `hub` leads to the hub. */
export const begin = (from = "", hub: pipeline.Entry | null = null) => ({
  type: "actions",
  elements: [
    button("Start work", "start", from || "home", true),
    button("I’m stepping away…", "away", "home"),
    button(TEAM, "team", "home"),
    ...(hub ? [{ type: "button", text: plain("Open hub"), action_id: OPEN_HUB, url: hub() }] : []),
  ],
});
/** What `/hypha` alone opens. `now` is what the command has to say: trouble showing things, and who is here. `home` leads
 * to Hypha's Home, which Slack's phone app has no tab for. */
export const menu = (from: string, now: string, hub: pipeline.Entry | null, home: string): View =>
  modal("Hypha", [
    begin(from, hub),
    { type: "divider" },
    section(now.length > 2900 ? `${now.slice(0, now.lastIndexOf("\n", 2900))}\n…` : now),
    context(`What waits for you, your work and your sessions are on ${home}. \`/hypha help\` lists every command.`),
  ]);

/** One line for each label, since that is what is taken back: a host that signed in twice is still one host. */
function signIns(c: Ctx, person: string): View {
  const last = new Map<string, number>();
  for (const s of people.signIns(c, person)) last.set(s.label, Math.max(last.get(s.label) ?? 0, s.usedAt ?? 0));
  const blocks = [...last].slice(0, 95).map(([label, at]) => ({
    ...section(`\`${label}\` · ${at ? `last used ${when(at)}` : "not used yet"}`),
    accessory: {
      ...button("Take back", "signin-drop", label),
      style: "danger",
      confirm: {
        title: plain("Take this sign-in back?"),
        text: plain(TAKEN_BACK),
        confirm: plain("Take back"),
        deny: plain("Keep it"),
      },
    },
  }));
  return modal("Your sign-ins", blocks.length ? blocks : [section("_None._")]);
}
export const TAKEN_BACK = "What uses it is signed out at once, and has to sign in again to work for you.";

/** What `/hypha link` does, for those who cannot type a command: Slack lets no guest use one. */
const linkForm = () =>
  modal(
    "Sign a host in",
    [
      section(
        "On the computer that should take work for you, run `hypha-host link` with this hub's address. It shows a code.",
      ),
      line("code", "The code it shows", { max_length: 60, placeholder: plain("ABCD-EFGH") }),
      context("Only type a code you see on a host of your own. That host then works as you."),
    ],
    { callback_id: "link", submit: plain("Sign in") },
  );
/** The code in a form that was sent, also when the whole command was pasted. */
export const codeOf = (view: Shown) => (filled(view).code ?? "").split(/\s+/).at(-1)!;
export const linked = (r: { ok: true; label: string } | { ok: false; message: string }): Reply =>
  r.ok
    ? {
        response_action: "update",
        view: note(
          "Signed in",
          `\`${escape(r.label)}\` is signed in as you. It goes on by itself within seconds. You can take this back at any time under *Your sign-ins*.`,
        ),
      }
    : { response_action: "errors", errors: { code: r.message } };

// ---------- opening, changing and taking a form ----------

const OPENS = new Set([
  "routine-add",
  "routine-edit",
  "note-add",
  "note-edit",
  "bot-add",
  "bot-edit",
  "bot-paste",
  "bot-address",
  "write",
  "wait",
  "answer",
  "change",
  "start",
  "away",
  "team",
  "signins",
  "link",
]);
const CHANGES = new Set(["project", "place", "team-project", "routine-when", "bot-maker"]);
const CHANGE = "Ask for changes";
/** Whether a press is one that a form answers. */
export const isForm = (action: string) => OPENS.has(action) || CHANGES.has(action);

/** Ask Slack what a form's lists depend on: who is in the channels, and what those are called. What it does not say in
 * time is left out. `chosen`: the form as it was sent, when only what stands in it matters. */
export async function learn(
  c: Ctx,
  read: channels.Read,
  workspace: string,
  person: string,
  action: string,
  about = "",
  chosen?: Shown,
  others: string[] = [],
): Promise<void> {
  if (action === "team" || action === "team-project") return directory.learn(c, read, undefined, READ_MS);
  if (
    !["start", "project", "place", "bot-add", "bot-edit", "bot-maker"].includes(action) &&
    !(action === "change" && chosen)
  )
    return;
  let reads = 0;
  const ask: channels.Read = async (method, params) => (reads++ < READS ? read(method, params) : { ok: false });
  const known = (p: string) => () => channels.learnPerson(c, ask, workspace, p);
  if (chosen) {
    const before = action === "change" ? tasks.get(c, about) : undefined;
    const { place, project } = { place: before?.channel ?? "", project: before?.project ?? "", ...filled(chosen) },
      attached = rows(c, "SELECT channel FROM channel_projects WHERE project = ? COLLATE NOCASE", project);
    const members = [place, ...attached.map((r) => String(r.channel))].filter(channels.isChannel);
    return directory.inOrder(
      [
        ...(channels.isChannel(place) ? [() => channels.learnName(c, ask, place)] : []),
        known(person),
        ...[...new Set(members)].map((ch) => () => channels.learnMembers(c, ask, ch)),
      ],
      READ_MS,
    );
  }
  const wanted = near(c, person, origin(about).channel);
  // Those whose machines are offered there, by name: a list shows plain text, where Slack writes no names itself.
  const owners = wanted.flatMap((ch) => channels.offered(c, ch).map((o) => people.agent(c, o.host)?.owner));
  const sharing = directory.leads(people.agents(c)).flatMap((a) => (a.here && a.available ? [a.owner] : []));
  const owning = [...new Set([...owners, ...sharing])].filter((p): p is string => !!p && p !== person);
  await directory.inOrder(
    [
      known(person),
      ...others.map(known), // whose names stand in the words of the form
      ...wanted.map((ch) => async () => {
        await channels.learnName(c, ask, ch);
        if (channels.named(c, ch)?.member) await channels.learnMembers(c, ask, ch);
      }),
      ...owning.map(known),
    ],
    READ_MS,
  );
}

// Slack keeps fields that stay in the view. Carry the other schedule through a switch as well.
type Schedule = { id?: string; at?: string; days?: number[]; minutes?: string };
function draft(view: Shown, switching = false): Schedule {
  const metadata = view.private_metadata ?? "";
  const prior: Schedule = metadata.startsWith("{") ? JSON.parse(metadata) : { id: metadata };
  // Hidden values are only for switching back. Submit just the fields on screen.
  const saved: Schedule = switching ? prior : { id: prior.id ?? "" };
  const values = view.state?.values;
  if (values?.at) {
    saved.at = values.at.at?.selected_time ?? "";
    saved.days = values.days?.days?.selected_options?.map((o) => Number(o.value)) ?? [];
  }
  if (values?.minutes) saved.minutes = values.minutes.minutes?.value ?? "";
  return saved;
}
function routineForm(schedule: Schedule, words: string, interval: boolean): View {
  const options = own.weekdays.map((d, i) => option(d, String(i)));
  const choices = [option("At a time of day", "time"), option("Every so often", "interval")];
  const { id, at = "09:00", days = [], minutes } = schedule;
  const fields = interval
    ? [
        input("minutes", "Interval in minutes", {
          type: "number_input",
          action_id: "minutes",
          is_decimal_allowed: false,
          min_value: "1",
          ...(minutes && { initial_value: minutes }),
        }),
      ]
    : [
        input(
          "at",
          "Time of day",
          { type: "timepicker", action_id: "at", ...(at && { initial_time: at }) },
          "In your Slack time zone.",
        ),
        {
          ...input("days", "Days", {
            type: "multi_static_select",
            action_id: "days",
            options,
            placeholder: plain("Every day"),
            ...(days.length && { initial_options: options.filter((_, i) => days.includes(i)) }),
          }),
          optional: true,
        },
      ];
  return modal(
    id ? "Change routine" : "Add routine",
    [
      writing(
        "What should Hypha do?",
        words.length <= LONGEST ? words : "",
        words.length > LONGEST
          ? "The old instructions are too long for this form. Write shorter ones to replace them."
          : "",
      ),
      input("when", "When", select("routine-when", choices, choices[interval ? 1 : 0]), "", true),
      ...fields,
    ],
    { callback_id: "routine", private_metadata: JSON.stringify(schedule), submit: plain(id ? "Save" : "Add") },
  );
}

export function submittedRoutine(c: Ctx, person: string, view: Shown): own.SaveRoutine | Exclude<Reply, null> {
  const { id, at, days, minutes } = draft(view);
  if (!c.own || !own.on(c, person) || (id && !own.routines(c, person).some((r) => r.id === id)))
    return { response_action: "update", view: note("Routines", "Open Home again to see your routines.") };
  const fields = filled(view);
  const interval = fields["routine-when"] === "interval";
  const routine = own.routine({
    what: fields.text ?? "",
    ...(interval ? { minutes: Number(minutes ?? "") } : { at: at ?? "", days: days ?? [] }),
  });
  const error = own.problem(routine);
  if (error)
    return { response_action: "errors", errors: { [interval && error[0] === "at" ? "minutes" : error[0]]: error[1] } };
  return { action: id ? "edit" : "add", id: id || own.routineId(), routine };
}

const oldNote = () => note("Memory", "Open Home again to see what Hypha remembers.");
export function submittedNote(c: Ctx, person: string, view: Shown): own.SaveNote | Exclude<Reply, null> {
  const id = view.private_metadata ?? "";
  if (!c.own || !own.on(c, person)) return { response_action: "update", view: oldNote() };
  const others = own.notes(c, person).filter((n) => n.id !== id).length;
  const words = (filled(view)[FIELD] ?? "").replace(/\s+/g, " ").trim(),
    error = own.noteProblem(words, others);
  if (error) return { response_action: "errors", errors: { [FIELD]: error } };
  return { action: "note", id: id || own.noteId(), words };
}

// ---------- a person's bots (bots.ts) ----------

const goneBot = () => note("Your bots", "That bot is no longer on your list. Open Home again to see who is.");
const line = (block_id: string, label: string, element: object, hint = "") =>
  input(block_id, label, { type: "plain_text_input", action_id: block_id, ...element }, hint);

type Draft = { name: string; maker: string; projects: string[]; every: string };
const botDraft = (view: Shown): Draft => {
  const v = view.state?.values ?? {};
  return {
    name: view.private_metadata || (v.name?.name?.value?.trim() ?? ""),
    maker: v.maker?.["bot-maker"]?.selected_option?.value ?? "",
    projects: v.projects?.projects?.selected_options?.map((o) => o.value) ?? [],
    every: v.every?.every?.selected_option?.value ?? "",
  };
};

/** `old`: the bot it changes. Its name stays, since that is what it was told. */
function botForm(c: Ctx, person: string, old: string, now: Partial<Draft>): View {
  const makers = Object.entries(bots.MAKERS).map(([k, v]) => option(v, k)),
    often = bots.EVERY.map((n) => option(`Every ${n} minutes`, String(n)));
  const of = (all: Option[], value?: string) => all.find((o) => o.value === value) ?? all[0]!;
  const maker = of(makers, now.maker),
    known = projects(c, person, places(c, person, "")),
    others = [...bots.list(c, person).flatMap((b) => b.projects), ...(now.projects ?? [])],
    all = [...known, ...[...new Set(others)].filter((p) => !known.some((o) => o.value === p)).map((p) => option(p, p))],
    chosen = all.filter((o) => now.projects?.includes(o.value));
  return modal(
    old ? "Change bot" : "Add a bot",
    [
      ...(old ? [section(`*${old}*`)] : []),
      input("maker", "Which bot?", select("bot-maker", makers, maker), "", true),
      ...(old
        ? []
        : [
            line(
              "name",
              "Its name in Hypha",
              { max_length: 40, placeholder: plain("shop-keeper"), ...(now.name && { initial_value: now.name }) },
              "Small letters, digits and hyphens. You ask it for work by this name.",
            ),
          ]),
      ...(all.length
        ? [
            {
              ...input(
                "projects",
                "Projects it works in",
                {
                  ...select("projects", all, undefined, "Any project"),
                  type: "multi_static_select",
                  max_selected_items: 10,
                  ...(chosen.length && { initial_options: chosen }),
                },
                "It is told to decline other work. Choose none for any project.",
              ),
              optional: true,
            },
          ]
        : [
            context(
              "Hypha knows no project of yours yet, so this bot may work in any. `/hypha project add owner/name`, typed in a channel, adds one. *Change* on Home then offers it.",
            ),
          ]),
      ...(maker.value === "muse"
        ? [
            input(
              "every",
              "How often should it look in?",
              select("every", often, of(often, now.every)),
              "Hypha cannot call it. Each look counts as a run of it, even when nothing waits.",
            ),
          ]
        : []),
    ],
    { callback_id: "bot", private_metadata: old, submit: plain("Next") },
  );
}

function botMessage(c: Ctx, person: string, b: bots.Bot): View {
  const hub = pipeline.hubAddress(c) || "https://<your hub>";
  const muse = b.maker === "muse",
    more = bots.needsAddress(b);
  return modal(
    more ? "Step 1 of 2: tell it" : "Tell the bot",
    [
      ...(bots.needsConnector(c, person, b)
        ? [
            section(
              `*Your first Grok Bot?* In its desktop app choose *Connect apps → Add a custom connector → Remote HTTPS*, and give it the address \`${hub}/mcp\`. Sign in with Slack, and set Hypha's tools to *Always allow*.`,
            ),
          ]
        : []),
      section(
        muse && !b.came
          ? "Paste this into a *new chat* with Muse. When it offers to connect, approve that in your browser."
          : `${muse || b.came ? "Paste" : "In Grok, press *+* beside *Bots* to make a new bot, or open one you have. Then paste"} this into the chat of *${b.agent.name}*.`,
      ),
      {
        ...writing("Message", bots.message(b, hub), "Click into it, select all, and copy."),
        optional: true,
      },
      ...(b.agent.woken
        ? [{ type: "actions", elements: [button("New address and key", "bot-address", b.agent.name)] }]
        : []),
    ],
    { callback_id: "bot-paste", private_metadata: b.agent.name, submit: plain(more ? "Next" : "I sent it") },
  );
}

const botAddress = (b: bots.Bot): View =>
  modal(
    b.agent.woken ? "Address and key" : "Step 2 of 2: call it",
    [
      section(
        `In the bot's desktop app, open the routine *Hypha* of *${b.agent.name}*. Its *Webhook* section shows both. The phone apps do not show them.`,
      ),
      line("url", "Address (“POST to”)", {}),
      line("key", "Key", {}, "Only the hub keeps it. It is not shown again, and no agent can read it."),
    ],
    { callback_id: "bot-address", private_metadata: b.agent.name, submit: plain("Connect") },
  );

/** A step of setting up a bot was sent. Each can be sent again without harm, since one window goes through them all. */
export function sentBot(c: Ctx, person: string, view: Shown): Reply {
  const update = (view: View): Reply => ({ response_action: "update", view });
  const errors = (errors: Record<string, string>): Reply => ({ response_action: "errors", errors });
  const old = view.private_metadata ?? "";
  if (view.callback_id === "bot") {
    const d = botDraft(view),
      name = d.name.toLowerCase();
    if (!(d.maker in bots.MAKERS)) return errors({ maker: "Choose which bot it is." });
    const wrong = bots.save(
      c,
      person,
      { name, maker: d.maker as bots.Maker, projects: d.projects, every: Number(d.every) || null },
      !old,
    );
    if (wrong) return old ? update(goneBot()) : errors({ [wrong.field]: bare(c, wrong.why) });
    return update(botMessage(c, person, bots.get(c, person, name)!));
  }
  const b = bots.get(c, person, old);
  if (!b) return update(goneBot());
  if (view.callback_id === "bot-paste" && bots.needsAddress(b)) return update(botAddress(b));
  if (view.callback_id === "bot-address") {
    const { url = "", key = "" } = filled(view);
    if (!key) return errors({ key: "Give the key as well." });
    const set = wake.set(c, person, old, url, key);
    if (!set.ok) return errors({ url: bare(c, set.message) });
  }
  // The last step. Each test is a run of the bot, so one window or page asks for one.
  if (!view.id || !done(c, view.id)) bots.test(c, person, old);
  if (view.id) seen(c, `form:${view.id}`);
  return update(
    note(
      "Trying it now",
      `Hypha has sent *${old}* a small test. ${b.every ? `It answers at its next look, within ${b.every} minutes.` : "That takes a minute or two."}\n\nYou can close this. The answer comes in your messages with Hypha, and Home shows if a step is missing.`,
    ),
  );
}

/** The form a press asks for, or the open form as it is after a choice in it. Nothing when the press is not about a form. */
export function opens(c: Ctx, person: string, action: string, value: string, view?: Shown): View | undefined {
  if (action === "routine-add" || action === "routine-edit" || action === "routine-when") {
    if (!c.own || !own.on(c, person)) return;
    if (action === "routine-add") return routineForm({}, "", false);
    if (action === "routine-when") {
      if (view?.callback_id !== "routine") return;
      return routineForm(
        draft(view, true),
        view.state?.values?.text?.text?.value ?? "",
        filled(view)["routine-when"] === "interval",
      );
    }
    const r = own.routines(c, person).find((r) => r.id === value);
    if (!r) return note("Routines", "Open Home again to see your routines.");
    return routineForm(
      { id: r.id, at: r.at ?? "09:00", days: r.days ?? [], minutes: r.minutes?.toString() ?? "" },
      r.what,
      !!r.minutes,
    );
  }
  if (action === "note-add" || action === "note-edit") {
    if (!c.own || !own.on(c, person)) return;
    const n = own.notes(c, person).find((n) => n.id === value);
    if (!n && action === "note-edit") return oldNote();
    return modal(
      n ? "Change memory" : "Add memory",
      [
        writing(
          "What should Hypha keep in mind?",
          n?.words,
          "One line. It goes to the model with every message.",
          own.NOTE_LENGTH,
        ),
      ],
      { callback_id: "note", private_metadata: n?.id ?? "", submit: plain(n ? "Save" : "Add") },
    );
  }
  if (action === "bot-add") return botForm(c, person, "", {});
  if (action === "bot-maker") {
    if (view?.callback_id !== "bot") return;
    return botForm(c, person, view.private_metadata ?? "", botDraft(view));
  }
  if (action === "bot-edit" || action === "bot-paste" || action === "bot-address") {
    const b = bots.get(c, person, value);
    if (!b) return goneBot();
    if (action === "bot-address") return botAddress(b);
    if (action === "bot-paste" && b.maker) return botMessage(c, person, b);
    return botForm(c, person, value, {
      maker: b.maker ?? (b.agent.woken ? "grok" : "muse"),
      projects: b.projects,
      every: String(b.every ?? bots.EVERY[0]),
    });
  }
  if (action === "start") return startForm(c, person, channels.isChannel(value) ? value : "");
  if ((action === "project" || action === "place") && view)
    return startForm(c, person, view.private_metadata ?? "", filled(view));
  if (action === "away") return awayForm(c, person);
  if (action === "team") return team(c, person);
  if (action === "team-project" && view) return team(c, person, filled(view)["team-project"]);
  if (action === "signins") return signIns(c, person);
  if (action === "link") return linkForm();
  if (action === "change") {
    const now = changes.finished(c, person, value);
    if (!now.ok) return note(CHANGE, now.message);
    return form(
      "change",
      value,
      CHANGE,
      `To *${now.task.id}*: ${escape(short(now.task.ask.replace(/\s+/g, " "), 300))}\nThe work goes on in its own thread, from where it stands.`,
      "What should change?",
    );
  }
  if (action === "write") {
    const a = people.byAddress(c, value);
    if (!a || a.owner !== person || !people.reachable(a))
      return note(
        "Message a session",
        "That session has ended, or no longer takes messages. Open Home again to see who is here.",
      );
    const host = a.kind === "standing" && String(a.card.host ?? a.name),
      needs = waiting.wordsOf(c, person, value);
    return form(
      "write",
      value,
      host ? "Message a host" : "Message a session",
      host
        ? `To *${escape(host)}*\nIts agent answers what you ask about it, and has work started there. The answer comes in your messages with Hypha.`
        : `To *${a.name}*${directory.projectOf(a) ? ` · ${escape(directory.projectOf(a))}` : ""}\n${needs ? `>${escape(needs).replace(/\s+/g, " ")}\n` : ""}This is a message, not a task. The answer comes in your messages with Hypha.`,
      "Message",
    );
  }
  if (action === "wait") return waits(c, person, value) ?? note("Answer", OVER);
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

// ---------- Answer a session that waits ----------

/** Every question it asks, with its choices and room for other words. */
function waits(c: Ctx, person: string, id: string): View | undefined {
  const w = waiting.open(c, person, id);
  if (!w) return;
  const { agent: a, asks } = w,
    project = directory.projectOf(a);
  const words = (block: string, label: string, given: unknown, must: boolean) => ({
    ...input(block, label, {
      type: "plain_text_input",
      action_id: block,
      multiline: true,
      max_length: LONGEST,
      ...(typeof given === "string" && { initial_value: given }),
    }),
    ...(!must && { optional: true }),
  });
  const fields = asks.questions.flatMap((q, i) => {
    const given = asks.given[i],
      number = asks.questions.length > 1 ? `${i + 1}. ` : "",
      // With its reasons the question stands above them, and the field under them only says whose answer it is.
      label = q.why ? `${number}Your answer` : `${number}${markdown.text(q.ask)}`.slice(0, 1900),
      why = q.why
        ? [
            section(`${number && `*${number.trim()}* `}${escape(markdown.text(q.ask))}`),
            section(escape(markdown.text(q.why))),
          ]
        : [];
    if (!q.choices) return [...why, words(`w${i}`, label, given, true)];
    const options = q.choices.map((text, n) => {
        const note = q.notes?.[n];
        return { ...option(text, String(n)), ...(note && { description: plain(short(note)) }) };
      }),
      picked = Array.isArray(given) ? given.map((n) => options[n]!) : [];
    const list = q.several
      ? { type: "checkboxes", action_id: `q${i}`, options, ...(picked.length && { initial_options: picked }) }
      : { type: "radio_buttons", action_id: `q${i}`, options, ...(picked.length && { initial_option: picked[0] }) };
    // Slack cuts what stands beside a choice. What is cut there is above it in full.
    const long = (q.notes ?? []).some((note) => note !== short(note));
    const all = card.listed(q, false).items.map((x) => `• *${escape(x.choice)}*${x.note && `: ${escape(x.note)}`}`);
    return [
      ...why,
      ...(long ? [section(all.join("\n"))] : []),
      { ...input(`q${i}`, label, list), optional: true },
      words(`w${i}`, "Or in your own words", given, false),
    ];
  });
  return modal(
    asks.questions.length > 1 ? "Answer its questions" : "Answer",
    [
      section(`*${a.name}*${project ? ` · ${escape(project)}` : ""}`),
      ...(asks.text ? [section(escape(markdown.text(asks.text)))] : []),
      ...(fields.length ? fields : [words("w0", "Your answer", undefined, true)]),
    ],
    { callback_id: "wait", private_metadata: id, submit: plain("Send") },
  );
}
function waited(c: Ctx, person: string, view: Shown): Reply {
  const id = view.private_metadata ?? "",
    w = waiting.open(c, person, id),
    over: Reply = { response_action: "update", view: note("Answer", OVER) };
  if (!w) return over;
  const { questions } = w.asks,
    values = view.state?.values ?? {};
  const given = Array.from({ length: Math.max(1, questions.length) }, (_, i): Given | null => {
    const own = values[`w${i}`]?.[`w${i}`]?.value?.trim(),
      list = values[`q${i}`]?.[`q${i}`],
      picked = (list?.selected_options ?? [list?.selected_option])
        .flatMap((o) => (o?.value ? [Number(o.value)] : []))
        .filter((n) => !!questions[i]?.choices?.[n]);
    return own ? own.slice(0, LONGEST) : picked.length ? picked : null;
  });
  const missing = given.findIndex((g) => g === null);
  if (missing >= 0)
    return {
      response_action: "errors",
      errors: {
        [questions[missing]?.choices ? `q${missing}` : `w${missing}`]: "Answer this one too: they go together.",
      },
    };
  if (!questions.length) conversations.write(c, person, w.agent, String(given[0]));
  else if (
    !give(
      c,
      person,
      id,
      given.map((g, i) => [i, g!]),
    )
  )
    return over;
  return {
    response_action: "update",
    view: gone(
      "Answer",
      w.agent,
      given.map((g, i) => (questions[i] ? card.answer(questions[i], g!) : String(g))),
      "",
      !w.hook && !w.agent.here,
    ),
  };
}

/** Was this form sent, and did what it says? */
export const done = (c: Ctx, view: string) => !!first(c, "SELECT 1 FROM slack_seen WHERE event_id = ?", `form:${view}`);
/** A form that was sent. Someone who sees no reply sends it again: what was done once is not done twice. */
export function sent(c: Ctx, person: string, view: Shown): Reply {
  const key = view.id && `form:${view.id}`;
  if (view.id && done(c, view.id))
    return { response_action: "update", view: note("Hypha", "This was already sent, and was done once.") };
  const reply = take(c, person, view);
  if (key && reply?.response_action !== "errors") seen(c, key);
  return reply;
}

function take(c: Ctx, person: string, view: Shown): Reply {
  if (view.callback_id === "start") return start(c, person, view);
  if (view.callback_id === "wait") return waited(c, person, view);
  if (view.callback_id === "away") return away(c, person, view);
  const about = view.private_metadata ?? "",
    { text = "" } = filled(view);
  const wrong = (why: string): Reply => ({ response_action: "errors", errors: { [FIELD]: why } });
  if (!text) return wrong("Write something first.");
  if (view.callback_id === "change") {
    const made = changes.ask(c, person, about, text);
    if (!made.ok) return wrong(`${bare(c, made.message)} Nothing was sent.`);
  }
  if (view.callback_id === "write") {
    const a = people.byAddress(c, about);
    if (!a || a.owner !== person || !people.reachable(a))
      return wrong("That session has ended, or no longer takes messages. Nothing was sent.");
    conversations.write(c, person, a, text);
    return {
      response_action: "update",
      view: gone("Message a session", a, [text], " The answer comes in your messages with Hypha."),
    };
  }
  if (view.callback_id === "answer") {
    const [id = "", asked] = about.split(" ");
    if (!waitsFor(c, person, id, asked)) return wrong("That question has been answered, or its task has ended.");
    tasks.answer(c, id, `person:${person}`, text);
  }
  return null;
}
