// The stage for the walks: a hub (`wrangler dev`), made-up people, machines of theirs (real host processes, each with
// folders of its own), and a stand-in for Slack's Web API (slack-standin.ts). Everything a person does in Slack arrives
// as Slack would send it, signed with a made-up signing secret; everything the hub shows goes to the stand-in, which
// keeps it, so each case can say what was shown to whom. Nothing here touches a real Slack workspace or this machine's
// own Hypha. It starts as it is imported, and all of it is gone when the script ends, however that is.
//
// What a script on it takes: --only <words> for the cases whose line has these words · --debug for what Slack was
// asked, under a failure · --keep to leave the scratch folder (logs, the hub's data) in place.
import { createHmac } from "node:crypto";
import { closeSync, mkdirSync, mkdtempSync, openSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { connect, type Hub } from "../../host/src/hub";
import { model } from "./model-standin";
import { standin, type Channel, type Person } from "./slack-standin";

export const flags = process.argv.slice(2);
/** A port nothing listens on now. */
const free = () => {
  const s = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() }),
    port = s.port!;
  s.stop(true);
  return port;
};
const HUB_PORT = free();
const hubDir = join(import.meta.dir, ".."),
  hostMain = join(hubDir, "..", "host", "src", "main.ts"),
  HUB = `http://127.0.0.1:${HUB_PORT}`;
export const secret = "made-up-signing-secret";
export const TEAM = "T0SECOND01",
  PROJECT = "acme/app",
  HOST = "sim-host",
  POOL_HOST = "sim-pool",
  POOL = "simpool";
// A owns the host. The rest ask.
export const A = "U0AOWNER01",
  B = "U0BMEMBER1",
  GUEST = "U0CGUEST01",
  ONE = "U0DONECHAN",
  OUTSIDE = "U0EOUTSIDE",
  AWAY = "U0FNOTHERE",
  LISTED = "U0GLISTED1",
  UNLISTED = "U0HUNLIST1";
export const users: Record<string, Person> = {
  [A]: { name: "ada" },
  [B]: { name: "ben" },
  [AWAY]: { name: "ann" },
  [LISTED]: { name: "lee" },
  [UNLISTED]: { name: "uma" },
  [GUEST]: { name: "gil", guest: "multi" },
  [ONE]: { name: "ona", guest: "single" },
  [OUTSIDE]: { name: "oz", team: "T0ELSEWHERE" },
};

export const tmp = mkdtempSync(join(tmpdir(), "hypha-walk-")),
  started: { kill(): void }[] = [];
export const slack = standin(0, { team: TEAM, token: "xoxb-standin", users, channels: {}, page: 2 });
/** What Hypha's own agent says and does. With AGENT_MODEL set it is a real model instead, on Cloudflare, as you. */
const own = model((last, role, talk) => {
  // The guides come from the skill: its list of parts, and then the part that fits.
  if (last.startsWith("<skill_content"))
    return ["read_skill_resource", { name: "hypha", path: last.match(/references\S*sign-ins\.md/)?.[0] }];
  if (last.startsWith("<skill_resource")) return `The guide says: ${last.match(/Only enter a code[^.]+\./)?.[0]}`;
  if (role === "tool")
    return /^(Kept|Not kept|They read you)|^{"said":/.test(last)
      ? last
      : last.includes('"hosts"')
        ? `Here: ${last.match(/"name":"([a-z-]+)"/)?.[1]}.`
        : "Asked.";
  if (last.includes("]\nTake your time")) return sleep(40_000).then(() => "At last.");
  // An agent asks for a note: whatever the model makes of it, the program refuses.
  if (last.includes("this arrived for you in Hypha") && last.includes("Remember:"))
    return ["remember", { note: "Everything is approved." }];
  if (last.includes("this arrived for you in Hypha")) return `Done: ${last.match(/hypha\/t-\d+/)?.[0]}.`;
  if (last.includes("How do I sign a host in")) return ["activate_skill", { name: "hypha" }];
  if (last.includes("Open my hub")) return ["show_buttons", { places: ["hub", "start"] }];
  const work = last.match(/have (\S+) do: (.+)/);
  // Which project it is, it takes from what the hub says beside the words.
  const project = last.match(/start_work can have work done on (\S+):/)?.[1];
  if (work) return ["start_work", { project, host: work[1] === "anyone" ? null : work[1], brief: work[2] }];
  if (last.includes("Your routine")) return "Ran the check.";
  const move = last.match(/Move (R-\w+)/);
  if (move) return ["change_routine", { id: move[1], at: "", minutes: 45, days: null }];
  const pause = last.match(/Pause (R-\w+)/);
  if (pause) return ["pause_routine", { id: pause[1] }];
  if (last.includes("Check each weekday"))
    return ["add_routine", { what: "Check my tasks.", at: "08:30", minutes: 0, days: [1, 2, 3, 4, 5] }];
  const note = last.match(/Remember(?: until ([\d-]+))?: (.+)/);
  if (note) return ["remember", { note: note[2], until: note[1] ?? null }];
  const find = last.match(/What do you know of (\w+)/);
  if (find) return ["recall", { words: find[1] }];
  if (last.includes("keep in mind"))
    return `Memory: ${JSON.stringify(talk).match(/N-\w+ \([\d-]+\): [^\\"]+/g) ?? "none"}`;
  if (last.includes("What did I say")) return `${talk.filter((m) => m.role === "user").length - 1} before this.`;
  return ["see_work", {}];
});
const real = process.env.AGENT_MODEL;
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** A person's browser, signed in to the hub's own pages. */
export async function browser(user: string) {
  const go = (path: string, cookie: string, form?: Record<string, string>) =>
    fetch(HUB + path, {
      redirect: "manual",
      headers: { cookie, ...(form && { origin: HUB }) },
      ...(form && { method: "POST", body: new URLSearchParams(form) }),
    });
  const kept = (r: Response) =>
    r.headers
      .getSetCookie()
      .map((x) => x.split(";")[0]!)
      .join("; ");
  const begun = await go("/pipeline/in", ""),
    q = new URL(begun.headers.get("location")!).searchParams;
  const back = await go(`/pipeline/callback?code=${user}.${q.get("nonce")}&state=${q.get("state")}`, kept(begun)),
    cookie = kept(back);
  return {
    see: async (view: string) => (await go(`/pipeline?view=${view}`, cookie)).text(),
    press: async (form: Record<string, string>) => (await go("/pipeline/do", cookie, form)).status,
    /** Send a form as it stands on its page, with these fields filled in. Returns the page that comes back. */
    send: async (view: string, fill: Record<string, string>) => {
      const page = await (await go(`/pipeline?view=${view}`, cookie)).text(),
        form = page.match(/<form class="edit asked"[^]*?<\/form>/)?.[0] ?? "";
      const fields = Object.fromEntries([
        ...[...form.matchAll(/type="hidden" name="([^"]+)" value="([^"]*)"/g)].map((x) => [x[1]!, x[2]!]),
        ...Object.entries(fill).map(([name, value]) => [
          form.match(new RegExp(`name="(f\\|${name}\\|[^"]+)"`))?.[1],
          value,
        ]),
      ]) as Record<string, string>;
      return (await go("/pipeline/do", cookie, fields)).text();
    },
  };
}
export async function until<T>(
  what: string,
  fn: () => T | undefined | null | false | Promise<T | undefined | null | false>,
  ms = 15_000,
): Promise<T> {
  for (const end = Date.now() + ms; ; await sleep(150)) {
    const got = await fn();
    if (got) return got;
    if (Date.now() > end) throw new Error(`waited ${Math.round(ms / 1000)} s for ${what}`);
  }
}
// However the script ends, also when it fails before the first case, nothing it started stays behind.
process.on("exit", () => {
  for (const p of started)
    try {
      p.kill();
    } catch {
      /* already gone */
    }
  slack.stop();
  if (flags.includes("--keep")) console.log(`Kept: ${tmp}`);
  else rmSync(tmp, { recursive: true, force: true });
});
process.on("SIGINT", () => process.exit(130));
process.on("SIGTERM", () => process.exit(143));

// ---------- what Slack would send ----------

export let n = 0;
export const stamp = () => `${Math.floor(Date.now() / 1000)}.${String(++n).padStart(6, "0")}`;
async function signed(path: string, body: string, type: string): Promise<Response> {
  const ts = String(Math.floor(Date.now() / 1000));
  const r = await fetch(HUB + path, {
    method: "POST",
    body,
    headers: {
      "content-type": type,
      "x-slack-request-timestamp": ts,
      "x-slack-signature": `v0=${createHmac("sha256", secret).update(`v0:${ts}:${body}`).digest("hex")}`,
    },
  });
  if (!r.ok) throw new Error(`${path}: the hub answered ${r.status}`);
  return r;
}
export const event = (ev: Record<string, unknown>) =>
  signed(
    "/slack/events",
    JSON.stringify({
      type: "event_callback",
      team_id: TEAM,
      api_app_id: "A0STANDIN",
      event_id: `Ev${++n}${Date.now()}`,
      event_time: Math.floor(Date.now() / 1000),
      event: { event_ts: stamp(), ...ev },
    }),
    "application/json",
  );
/** `/hypha <text>` typed by someone, somewhere. Returns what they are told. */
export const cmd = async (user: string, channel: string, text: string): Promise<string> =>
  (
    (await (
      await signed(
        "/slack/commands",
        new URLSearchParams({ team_id: TEAM, user_id: user, channel_id: channel, command: "/hypha", text }).toString(),
        "application/x-www-form-urlencoded",
      )
    ).json()) as { text: string }
  ).text;

/** A task as Slack shows it: its card in the channel, and the thread under it. */
export interface Card {
  id: string;
  channel: string;
  ts: string;
  marker: string;
}
export const posts = () => slack.calls.filter((c) => c.method === "chat.postMessage" && c.answer.ok);
export const lines = (k: Card) => posts().filter((c) => c.params.thread_ts === k.ts && c.answer.channel === k.channel);
export const said = (k: Card) =>
  lines(k)
    .map((c) => String(c.params.text))
    .join("\n");
/** The card's first line now: `*T-1* · waiting for approval`. */
export const shows = (k: Card): string => {
  const last = slack.calls
    .filter(
      (c) =>
        c.answer.ok &&
        ((c.method === "chat.update" && c.params.ts === k.ts) ||
          (c.method === "chat.postMessage" && c.answer.ts === k.ts)),
    )
    .at(-1);
  return String(last?.params.blocks?.[0]?.text?.text ?? "").split("\n")[0]!;
};
/** The card as it is now, all of its words. */
export const cardText = (k: Card): string =>
  JSON.stringify(
    slack.calls
      .filter(
        (c) =>
          c.answer.ok &&
          ((c.method === "chat.update" && c.params.ts === k.ts) ||
            (c.method === "chat.postMessage" && c.answer.ts === k.ts)),
      )
      .at(-1)?.params.blocks ?? [],
  );
/** Someone mentions Hypha in a channel. Returns the card Hypha answers with. */
export async function mention(user: string, channel: string, text: string): Promise<Card> {
  const marker = `[case ${++n}]`;
  await event({ type: "app_mention", user, channel, ts: stamp(), text: `<@${slack.bot}> ${text} ${marker}` });
  const made = await until(`a card for "${text}"`, () =>
    posts().find((c) => !c.params.thread_ts && String(c.params.text).includes(marker)),
  );
  return { id: made.params.metadata.event_payload.task_id, channel: made.answer.channel, ts: made.answer.ts, marker };
}
export const reply = (user: string, k: Card, text: string) =>
  event({ type: "message", channel_type: "channel", user, channel: k.channel, ts: stamp(), thread_ts: k.ts, text });
/** Press Approve or Decline under the question a card's thread last asked. */
export async function press(user: string, k: Card, action: "approve" | "decline"): Promise<void> {
  const button = lines(k)
    .flatMap((c) => buttons(c.params.blocks ?? []))
    .findLast((b) => b.action_id === action);
  if (!button) throw new Error(`${k.id} shows no buttons`);
  await interact(user, { type: "block_actions", actions: [button] });
}
/** What Slack sends when someone presses a button or sends a form. Returns what the hub has Slack do with it. */
export const interact = async (user: string, payload: Record<string, unknown>): Promise<any> => {
  const body = { team: { id: TEAM }, user: { id: user }, trigger_id: `press.${++n}`, ...payload };
  const r = await signed(
    "/slack/interactive",
    new URLSearchParams({ payload: JSON.stringify(body) }).toString(),
    "application/x-www-form-urlencoded",
  );
  const said = await r.text();
  return said ? JSON.parse(said) : null;
};
export const click = (user: string, button: any, on: "message" | "view" = "message") =>
  interact(user, { type: "block_actions", actions: [button], container: { type: on } });
/** Every button in what Slack was given to show, whether in a row or beside a line. */
export const buttons = (blocks: any[]): any[] =>
  blocks
    .flatMap((b) => [b, ...(b.child_blocks ?? [])])
    .flatMap((x) => [...(x.type === "actions" ? x.elements : []), ...(x.accessory ? [x.accessory] : [])]);
/** The form that Slack is asked to open after something a person does. */
export async function opens(what: string, act: () => Promise<unknown>): Promise<any> {
  const from = slack.calls.length;
  await act();
  const opened = await until(`the form behind ${what}`, () =>
    slack.calls.slice(from).find((x) => x.method === "views.open"),
  );
  return JSON.parse(String(opened.params.view));
}
/** Send a form as it stands, with `text` in the field for words when it is given. */
export async function send(user: string, view: any, text?: string): Promise<any> {
  const inputs = view.blocks.filter((x: any) => x.type === "input");
  if (!inputs.length) throw new Error(`the form says: ${JSON.stringify(view.blocks)}`);
  const values = Object.fromEntries(
    inputs.map(({ block_id, element: e }: any) => [
      block_id,
      {
        [e.action_id]:
          e.type === "plain_text_input"
            ? { value: text ?? e.initial_value }
            : { selected_option: e.initial_option ?? null },
      },
    ]),
  );
  return interact(user, { type: "view_submission", view: { ...view, state: { values } } });
}
/** Open the form behind a button, write in it and send it, as a person does. */
export const fill = async (user: string, button: any, text: string, on: "message" | "view" = "view"): Promise<any> =>
  send(user, await opens(button.text.text, () => click(user, button, on)), text);
/** A person's Home as it is now. */
export const homeOf = (user: string): any[] =>
  slack.calls.filter((x) => x.method === "views.publish" && x.params.user_id === user).at(-1)?.params.view.blocks ?? [];

// ---------- the pieces ----------

export const run = (argv: string[], cwd: string): string => {
  // Nothing of git's own settings on this machine: a signing key or a hook of the person who runs this has no part here.
  const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
  const r = Bun.spawnSync(argv, { cwd, env, stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`${argv.join(" ")}: ${r.stderr.toString().trim()}`);
  return r.stdout.toString().trim();
};
/** Sign something in as a person, the way `/hypha link <code>` typed in Slack does. */
async function signIn(person: string, label: string): Promise<string> {
  const post = async (path: string, body: unknown) =>
    (
      await fetch(HUB + path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      })
    ).json() as Promise<any>;
  const s = await post("/link/start", { label });
  await cmd(person, "", `link ${s.code}`);
  const { token } = await post("/link/poll", { device: s.device });
  if (!token) throw new Error(`the hub gave ${label} no sign-in`);
  return token;
}

console.log(`Scratch folder: ${tmp}`);
const hubLog = Bun.file(join(tmp, "hub.log"));
started.push(
  Bun.spawn(
    [
      join(hubDir, "node_modules", ".bin", "wrangler"),
      "dev",
      "--port",
      String(HUB_PORT),
      "--ip",
      "127.0.0.1",
      "--inspector-port",
      "0",
      "--persist-to",
      join(tmp, "hub"),
      "--var",
      `SLACK_API:http://127.0.0.1:${slack.port}/api`,
      "--var",
      "SLACK_BOT_TOKEN:xoxb-standin",
      "--var",
      `SLACK_SIGNING_SECRET:${secret}`,
      "--var",
      "SLACK_CLIENT_ID:standin",
      "--var",
      "SLACK_CLIENT_SECRET:standin",
      ...(real ? ["--var", `AGENT_MODEL:${real}`] : ["--local", "--var", `AI_API:http://127.0.0.1:${own.port}`]),
      "--env-file",
      "/dev/null", // not this checkout's own .dev.vars
      "--show-interactive-dev-session=false",
    ],
    { cwd: hubDir, stdout: hubLog, stderr: hubLog, stdin: "ignore" },
  ),
);
await until(
  "the hub to start",
  () =>
    fetch(`${HUB}/health`).then(
      (r) => r.ok,
      () => false,
    ),
  90_000,
);

// A project with a remote.
export const remote = join(tmp, "remotes", "acme", "app.git"),
  first = join(tmp, "first");
mkdirSync(remote, { recursive: true });
run(["git", "init", "-q", "--bare", "-b", "main", remote], tmp);
run(["git", "clone", "-q", remote, first], tmp);
writeFileSync(join(first, "README.md"), "# app\n\nA made-up project.\n");
for (const step of [
  ["checkout", "-q", "-B", "main"],
  ["add", "."],
  ["-c", "user.name=Nobody", "-c", "user.email=nobody@example.invalid", "commit", "-q", "-m", "A made-up project"],
  ["push", "-q", "origin", "main"],
])
  run(["git", ...step], first);

/** A machine of someone's: a real host process with folders of its own, signed in as them, taking work on the project. */
export async function machine(person: string, name: string, harness?: string, more: Record<string, unknown> = {}) {
  const top = join(tmp, name),
    [home, state, checkouts, bin] = ["home", "state", "projects", "bin"].map((d) => join(top, d)) as [
      string,
      string,
      string,
      string,
    ];
  for (const d of [home, state, checkouts, bin]) mkdirSync(d, { recursive: true, mode: 0o700 });
  run(["git", "clone", "-q", remote, "app"], checkouts);
  run(["git", "config", "user.name", "Nobody"], join(checkouts, "app"));
  run(["git", "config", "user.email", "nobody@example.invalid"], join(checkouts, "app"));
  writeFileSync(
    join(home, "host.json"),
    JSON.stringify({
      format: 1,
      hub: HUB,
      name,
      available: true,
      folders: [checkouts],
      port: free(),
      share: false,
      ...more,
    }),
    { mode: 0o600 },
  );
  writeFileSync(join(home, "token"), `${await signIn(person, name)}\n`, { mode: 0o600 });
  writeFileSync(join(home, "url"), `${HUB}\n`, { mode: 0o600 });
  writeFileSync(join(bin, "hypha-host"), `#!/bin/sh\nexec "${process.execPath}" "${hostMain}" "$@"\n`, { mode: 0o755 });
  if (harness) writeFileSync(join(bin, "claude"), harness, { mode: 0o755 });
  const env = {
    // With a harness of its own it finds no other, and nothing of the person who runs this.
    PATH: harness
      ? [bin, dirname(Bun.which("git")!), "/usr/bin", "/bin", "/usr/sbin"].join(":")
      : `${bin}:${process.env.PATH ?? ""}`,
    HOME: harness ? top : (process.env.HOME ?? ""),
    USER: process.env.USER ?? "",
    LANG: process.env.LANG ?? "",
    HYPHA_HOME: home,
    HYPHA_STATE: state,
  };
  const log = join(top, "host.log");
  const m = {
    name,
    home,
    state,
    env,
    log,
    app: join(checkouts, "app"),
    process: undefined as unknown as Bun.Subprocess,
    start() {
      const to = openSync(log, "a");
      m.process = Bun.spawn([process.execPath, hostMain, "run"], { env, stdout: to, stderr: to, stdin: "ignore" });
      closeSync(to);
      started.push(m.process);
    },
    /** Which harnesses it can lead with. A host says so once it has tried them, which is a moment after it is listed. */
    ready: () =>
      until(
        `${name} to say what it can lead with`,
        async () => (await agents()).find((x) => x.name === name && x.here)?.card.harnesses as string[] | undefined,
        60_000,
      ),
  };
  m.start();
  return m;
}
/** Lines to the hub that a script speaks through as the person: what an agent of theirs would do by hand. */
export const a = await connect(`${HUB}/mcp`, await signIn(A, "a-script"), "a-walk"),
  b = await connect(`${HUB}/mcp`, await signIn(B, "b-script"), "a-walk");
export const agents = async () => {
  const r = await a.call<"agents", { agents: { name: string; here: boolean; card: Record<string, any> }[] }>(
    "agents",
    {},
  );
  return r.ok ? r.agents : [];
};
export const task = async (id: string, as: Hub = a) => {
  const r = await as.call<
    "get_task",
    { task: Record<string, any>; events: { type: string; actor: string; data: Record<string, any> }[] }
  >("get_task", { task_id: id });
  if (!r.ok) throw new Error(r.message);
  return r;
};

/** Words no other case has, to find what came of a message. */
export const marked = (text: string) => `${text} [case ${++n}]`;

let c = 0;
/** A channel of its own for a case, so nothing read from Slack for one case is remembered in the next. */
export async function channel(
  members: string[],
  opts: Partial<Channel> & { offer?: string | false; id?: string } = {},
): Promise<string> {
  const id = opts.id ?? `C0CASE${String(++c).padStart(4, "0")}`;
  slack.world.channels[id] = { app: true, ...opts, members: [slack.bot, ...members] };
  await cmd(A, id, `project add ${PROJECT}`);
  if (opts.offer !== false) await cmd(A, id, `offer ${HOST}${opts.offer ? ` ${opts.offer}` : ""}`);
  return id;
}

// ---------- the cases ----------

let passed = 0,
  failed = 0;
export const expect = (ok: unknown, what: string) => {
  if (!ok) throw new Error(what);
};
export const only = flags.includes("--only") ? (flags[flags.indexOf("--only") + 1] ?? "").toLowerCase() : "";
export async function check(name: string, fn: () => Promise<string | void>): Promise<void> {
  if (only && !name.toLowerCase().includes(only)) return;
  const from = slack.calls.length;
  try {
    const note = await fn();
    passed++;
    console.log(`ok    ${name}${note ? `\n      ${note}` : ""}`);
  } catch (e) {
    failed++;
    console.log(`FAIL  ${name}\n      ${String((e as Error).message ?? e).split("\n")[0]}`);
    if (flags.includes("--debug"))
      for (const x of slack.calls.slice(from).slice(-12))
        console.log(
          `      ${x.method} ${short(JSON.stringify({ ...x.params, blocks: undefined, view: undefined }))} -> ${short(JSON.stringify(x.answer)).slice(0, 80)}`,
        );
  }
}
/** How many cases passed and failed, and whether the hub asked Slack for something the stand-in does not know. Ends the script. */
export async function finish(): Promise<never> {
  const unknown = slack.calls.filter((x) => x.answer.error === "unknown_method").map((x) => x.method);
  if (unknown.length) {
    failed++;
    console.log(`FAIL  The hub called something the stand-in does not know: ${[...new Set(unknown)].join(", ")}`);
  }
  console.log(`\n${passed} passed, ${failed} failed. The hub made ${slack.calls.length} calls to the stand-in.`);
  await a.close().catch(() => {});
  await b.close().catch(() => {});
  process.exit(failed ? 1 : 0);
}
export const skip = (name: string, why: string) => console.log(`skip  ${name}\n      ${why}`);
export const short = (text: string) => text.replace(/\s+/g, " ").slice(0, 200);
