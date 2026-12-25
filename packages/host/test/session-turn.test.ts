// Run the shipped lines against a changing inbox. Unlike a single recorded exchange,
// the next poll can see an old item and a new one together, before an ack arrives.
import { afterEach, beforeEach, expect, it } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { delimiter, join } from "node:path";
import { PEERS_SEEN, GIVEN_NAME, TO_ACK, HOOK, HOOK_EXCHANGES } from "@hypha/protocol";
import { serves } from "../src/drivers/session/codex";
import { origin, trusted } from "../src/session/place";
import { machine, SHELLS } from "./standin";
import claude from "../../plugin/hooks/hooks.json";
import codex from "../../codex/hooks/hooks.json";

const session = "0a1b2c3d-1111-2222-3333-444455556666";
let m: ReturnType<typeof machine>, inbox: ReturnType<typeof mailbox>;
function mailbox() {
  const calls: Record<string, string>[] = [];
  const read: string[] = [];
  const pending = new Map<string, string>();
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const path = new URL(req.url).pathname;
      if (path === HOOK.inbox.path) {
        if (!pending.size) return new Response(null, { status: 204 });
        return new Response([...pending.values()].join("\n\n"), {
          headers: { [TO_ACK]: [...pending.keys()].join(",") },
        });
      }
      const fields = Object.fromEntries(new URLSearchParams(await req.text()));
      if (path === HOOK.ack.path) {
        read.push(fields.ids!);
        for (const id of fields.ids!.split(",")) pending.delete(id);
        return new Response("ok");
      }
      if (path === HOOK.declare.path) {
        calls.push(fields);
        const answer = HOOK_EXCHANGES.find((x) => x.route === "declare" && x.given === "signed in")!;
        return new Response(answer.body, { headers: { [GIVEN_NAME]: answer.headers![GIVEN_NAME]! } });
      }
      if (path === HOOK.peers.path && box.news) return new Response(box.news, { headers: { [PEERS_SEEN]: "mark" } });
      return new Response("later", { status: path === HOOK.peers.path ? box.peers : 404 });
    },
  });
  writeFileSync(join(m.top, "home", "url"), server.url.origin);
  const box = { peers: 404, news: "" };
  return Object.assign(box, { calls, read, pending, stop: () => server.stop(true) });
}
beforeEach(() => {
  m = machine(session);
  inbox = mailbox();
});
afterEach(async () => {
  inbox.stop();
  await m.gone();
});
const shell = SHELLS[0]!;
const declare = claude.hooks.SessionStart[0]!.hooks[0]!.command;
const prompt = claude.hooks.UserPromptSubmit[0]!.hooks[0]!.command;
const wake = claude.hooks.SessionStart[0]!.hooks[1]!.command;
const rearm = claude.hooks.PreToolUse[0]!.hooks[0]!.command;
const stop = "Stop work on T-1 now and report what you have with complete. The reason given:\n> Enough.";
const message = (n: number) =>
  `bob wrote to you in T-1. Answer with the message tool (to: "bob", task_id: "T-1"):\n> Question ${n}`;

it("tells just one of two projects starting together how to turn off the default", async () => {
  rmSync(join(m.top, "home", "projects"));
  const other = join(m.top, "notes");
  mkdirSync(other);
  Bun.spawnSync(["git", "init", "-q", other]);
  const starts = await Promise.all([
    m.run(shell, declare),
    m.run(shell, declare, { session_id: "second", cwd: other }),
  ]);
  expect(inbox.calls.map((c) => c.project).sort()).toEqual(["acme/app", "notes"]);
  expect(starts.filter((x) => x.out.includes("join --every off"))).toHaveLength(1);
  expect(inbox.calls.map((c) => c.available)).toEqual(["1", "1"]);
});

it("keeps the most private spelling until a new choice replaces every spelling", async () => {
  const projects = join(m.top, "home", "projects"),
    old = join(m.top, "home", "codex");
  mkdirSync(old);
  writeFileSync(projects, "Acme/App\toff\nacme/app\treachable\n");
  expect((await m.run(shell, declare)).out).toBe("");
  expect(inbox.calls).toEqual([]);
  writeFileSync(projects, "ACME/app\tlisted\nacme/App\tasked\n");
  await m.run(shell, declare);
  expect(inbox.calls.at(-1)?.available).toBe("0");
  writeFileSync(join(old, "aCme%2fAPP"), "off\n");
  expect((await m.run(shell, declare, { session_id: "legacy" })).out).toBe("");
  expect(inbox.calls).toHaveLength(1);
  const choose = await m.run(shell, "hypha-host session join reachable");
  expect(choose.code).toBe(0);
  expect(readFileSync(projects, "utf8")).toBe("acme/app\treachable\n");
  await m.run(shell, declare, { session_id: "chosen" });
  expect(inbox.calls.at(-1)?.available).toBe("1");
  expect(inbox.calls).toHaveLength(2);
});

it("keeps the parent after Claude installs its own baggage, through resume and opting out", async () => {
  const envFile = join(m.top, "exports");
  const parent = { BAGGAGE: "hypha.agent=parent,hypha.sid=9999", CLAUDE_ENV_FILE: envFile };
  await m.run(shell, declare, {}, parent);
  const own = { BAGGAGE: readFileSync(envFile, "utf8").split('"')[1]! };
  expect(own.BAGGAGE).toContain("hypha.sid=0a1b");
  await m.run(shell, prompt, {}, own);
  expect(inbox.calls).toHaveLength(1);
  await m.run(shell, declare, { source: "compact" }, own);
  await m.run(shell, claude.hooks.SessionEnd[0]!.hooks[0]!.command, {}, own);
  await m.run(shell, declare, { source: "resume" });
  const starts = inbox.calls.filter((x) => !x.ended);
  expect(starts).toHaveLength(3);
  for (const start of starts) expect(start).toMatchObject({ kind: "worker", lead: "parent", available: "0" });
  writeFileSync(join(m.top, "home", "projects"), "acme/app\toff\n");
  expect((await m.run(shell, prompt, {}, own)).out).toBe("");
  expect(inbox.calls.at(-1)).toMatchObject({ ended: "1", kind: "worker" });
});

it("keeps an unnamed launcher when its worker resumes without baggage", async () => {
  await m.run(shell, declare, {}, { BAGGAGE: "gen_ai.conversation.id=missing" });
  await m.run(shell, declare, { source: "resume" });
  expect(inbox.calls.at(-1)).toMatchObject({ kind: "worker", available: "0" });
  expect(inbox.calls.at(-1)?.lead).toBeUndefined();
});

it("waits for positive Codex metadata, then retries only a provisional exclusion", async () => {
  const projects = join(m.top, "home", "projects");
  rmSync(projects);
  const first = codex.hooks.SessionStart[0]!.hooks[0]!.command,
    submit = codex.hooks.UserPromptSubmit[0]!.hooks[0]!.command;
  const transcript_path = join(m.top, "late.jsonl");
  const meta = (source: string) =>
    writeFileSync(transcript_path, JSON.stringify({ type: "session_meta", payload: { source } }) + "\n");
  const input = { transcript_path };
  await m.run(shell, first, input);
  await m.run(shell, submit, input);
  meta("cli");
  expect((await m.run(shell, submit, input)).out).toContain("You are in Hypha");
  expect(inbox.calls).toHaveLength(1);
  // An explicit opt-in was enough to participate without a rollout. It was
  // never evidence that the machine default should also allow the session.
  const opted = { session_id: "opted" };
  writeFileSync(projects, "acme/app\tlisted\n");
  await m.run(shell, first, opted);
  rmSync(projects);
  await m.run(shell, submit, opted);
  expect(inbox.calls.slice(1).map((x) => x.available)).toEqual(["0", "0"]);
  expect(inbox.calls.at(-1)?.ended).toBe("1");
  inbox.calls.splice(1);
  const another = { ...input, session_id: "another" };
  meta("unknown");
  await m.run(shell, first, another);
  await m.run(shell, submit, { session_id: "another" });
  expect(inbox.calls).toHaveLength(1);
  meta("exec");
  await m.run(shell, submit, another);
  expect(inbox.calls).toHaveLength(1);
  writeFileSync(projects, "acme/app\toff\n");
  rmSync(transcript_path);
  const off = { ...input, session_id: "off" };
  await m.run(shell, first, off);
  meta("cli");
  await m.run(shell, submit, off);
  rmSync(projects);
  await m.run(shell, submit, off);
  expect(inbox.calls).toHaveLength(1);
});

it("finds a launcher across harnesses, leaves an unknown worker unnamed by its launcher and ignores self and malformed ids", async () => {
  await m.run(shell, codex.hooks.SessionStart[0]!.hooks[0]!.command, { session_id: "parent:one" });
  // Each launcher starts a distinct session. Resuming one retains its first launcher.
  const launch = async (BAGGAGE: string, id = "worker-" + inbox.calls.length) => {
    await m.run(shell, declare, { session_id: id }, { BAGGAGE });
    return inbox.calls.at(-1)!;
  };
  expect(await launch("gen_ai.conversation.id=parent%3Aone;foo=bar")).toMatchObject({
    lead: "app-ann",
    kind: "worker",
    available: "0",
  });
  const unknown = await launch("gen_ai.conversation.id=another");
  expect(unknown).toMatchObject({ kind: "worker", available: "0" });
  expect(unknown.lead).toBeUndefined();
  expect(unknown.agent).toBeUndefined();
  expect((await launch("gen_ai.conversation.id=another,hypha.agent=first,hypha.sid=1234")).lead).toBe("first");
  for (const id of [session, "bad%zz", "bad%0Aname", ""]) {
    expect(await launch("gen_ai.conversation.id=" + id, id === session ? session : undefined)).toMatchObject({
      kind: "session",
      available: "1",
    });
  }
});

it("takes routr's mark for a worker whose launcher is unknown, and lets a known launcher and the person's choice win", async () => {
  const mark = { ROUTR_WORKER: "1" };
  const launch = async (env: Record<string, string>) => {
    await m.run(shell, declare, { session_id: "marked-" + inbox.calls.length }, env);
    return inbox.calls.at(-1)!;
  };
  for (const BAGGAGE of ["", "gen_ai.agent.name=writer", "gen_ai.conversation.id=bad%zz"]) {
    const worker = await launch({ ...mark, BAGGAGE });
    expect(worker).toMatchObject({ kind: "worker", available: "0" });
    expect(worker.lead).toBeUndefined();
  }
  expect(await launch({ ...mark, BAGGAGE: "hypha.agent=first,hypha.sid=1234" })).toMatchObject({
    kind: "worker",
    lead: "first",
  });
  for (const ROUTR_WORKER of ["", "0", "true", "01", "1 "])
    expect(await launch({ ROUTR_WORKER })).toMatchObject({ kind: "session", available: "1" });

  // It is still a worker when it is resumed without the mark.
  await m.run(shell, declare, { session_id: "back" }, mark);
  await m.run(shell, declare, { session_id: "back", source: "resume" });
  expect(inbox.calls.at(-1)).toMatchObject({ kind: "worker", available: "0" });

  // The mark opens nothing: a project that is off, and an unattended run nobody chose, stay out.
  const before = inbox.calls.length,
    projects = join(m.top, "home", "projects");
  writeFileSync(projects, "acme/app\toff\n");
  await m.run(shell, declare, { session_id: "off" }, mark);
  rmSync(projects);
  await m.run(shell, declare, { session_id: "unattended" }, { ...mark, CLAUDE_CODE_SESSION_ATTENDED: "0" });
  expect(inbox.calls).toHaveLength(before);
});

it("takes nothing of one session from the environment of Codex's shared server, and lets it only limit a project", async () => {
  const line = codex.hooks.SessionStart[0]!.hooks[0]!.command,
    projects = join(m.top, "home", "projects");
  // What the terminal that started the server was launched with: another agent's marks, and a name.
  const other = { BAGGAGE: "hypha.agent=first,hypha.sid=1234", ROUTR_WORKER: "1", HYPHA_AGENT: "night-shift" };
  const server = ["app-server", "--remote-control", "--listen", "unix://", "--managed-daemon"],
    connected = ["app-server", "--listen", "ws://127.0.0.1:4500"],
    own = ["--no-daemon"],
    driven = ["app-server", "-c", "check_for_update_on_startup=false"],
    stdio = ["app-server", "--listen", "stdio://"];
  let said = "";
  const launch = async (as: string[], env: Record<string, string>, input = {}) => {
    const before = inbox.calls.length;
    // On Windows all that a session in the server starts inherits this, a Codex of its own included.
    const codexs = { CODEX_DAEMON_SHUTDOWN_SOCKET: "1", ...env };
    said = (await m.run(shell, line, { session_id: "codex-" + crypto.randomUUID(), ...input }, codexs, as)).out;
    // Each harness is gone by the next: that its session ended is said then.
    return inbox.calls.slice(before).filter((c) => !c.ended);
  };
  // A Codex that runs its own hooks: what its terminal says is its own.
  for (const as of [own, driven, stdio])
    expect(await launch(as, other)).toMatchObject([{ kind: "worker", lead: "first", available: "0" }]);
  expect(await launch(own, { HYPHA_TASK_ID: "T-1" })).toEqual([]);
  for (const as of [server, connected]) {
    const [lead] = await launch(as, { ...other, HYPHA_TASK_ID: "T-1" });
    expect(lead).toMatchObject({ kind: "session", available: "1" });
    expect(lead!.lead).toBeUndefined();
    expect(lead!.agent).toBeUndefined();
  }

  // A mode there limits what the project allows, and never adds to it.
  expect(await launch(server, { HYPHA_MODE: "off" })).toEqual([]);
  expect(await launch(server, { HYPHA_MODE: "listed" })).toMatchObject([{ available: "0" }]);
  expect(await launch(server, { HYPHA_MODE: "reachable" })).toMatchObject([{ available: "1" }]);
  writeFileSync(projects, "acme/app\toff\n");
  for (const as of [server, own])
    for (const HYPHA_MODE of ["listed", "reachable"]) expect(await launch(as, { HYPHA_MODE })).toEqual([]);
  // The machine's default was limited: the person is still told once that sessions here take part.
  rmSync(projects);
  const from = (source: string) => {
    const transcript_path = join(m.top, `${source}.jsonl`);
    writeFileSync(transcript_path, JSON.stringify({ type: "session_meta", payload: { source } }) + "\n");
    return { transcript_path };
  };
  expect(await launch(server, { HYPHA_MODE: "listed" }, from("vscode"))).toMatchObject([{ available: "0" }]);
  expect(said).toContain("join --every off");
  // Nor does it bring in a run that nobody attends, in a project without a choice.
  for (const as of [server, own]) expect(await launch(as, { HYPHA_MODE: "listed" }, from("exec"))).toEqual([]);
}, 90_000);

it("tells Codex's shared server from a Codex that runs its own hooks by the command line above the hook", () => {
  const shell = "/bin/zsh -lc hypha-host session declare --harness codex",
    outer = "/opt/codex app-server --listen unix:// --managed-daemon",
    of = (line: string) => serves([shell, line, "/bin/zsh -l", outer]);
  for (const line of [
    "/Users/ann/.codex/packages/app-server-daemon/releases/0.180.0/bin/codex app-server --remote-control --listen unix:// --managed-daemon",
    '"C:\\Program Files\\Codex\\codex.exe" app-server --listen ws://127.0.0.1:4500',
    "codex -c a=b --enable c app-server --listen=ws://127.0.0.1:4500",
    "/opt/codex-app-server --listen ws://127.0.0.1:4500",
  ])
    expect([line, of(line)]).toEqual([line, true]);
  for (const line of [
    "codex",
    "/opt/homebrew/bin/codex --no-daemon Explain codex app-server --listen unix:// to me",
    "codex resume 01a2 --yolo",
    "/Applications/A B.app/Contents/MacOS/codex -c a=b app-server --analytics-default-enabled",
    "codex app-server --listen stdio://",
    'codex.exe app-server --listen "stdio://"',
    'codex.exe app-server --listen="stdio://"',
    "codex --no-daemon Two lines,\nand a server above it",
    "codex-app-server",
  ])
    expect([line, of(line)]).toEqual([line, false]);
  // No Codex above it, a shell nobody here has heard of, no answer at all.
  for (const lines of [[shell], ["/bin/mksh -c hypha-host session declare --harness codex"], null])
    expect(serves(lines)).toBe("unknown");
});

it("lets an environment whose it cannot learn only hold a session back", () => {
  const held = { PATH: "/bin", ROUTR_WORKER: "1", HYPHA_TASK_ID: "T-1" },
    env = { ...held, HYPHA_AGENT: "night-shift", HYPHA_MODE: "reachable" };
  expect(trusted(env, "unknown")).toEqual({ env: held, atMost: "reachable" });
  expect(trusted(env, true)).toEqual({ env: { PATH: "/bin" }, atMost: "reachable" });
  expect(trusted(env, false)).toEqual({ env: { ...held, HYPHA_AGENT: "night-shift" }, atMost: "reachable" });
  expect(trusted({ HYPHA_MODE: "none of them" }, "unknown")).toEqual({ env: {}, atMost: "off" });
});

it("does nothing in a host's task that goes on with a session a person had opened and never closed", async () => {
  const id = { session_id: "parked" },
    hook = (event: "SessionStart" | "UserPromptSubmit" | "SessionEnd", env = {}) =>
      m.run(shell, codex.hooks[event][0]!.hooks[0]!.command, id, env, ["--no-daemon"]);
  await hook("SessionStart");
  const before = inbox.calls.length;
  for (const event of ["SessionStart", "UserPromptSubmit", "SessionEnd"] as const)
    expect((await hook(event, { HYPHA_TASK_ID: "T-1" })).out).toBe("");
  expect(inbox.calls).toHaveLength(before);
});

it("knows a worker of an earlier version by its record while nothing is settled", () => {
  expect(origin({ off: true, project: "acme/app" })).toBeNull();
  const listed = { agent: "a", project: "acme/app", mode: "listed", hub: "h", as: "x" } as const;
  expect(origin({ ...listed, kind: "session" })).toBeNull();
  expect(origin({ ...listed, kind: "worker" })).toBe("");
  expect(origin({ ...listed, kind: "worker", lead: "first" })).toBe("first");
});

it.skipIf(process.platform !== "darwin")("keeps no launcher that it only read while nothing was settled", async () => {
  const broken = join(m.top, "broken"),
    server = ["app-server", "--listen", "unix://", "--managed-daemon"],
    transcript_path = join(m.top, "late.jsonl"),
    path = [join(m.top, "bin"), process.env.PATH].join(delimiter),
    before = inbox.calls.length;
  mkdirSync(broken);
  writeFileSync(join(broken, "ps"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  rmSync(join(m.top, "home", "projects"));
  const hook = (event: "SessionStart" | "UserPromptSubmit", PATH: string) => {
    const input = { session_id: "late", transcript_path };
    return m.run(shell, codex.hooks[event][0]!.hooks[0]!.command, input, { ROUTR_WORKER: "1", PATH }, server);
  };
  await hook("SessionStart", broken + delimiter + path);
  writeFileSync(transcript_path, JSON.stringify({ type: "session_meta", payload: { source: "cli" } }) + "\n");
  await hook("UserPromptSubmit", path);
  expect(inbox.calls.slice(before)).toMatchObject([{ kind: "session", available: "1" }]);
});

// Only here does a hook start a program to learn what runs it that a test can put another in place of.
it.skipIf(process.platform !== "darwin")("holds a session back when the system does not say in time", async () => {
  const broken = join(m.top, "broken");
  mkdirSync(broken);
  const launch = async (event: "SessionStart", ps: string, env: Record<string, string>) => {
    writeFileSync(join(broken, "ps"), `#!/bin/sh\n${ps}\n`, { mode: 0o755 });
    const before = inbox.calls.length,
      PATH = [broken, join(m.top, "bin"), process.env.PATH].join(delimiter),
      line = codex.hooks[event][0]!.hooks[0]!.command;
    await m.run(shell, line, { session_id: "codex-" + crypto.randomUUID() }, { PATH, ...env }, ["--no-daemon"]);
    return inbox.calls.slice(before).filter((c) => !c.ended);
  };
  expect(await launch("SessionStart", "exit 1", { ROUTR_WORKER: "1" })).toMatchObject([{ kind: "worker" }]);
  expect(await launch("SessionStart", "exit 1", { HYPHA_TASK_ID: "T-1" })).toEqual([]);
  writeFileSync(join(m.top, "home", "projects"), "acme/app\toff\n");
  expect(await launch("SessionStart", "exit 1", { HYPHA_MODE: "reachable" })).toEqual([]);
});

it.skipIf(process.platform !== "darwin")(
  "asks whose environment it is once, and goes by the session's record after that",
  async () => {
    const broken = join(m.top, "broken"),
      asked = join(m.top, "asked"),
      server = ["app-server", "--listen", "unix://", "--managed-daemon"],
      marks = { BAGGAGE: "hypha.agent=first,hypha.sid=1234", ROUTR_WORKER: "1", HYPHA_TASK_ID: "T-1" },
      id = { session_id: "codex-" + crypto.randomUUID() };
    mkdirSync(broken);
    const hook = (event: keyof typeof codex.hooks, PATH: string) =>
      m.run(shell, codex.hooks[event][0]!.hooks[0]!.command, id, { ...marks, PATH }, server);
    const path = [join(m.top, "bin"), process.env.PATH].join(delimiter);
    const before = inbox.calls.length;
    await hook("SessionStart", path);
    // From now on the system does not say what is above a hook, and takes its time over it.
    writeFileSync(
      join(broken, "ps"),
      `#!/bin/sh\n[ "$1" = -axo ] || exec /bin/ps "$@"\necho x >> "${asked}"\nexec sleep 20\n`,
      { mode: 0o755 },
    );
    // A prompt that has to list the session again.
    writeFileSync(join(m.top, "home", "projects"), "acme/app\tlisted\n");
    await hook("UserPromptSubmit", broken + delimiter + path);
    const began = Date.now();
    await hook("SessionEnd", broken + delimiter + path);
    expect(Date.now() - began).toBeLessThan(2500);
    const calls = inbox.calls.slice(before);
    expect(calls).toMatchObject([
      { kind: "session", available: "1" },
      { kind: "session", available: "0" },
      { kind: "session", ended: "1" },
    ]);
    for (const c of calls) expect(c.lead).toBeUndefined();
    expect(existsSync(asked)).toBe(false);
  },
);

const kept = (end: string) => {
  const dir = join(m.top, "state", "sessions");
  return readdirSync(dir)
    .filter((f) => f.endsWith(end))
    .map((f) => readFileSync(join(dir, f), "utf8"));
};

it("shows the takeover once when peers and the inbox both bring it", async () => {
  const warning = "This work moved to T-1 on desk at noon. Do not go on with it.";
  inbox.news = "Some news.";
  await m.run(shell, declare);
  inbox.news = warning + "\nMore news.";
  inbox.pending.set("1", warning);
  inbox.pending.set("2", message(2));
  const { out } = await m.run(shell, prompt);
  expect(out.split(warning)).toHaveLength(2);
  expect(out).toContain("More news.");
  expect(out).toContain("Question 2");
  expect(inbox.read).toEqual(["1,2"]);
});

it("asks again for peers after a refusal that passes, and never a hub without that route", async () => {
  for (const status of [403, 409, 429]) {
    inbox.peers = status;
    await m.run(shell, declare);
    expect(kept("").some((x) => x.includes('"askAfter"'))).toBe(true);
    expect(kept("").some((x) => x.includes('"seen":false'))).toBe(false);
  }
  inbox.peers = 404;
  await m.run(shell, declare, { session_id: "another" });
  expect(kept("").some((x) => x.includes('"seen":false'))).toBe(true);
}, 20000);

it("marks the turn that a message began in an idle Claude session, and leaves a prompt's own mark", async () => {
  const env = { CLAUDE_CODE_SESSION_ID: session };
  await m.run(shell, declare, {}, env);
  expect(kept(".active")).toEqual([]);
  inbox.pending.set("1", message(1));
  expect((await m.run(shell, wake, {}, env)).code).toBe(2);
  const woken = kept(".active");
  expect(woken).toHaveLength(1);
  await m.run(shell, prompt, {}, env);
  const own = kept(".active");
  expect(own).not.toEqual(woken);
  inbox.pending.set("2", stop);
  expect((await m.run(shell, wake, {}, env)).code).toBe(2);
  expect(kept(".active")).toEqual(own);
}, 30000);

it("shows the items of another workspace on the same hub, whose numbers begin anew", async () => {
  await m.run(shell, declare);
  inbox.pending.set("100", message(100));
  expect((await m.run(shell, prompt)).out).toContain("Question 100");
  const token = join(m.top, "home", "token");
  writeFileSync(
    token,
    readFileSync(token, "utf8")
      .trim()
      .replace(/.$/, (c) => (c === "A" ? "B" : "A")),
  );
  inbox.pending.set("1", message(1));
  expect((await m.run(shell, prompt)).out).toContain("Question 1");
  expect(inbox.read).toEqual(["100", "1"]);
}, 20000);

it("shows a batch once across a prompt, a waiter and a replay that adds another message", async () => {
  await m.run(shell, declare);
  inbox.pending.set("1", message(1));
  const waiter = m.start(shell, wake),
    response = await m.run(shell, prompt);
  await m.until(() => inbox.read.length > 0);
  inbox.pending.set("1", message(1));
  inbox.pending.set("2", message(2));
  const next = await m.run(shell, prompt);
  await m.run(shell, claude.hooks.SessionEnd[0]!.hooks[0]!.command);
  const all = response.out + next.out + (await waiter.done).err;
  for (const n of [1, 2]) expect(all.split(message(n))).toHaveLength(2);
}, 30000);

it("rearms Claude Code during a turn, batches nearby messages and passes a stop immediately", async () => {
  const env = { CLAUDE_CODE_SESSION_ID: session };
  await m.run(shell, declare, {}, env);
  const waiters = [m.start(shell, wake, {}, env), m.start(shell, wake, {}, env)];
  await Bun.sleep(1000);
  inbox.pending.set("1", message(1));
  const two = await Promise.all(waiters.map((w) => w.done));
  expect(two.map((x) => x.code).sort()).toEqual([0, 2]);
  expect(two.map((x) => x.err).join("")).toContain(message(1));
  const started = Date.now();
  inbox.pending.set("2", message(2));
  const next = m.start(shell, rearm, {}, env);
  await Bun.sleep(500);
  inbox.pending.set("3", message(3));
  const r = await next.done;
  expect(Date.now() - started).toBeGreaterThan(18000);
  expect(r.code).toBe(2);
  expect(r.err).toContain(message(2) + "\n\n" + message(3));
  inbox.pending.set("4", stop);
  const last = await m.run(shell, rearm, {}, env);
  expect(last.err).toContain(stop);
  expect(inbox.read).toEqual(["1", "2,3", "4"]);
}, 40000);

it.skipIf(process.platform === "win32")(
  "steers a busy Codex thread repeatedly, waits through a refusal and starts a turn only when idle",
  async () => {
    // Keep the Unix socket below the system limit even with a long temporary folder.
    const temp = realpathSync(mkdtempSync("/tmp/hypha-codex-"));
    const env = { CODEX_HOME: temp };
    const dir = join(env.CODEX_HOME, "app-server-control");
    mkdirSync(dir, { recursive: true });
    const unix = join(dir, "app-server-control.sock");
    const actions: string[] = [],
      params: Record<string, unknown>[] = [];
    let idle = false;
    const server = Bun.serve({
      unix,
      fetch(req, s) {
        s.upgrade(req);
      },
      websocket: {
        message(ws, raw) {
          const call = JSON.parse(String(raw));
          const { method, id } = call;
          if (!id) return;
          const answer = (result: unknown) => ws.send(JSON.stringify({ id, result }));
          if (method === "initialize") answer({});
          else if (method === "thread/read")
            answer({ thread: { id: session, cwd: m.app, status: { type: idle ? "idle" : "active" } } });
          else if (method === "thread/turns/list") answer({ data: [{ id: "running", status: "inProgress" }] });
          else {
            actions.push(method);
            params.push(call.params);
            if (actions.length === 1)
              ws.send(JSON.stringify({ id, error: { data: { activeTurnNotSteerable: { turnKind: "review" } } } }));
            else answer(idle ? { turn: { id: "next" } } : { turnId: "running" });
          }
        },
      },
    });
    const hooks = codex.hooks;
    try {
      await m.run(shell, hooks.SessionStart[0]!.hooks[0]!.command, {}, env);
      inbox.pending.set("1", message(1));
      expect(hooks.SessionStart[0]!.hooks).toHaveLength(1);
      await m.until(() => actions.length === 1, 5000);
      expect(inbox.read).toEqual([]);
      const show = async (n: number, words: string) => {
        await m.until(() => actions.length >= n, 26000);
        expect(inbox.read.length).toBe(n - 2);
        const result = await m.run(shell, hooks.UserPromptSubmit[0]!.hooks[0]!.command, {}, env);
        expect(JSON.parse(result.out).hookSpecificOutput.additionalContext).toContain(words);
      };
      await show(2, message(1));
      const started = Date.now();
      inbox.pending.set("2", message(2));
      await show(3, message(2));
      expect(Date.now() - started).toBeGreaterThan(18000);
      inbox.pending.set("3", stop);
      await show(4, stop);
      idle = true;
      inbox.pending.set("4", stop);
      await show(5, stop);
      expect(actions).toEqual(["turn/steer", "turn/steer", "turn/steer", "turn/steer", "turn/start"]);
      for (const p of params.slice(0, 4)) expect(p).toMatchObject({ threadId: session, expectedTurnId: "running" });
      expect(JSON.stringify(params)).not.toContain("Question");
      expect(inbox.read).toEqual(["1", "2", "3", "4"]);
      await m.run(shell, hooks.SessionEnd[0]!.hooks[0]!.command, {}, env);
      inbox.pending.set("5", stop);
      await Bun.sleep(2500);
      expect(actions).toHaveLength(5);
    } finally {
      server.stop(true);
      rmSync(temp, { recursive: true, force: true });
    }
  },
  50000,
);
