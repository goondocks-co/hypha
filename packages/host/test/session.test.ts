// The session core, run as a harness's hooks run it: the real command, in a process of its own, with a
// throwaway home, against a stand-in hub. The stand-in knows nothing of its own: it answers a call only with
// the exchange packages/protocol/src/hook.ts records for the situation the test put it in, and a call the
// record does not hold fails the test. The hub's own tests prove the real hub gives those same answers.
import { afterEach, beforeEach, expect, it } from "bun:test";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { CORE_AGENT, HOOK_EXCHANGES, PROTOCOL_VERSION } from "@hypha/protocol";
import { WOKE } from "../src/drivers/session";
import { asset, clearOld, update } from "../src/update";
import { MAIN, TOKEN, around as system, remove, standIn, type StandIn } from "./standin";

let top: string, home: string, state: string, app: string;
let hub: StandIn;

beforeEach(() => {
  top = realpathSync(mkdtempSync(join(tmpdir(), "hypha-session-")));
  [home, state, app] = ["home", "state", "app"].map((d) => join(top, d)) as [string, string, string];
  for (const d of [home, state, app]) mkdirSync(d);
  Bun.spawnSync(["git", "init", "-q", app]);
  Bun.spawnSync(["git", "-C", app, "remote", "add", "origin", "git@example.test:acme/app.git"]);
  hub = standIn();
  writeFileSync(join(home, "token"), TOKEN + "\n");
  writeFileSync(join(home, "url"), hub.origin + "/\n");
  choose("reachable");
});
afterEach(async () => {
  hub.stop();
  await remove(top);
  expect(hub.unrecorded).toEqual([]); // the core asked the hub nothing the hub was not shown to answer
});

const choose = (mode: string, project = "acme/app") => writeFileSync(join(home, "projects"), `${project}\t${mode}\n`);
const SESSION = "0a1b2c3d-1111-2222-3333-444455556666";
const stdin = (more: object = {}, cwd = app) =>
  JSON.stringify({ session_id: SESSION, cwd, hook_event_name: "X", ...more });

/** What a session's hooks find around them: the throwaway home and nothing of the person's own. */
const around = (): Record<string, string | undefined> => ({
  ...system(),
  PATH: process.env.PATH,
  HOME: top,
  HYPHA_HOME: home,
  HYPHA_STATE: state,
  USER: "ann",
});

/** Start the command. `input`: what the hook is given on stdin. */
function start(
  what: string[],
  o: { harness?: string; input?: string; env?: Record<string, string>; cwd?: string; program?: string } = {},
) {
  const p = Bun.spawn(
    [
      o.program ?? process.execPath,
      MAIN,
      "session",
      ...what,
      ...(o.harness === "" ? [] : ["--harness", o.harness ?? "claude"]),
    ],
    {
      cwd: o.cwd ?? app,
      env: { ...around(), ...o.env },
      stdin: new Blob([o.input ?? stdin()]),
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const out = new Response(p.stdout).text(),
    err = new Response(p.stderr).text();
  return { p, done: Promise.all([p.exited, out, err]) };
}
const run = (what: string[], o: Parameters<typeof start>[1] = {}) => start(what, o).done;
const until = async (test: () => boolean, ms = 8000) => {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(25)) if (test()) return;
  throw new Error("waited too long");
};
const records = () => (existsSync(join(state, "sessions")) ? readdirSync(join(state, "sessions")) : []);
const record = () =>
  JSON.parse(
    readFileSync(
      join(
        state,
        "sessions",
        records().find((f) => f.endsWith(".json"))!,
      ),
      "utf8",
    ),
  );
const routes = () => hub.routes();
const exchange = (shows: string) => HOOK_EXCHANGES.find((x) => x.shows.startsWith(shows))!;

it("lists a session, tells it the name the hub gave, and says on every call what it is", async () => {
  const marks = join(top, "env");
  writeFileSync(marks, "");
  const [code, out, err] = await run(["declare"], { env: { CLAUDE_ENV_FILE: marks, BAGGAGE: "team=core" } });
  expect([code, err]).toEqual([0, ""]);
  expect(out).toStartWith('You are in Hypha as agent "app-ann" (already declared;');
  expect(out).toContain("what arrives is shown to you as it comes");
  expect(hub.calls).toHaveLength(1);
  expect(hub.calls[0]).toMatchObject({
    route: "declare",
    fields: { login: "ann", harness: "claude", kind: "session", project: "acme/app", available: "1" },
    protocol: String(PROTOCOL_VERSION),
  });
  expect(hub.calls[0]!.said).toMatch(new RegExp(`^${CORE_AGENT}\\S+ \\(session; claude\\)$`));
  // Nothing of the harness's own id leaves the machine.
  expect(hub.calls[0]!.fields.session).toMatch(/^[0-9a-f]{32}$/);
  expect(JSON.stringify(hub.calls)).not.toContain(SESSION.slice(0, 13));
  expect(record()).toMatchObject({ agent: "app-ann", kind: "session", project: "acme/app", mode: "reachable" });
  // What the session launches is told who launched it, and keeps the marks it had.
  expect(readFileSync(marks, "utf8")).toBe('export BAGGAGE="hypha.agent=app-ann,hypha.sid=0a1b,team=core"\n');
});

it("keeps unattended runs out until the project or the session opts in", async () => {
  choose("asked");
  const rollout = join(top, "rollout.jsonl");
  writeFileSync(rollout, JSON.stringify({ type: "session_meta", payload: { source: "exec" } }) + "\n");
  for (const o of [
    { env: { CLAUDE_CODE_SESSION_ATTENDED: "0" } },
    { env: { CLAUDE_CODE_ENTRYPOINT: "sdk-js" } },
    { harness: "codex", input: stdin({ source: "startup", transcript_path: rollout }) },
    { harness: "codex", input: stdin({ transcript_path: null }) },
  ] as Parameters<typeof start>[1][]) {
    expect(await run(["declare"], o)).toEqual([0, "", ""]);
    expect(await run(["context"], o)).toEqual([0, "", ""]);
    expect(await run(["headers"], o)).toEqual([0, "{}\n", ""]);
  }
  expect(routes()).toEqual([]);
  expect((await run(["status", SESSION], { harness: "codex" }))[1]).toContain("unattended run");
  const background = { CLAUDE_CODE_SESSION_ATTENDED: "0", CLAUDE_JOB_DIR: top };
  const alone = { env: { CLAUDE_CODE_SESSION_ATTENDED: "0" }, input: stdin({ session_id: "in-the-background" }) };
  expect(await run(["declare"], alone)).toEqual([0, "", ""]);
  const opened = { env: background, input: stdin({ session_id: "in-the-background" }) };
  expect((await run(["declare"], opened))[1]).toStartWith("You are in");
  const env = { CLAUDE_CODE_SESSION_ATTENDED: "0" };
  expect((await run(["declare"], { env: { ...env, HYPHA_MODE: "reachable" } }))[1]).toStartWith("You are in");
  choose("listed");
  expect((await run(["declare"], { env }))[1]).toStartWith("You are listed");
});

it("does nothing in a project that is off, in a task a host runs, or for a helper inside a session", async () => {
  choose("off");
  expect(await run(["declare"])).toEqual([0, "", ""]);
  expect(await run(["context"])).toEqual([0, "", ""]);
  choose("reachable");
  expect(await run(["context"])).toEqual([0, "", ""]); // it started in a project that was off, and stays out
  for (const event of ["declare", "context", "wake", "keep", "end"]) {
    expect(await run([event], { env: { HYPHA_TASK_ID: "T-1" }, input: stdin({ session_id: "in-a-task" }) })).toEqual([
      0,
      "",
      "",
    ]);
    expect(await run([event], { input: stdin({ session_id: "with-helper", agent_id: "a1" }) })).toEqual([0, "", ""]);
    expect(await run([event], { input: "not json" })).toEqual([0, "", ""]);
    expect(await run([event], { input: "{}" })).toEqual([0, "", ""]);
  }
  expect(hub.calls).toEqual([]);
});

// A plugin's hooks file is written once, and the program under it is updated on its own: either may be the
// newer. What a later plugin's line says that this program does not know is not for it: it does nothing, says
// nothing, and ends with 0, so the session is neither stopped nor shown words it cannot use.
it("does nothing and says nothing for a hook line of a later plugin: an event, a flag or a harness it does not know", async () => {
  for (const later of [
    ["an-event-of-a-later-plugin"],
    ["declare", "--a-later-flag"],
    ["context", "--a-later-flag", "its value"],
    ["wake", "more"],
    ["end", "--quietly"],
  ])
    expect(await run(later)).toEqual([0, "", ""]);
  expect(await run(["declare"], { harness: "a-later-harness" })).toEqual([0, "", ""]);
  expect(await run(["headers"], { harness: "a-later-harness" })).toEqual([0, "{}\n", ""]);
  expect(hub.calls).toEqual([]);
  expect(records()).toEqual([]);
});

it("tells a machine that is not signed in how to sign in, and lists the session at the next prompt once it is", async () => {
  rmSync(join(home, "token"));
  const [, out] = await run(["declare"]);
  expect(out).toBe(
    "This project takes part in Hypha, but this host is not signed in. Tell the person to sign it in with /hypha:link.\n",
  );
  expect(await run(["context"])).toEqual([0, "", ""]);
  expect(hub.calls).toEqual([]);
  writeFileSync(join(home, "token"), TOKEN + "\n");
  hub.given = ["signed in", "an offer waiting"];
  const [, later] = await run(["context"]);
  expect(later).toStartWith('You are in Hypha as agent "app-ann"');
  expect(later).toContain("You are offered T-1.");
  expect(routes()).toEqual(["declare", "inbox", "ack"]);
});

it("says nothing when the hub cannot be reached, and lists the session when it is back", async () => {
  writeFileSync(join(home, "url"), "http://127.0.0.1:9\n");
  expect(await run(["declare"])).toEqual([0, "", ""]);
  expect(await run(["context"])).toEqual([0, "", ""]);
  expect(records()).toEqual([]);
  writeFileSync(join(home, "url"), hub.origin + "\n");
  hub.given = ["signed in", "nothing waiting"];
  expect((await run(["context"]))[1]).toStartWith('You are in Hypha as agent "app-ann"');
  expect(routes()).toEqual(["declare", "inbox"]);
});

it("shows what arrived before it says it was read", async () => {
  await run(["declare"]);
  hub.given = ["nothing waiting"];
  expect(await run(["context"])).toEqual([0, "", ""]);
  hub.given = ["an offer waiting"];
  // The hook is ended while its acknowledgement is under way: the words must be with the session by then.
  const { p, done } = start(["context"]);
  hub.on.ack = async () => {
    await Bun.sleep(200);
    p.kill();
  };
  const [, out] = await done;
  expect(out).toContain('This arrived for you in Hypha as agent "app-ann"');
  expect(out).toContain(exchange("what arrived is given as words").body);
  expect(hub.calls.slice(-2)).toMatchObject([
    { route: "inbox", fields: { agent: "app-ann", wait: "0" } },
    { route: "ack", fields: { agent: "app-ann", ids: "1" } },
  ]);
});

it("lists a Codex thread by the same rule, and gives it its context as Codex takes it", async () => {
  const [, out] = await run(["declare"], { harness: "codex" });
  expect(out).toStartWith('You are in Hypha as agent "app-ann"');
  expect(hub.calls[0]!.fields).toMatchObject({ harness: "codex", kind: "session", login: "ann", project: "acme/app" });
  hub.given = ["an offer waiting"];
  const [, shown] = await run(["context"], { harness: "codex" });
  expect(shown).toMatch(/^[\x20-\x7e]+\n$/);
  expect(JSON.parse(shown).hookSpecificOutput).toEqual({
    hookEventName: "UserPromptSubmit",
    additionalContext: expect.stringContaining("You are offered T-1."),
  });
  expect(routes()).toEqual(["declare", "inbox", "ack"]);
  // No idle wake without Codex's local server: what arrives waits for the next prompt.
  expect(await run(["wake"], { harness: "codex", env: { CODEX_HOME: join(top, "no-codex") } })).toEqual([0, "", ""]);
});

it("wakes an idle session with what arrived: shown first, acknowledged after, and only then is the waiter done", async () => {
  await run(["declare"]);
  hub.given = ["nothing waiting"];
  const { done } = start(["wake"]);
  await until(() => routes().filter((r) => r === "inbox").length >= 1);
  hub.given = ["an offer waiting"];
  const [code, out, err] = await done;
  expect([code, out]).toEqual([WOKE, ""]);
  expect(err).toStartWith('This arrived for you in Hypha as agent "app-ann".');
  expect(err).toContain("You are offered T-1.");
  expect(hub.calls.at(-1)).toMatchObject({ route: "ack", fields: { agent: "app-ann", ids: "1" } });
  expect(hub.calls.at(-2)).toMatchObject({ route: "inbox", fields: { agent: "app-ann", wait: "25" } });
});

it("keeps one waiter for a session: the newest, and the one before ends without showing anything", async () => {
  await run(["declare"]);
  hub.given = ["nothing waiting"];
  const first = start(["wake"]);
  await until(() => routes().filter((r) => r === "inbox").length >= 1);
  const second = start(["wake"]);
  expect(await first.done).toEqual([0, "", ""]);
  hub.given = ["an offer waiting"];
  const [code, , err] = await second.done;
  expect(code).toBe(WOKE);
  expect(err).toContain("You are offered T-1.");
  expect(routes().filter((r) => r === "ack")).toHaveLength(1);
}, 30_000);

// A closed window is how many sessions end, and no hook runs then. The machine knows what the hub cannot:
// whether the session's process is still there.
it("says for a session whose process has gone that it ended, before the next one here is named", async () => {
  await run(["declare"]);
  const file = join(state, "sessions", records()[0]!),
    first = records()[0]!.replace(".json", ""),
    entry = JSON.parse(readFileSync(file, "utf8"));
  const other = { input: stdin({ session_id: "ffffffff-0000-0000-0000-000000000000" }) };
  // While that process is there, the next session's first hook says nothing of the first.
  writeFileSync(file, JSON.stringify({ ...entry, pid: process.pid }));
  hub.given = ["a session listed"];
  hub.calls = [];
  await run(["declare"], other);
  expect(hub.calls.map((c) => [c.route, c.fields.session === first, c.fields.ended])).toEqual([
    ["declare", false, undefined],
  ]);
  expect(records()).toHaveLength(2);
  // Its process goes (a number no process has: one that ran and ended).
  const was = Bun.spawn([process.execPath, "-e", ""]);
  await was.exited;
  writeFileSync(file, JSON.stringify({ ...entry, pid: was.pid }));
  // A hub that cannot be reached is not told, so the record waits for the next time.
  writeFileSync(join(home, "url"), "http://127.0.0.1:1/\n");
  await run(["declare"], other);
  expect(records()).toContain(`${first}.json`);
  writeFileSync(join(home, "url"), hub.origin + "/\n");
  writeFileSync(file, JSON.stringify({ ...entry, pid: was.pid }));
  hub.calls = [];
  await run(["declare"], other);
  expect(hub.calls.map((c) => [c.route, c.fields.session === first, c.fields.ended, c.fields.available])).toEqual([
    ["declare", true, "1", "0"],
    ["declare", false, undefined, "1"],
  ]);
  expect(hub.calls[0]!.fields).toMatchObject({ kind: "session", project: "acme/app", harness: "claude" });
  expect(records()).toEqual([expect.not.stringContaining(first)]);
});

it.skipIf(process.platform !== "win32")(
  "learns the number of the session's process on Windows from a hook that watches it",
  async () => {
    await run(["declare"]);
    const entry = () =>
      JSON.parse(
        readFileSync(
          join(
            state,
            "sessions",
            records().find((f) => f.endsWith(".json"))!,
          ),
          "utf8",
        ),
      );
    expect(entry().pid).toBeUndefined();
    hub.given = ["nothing waiting"];
    const waiter = start(["wake"]);
    // Long enough for a second answer when a busy machine was too slow with the first.
    await until(() => entry().pid === process.pid, 60_000);
    hub.given = ["a session listed", "nothing waiting"];
    await run(["end"]);
    await waiter.done;
  },
  90_000,
);

it("ends a waiter with its session, and with a refusal", async () => {
  await run(["declare"]);
  hub.given = ["nothing waiting"];
  // The session: a process that starts the hook through a shell, as a harness does, and then goes. The shell
  // is the one a harness runs a hook's line in there, and it stays between the two for as long as the hook runs.
  const windows = process.platform === "win32",
    lives = windows ? 10_000 : 1500;
  const shell = windows
    ? [
        "powershell",
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        // (Written without a command of PowerShell's own, which it would go through its modules for.)
        '& $env:BUN $env:MAIN session wake --harness claude; [IO.File]::WriteAllText($env:MARKS, "$LASTEXITCODE")',
      ]
    : ["sh", "-c", `"$BUN" "$MAIN" session wake --harness claude; echo $? > "$MARKS"`];
  // On Windows the program takes the shell with it as it goes, and nothing is left to say how the hook ended.
  const marks = join(top, "waiter");
  writeFileSync(
    join(top, "harness.ts"),
    `Bun.spawn(${JSON.stringify(shell)}, { stdin: new Blob([process.env.INPUT]), stdout: "ignore", stderr: "ignore" });
     await Bun.sleep(${lives}); process.exit(0);`,
  );
  hub.calls = [];
  const session = Bun.spawn([process.execPath, join(top, "harness.ts")], {
    env: { ...around(), BUN: process.execPath, MAIN, MARKS: marks, INPUT: stdin() },
    stdout: "ignore",
    stderr: "ignore",
  });
  await until(() => hub.calls.length > 0, 30_000); // it waits while its session is there
  await session.exited;
  if (windows) {
    await Bun.sleep(4500);
    const asked = hub.calls.length;
    await Bun.sleep(4500);
    expect(hub.calls.length).toBe(asked); // it asks no more
  } else {
    await until(() => existsSync(marks) && readFileSync(marks, "utf8").trim() !== "", 30_000);
    expect(readFileSync(marks, "utf8").trim()).toBe("0");
  }
  // Refused: asking again changes nothing.
  hub.given = ["signed out"];
  hub.calls = [];
  expect(await run(["wake"])).toEqual([0, "", ""]);
  expect(routes()).toEqual(["inbox"]);
}, 150_000);

const claim = (answer: object, harness: "claude" | "codex" = "claude") =>
  stdin({
    tool_name: harness === "claude" ? "mcp__plugin_hypha_hypha__claim" : "mcp__hypha__claim",
    tool_input: { agent: "app-ann", task_id: "T-1" },
    tool_response:
      harness === "claude"
        ? [{ type: "text", text: JSON.stringify(answer) }]
        : { content: [{ type: "text", text: JSON.stringify(answer) }], isError: false },
  });

it.each(["claude", "codex"] as const)(
  "keeps a task a %s session claimed, until the hub says it has ended",
  async (harness) => {
    await run(["declare"], { harness });
    hub.given = ["a claim held"];
    const env = { HYPHA_KEEP_S: "0.1" };
    // Whatever order the hub's answer is written in: it is read as what it is.
    const keeper = start(["keep"], { harness, env, input: claim({ epoch: 1, expires: 5, ok: true }, harness) });
    await until(() => routes().filter((r) => r === "renew").length >= 3);
    hub.given = ["a claim ended"];
    expect(await keeper.done).toEqual([0, "", ""]);
    expect(hub.calls.at(-1)).toMatchObject({ route: "renew", fields: { agent: "app-ann", task: "T-1", epoch: "1" } });
  },
);

// What waits in the background for an open session is this program, as long as it is open: so the program's
// file is in use whenever it is updated, and on Windows a file in use can be renamed but not replaced or
// removed. Here the program is one file of its own, as a release installs it (a copy of the runtime that runs
// this checkout), and the update is the real one, given a release to find.
it("is updated while a waiter and a keeper of an open session run from it, and both go on as the new program", async () => {
  const windows = process.platform === "win32",
    bin = join(top, "bin"),
    self = join(bin, windows ? "hypha-host.exe" : "hypha-host");
  mkdirSync(bin);
  copyFileSync(process.execPath, self);
  chmodSync(self, 0o755);
  const sum = new Bun.CryptoHasher("sha256").update(readFileSync(process.execPath)).digest("hex");
  // A release whose file is the same program again: another file all the same.
  const release = (version: string) => ({
    channel: "stable" as const,
    current: "0.0.1",
    self,
    built: true,
    base: () => "https://files.test",
    // The file is the runtime, which says its own version: asking it is update.test.ts's to check.
    runs: () => version,
    fetchFn: async (url: string) =>
      url.startsWith("https://api.github.com/")
        ? Response.json([{ tag_name: `v${version}` }])
        : url.endsWith("/SHA256SUMS")
          ? new Response(`${sum}  ${asset()}\n`)
          : new Response(Bun.file(process.execPath)),
  });
  await run(["declare"]);
  hub.given = ["nothing waiting", "a claim held"];
  const waiter = start(["wake"], { program: self }),
    keeper = start(["keep"], { program: self, env: { HYPHA_KEEP_S: "0.2" }, input: claim({ ok: true, epoch: 1 }) });
  await until(() => routes().includes("inbox") && routes().includes("renew"), 30_000);
  // And something run from it that does not end by itself, as a host kept running does not.
  const stays = Bun.spawn([self, "-e", "await Bun.sleep(300000)"], { stdout: "ignore", stderr: "ignore" });
  await Bun.sleep(500);

  expect(await update(release("0.0.2"))).toMatchObject({ ok: true, updated: true });
  // Both find the program replaced and go on as the new file, with nothing shown and nothing woken. Windows cannot put
  // one program in another's place: there both end, and the next ones are the new file.
  let next = waiter;
  if (windows) {
    expect(await waiter.done).toEqual([0, "", ""]);
    expect(await keeper.done).toEqual([0, "", ""]);
    next = start(["wake"], { program: self });
  }
  await Bun.sleep(3000);
  const count = (route: string) => routes().filter((r) => r === route).length,
    [asked, renewed] = [count("inbox"), count("renew")];
  await until(() => count("inbox") > asked && (windows || count("renew") > renewed), 30_000);
  if (windows) expect(readdirSync(bin).sort()).toEqual(["hypha-host.exe", "hypha-host.exe.old"]);
  else expect(readdirSync(bin)).toEqual(["hypha-host"]);

  hub.given = ["a session listed", "nothing waiting", "a claim held"];
  await run(["end"], { program: self });
  expect(await next.done).toEqual([0, "", ""]);
  expect(await keeper.done).toEqual([0, "", ""]);
  // Once nothing runs from them, what was moved aside is cleared at the next start of anything.
  stays.kill();
  await stays.exited;
  for (let n = 0; n < 50 && readdirSync(bin).length > 1; n++) {
    clearOld(self);
    await Bun.sleep(200);
  }
  expect(readdirSync(bin)).toEqual([basename(self)]);
}, 180_000);

// `hypha-host uninstall` stops the host, and ends what waits in the background for open sessions too: nothing
// of Hypha is left running on a machine it was removed from.
it("ends every waiter and keeper when the program is uninstalled, and says for each session that it has gone", async () => {
  await run(["declare"]);
  hub.given = ["nothing waiting", "a claim held"];
  const waiter = start(["wake"]),
    keeper = start(["keep"], { input: claim({ ok: true, epoch: 1 }) }); // renewing at its usual half minute
  await until(() => routes().includes("inbox"));
  await Bun.sleep(300);
  hub.given = ["a session listed", "nothing waiting"];
  hub.calls = [];
  writeFileSync(
    join(top, "leave.ts"),
    `import { leave } from ${JSON.stringify(join(import.meta.dir, "../src/session"))};\nconsole.log(JSON.stringify(await leave(process.env)));\n`,
  );
  const left = Bun.spawn([process.execPath, join(top, "leave.ts")], { env: around(), stdout: "pipe", stderr: "pipe" });
  expect([(await new Response(left.stdout).text()).trim(), await new Response(left.stderr).text()]).toEqual([
    '{"sessions":1,"told":1}',
    "",
  ]);
  expect(hub.calls.find((c) => c.route === "declare")!.fields).toMatchObject({ ended: "1", available: "0" });
  const t = Date.now();
  expect(await waiter.done).toEqual([0, "", ""]);
  expect(await keeper.done).toEqual([0, "", ""]);
  expect(records()).toEqual([]); // looked at now: Windows lists a deleted file for as long as another program reads it
  expect(Date.now() - t).toBeLessThan(10_000);
}, 60_000);

it("gives the connector this machine's sign-in only in a project that takes part, and only for the hub that issued it", async () => {
  const cmd = async (env: Record<string, string> = {}, args: string[] = [app]) =>
    JSON.parse((await run(["headers", ...args], { env, input: "", cwd: top }))[1]);
  const mine = { Authorization: `Bearer ${TOKEN}` };
  expect(await cmd({ CLAUDE_CODE_MCP_SERVER_URL: hub.origin + "/mcp" })).toEqual(mine);
  expect(await cmd()).toEqual(mine); // a Claude Code that does not say where the connection goes
  expect(await cmd({ CLAUDE_CODE_MCP_SERVER_URL: "https://another-hub.example/mcp" })).toEqual({});
  expect(await cmd({ CLAUDE_CODE_MCP_SERVER_URL: hub.origin + ".evil.example/mcp" })).toEqual({});
  expect(await cmd({}, [top])).toEqual(mine); // The machine default covers a folder without an origin.
  expect(await cmd({ HYPHA_MODE: "listed" }, [top])).toEqual(mine);
  choose("off");
  expect(await cmd()).toEqual({});
  expect(await cmd({ BAGGAGE: "hypha.agent=app-ann,hypha.sid=ffff" })).toEqual({}); // Off applies to workers too.
  choose("listed");
  expect(await cmd()).toEqual(mine);
  rmSync(join(home, "token"));
  expect(await cmd()).toEqual({});
  // Codex signs its own connection in: the core has nothing to give it.
  writeFileSync(join(home, "token"), TOKEN + "\n");
  expect(JSON.parse((await run(["headers", app], { harness: "codex", input: "" }))[1])).toEqual({});
  expect(hub.calls).toEqual([]);
});
