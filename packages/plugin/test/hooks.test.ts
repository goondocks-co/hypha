// The plugin's scripts, run as Claude Code runs them, against a stand-in hub that records what it is sent.
import { afterAll, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import manifest from "../.claude-plugin/plugin.json";
import { PROTOCOL_VERSION } from "../../protocol/src/index";

// Git's shell on Windows starts each small program many times more slowly than a shell elsewhere does.
const SLOW = process.platform === "win32" ? 120_000 : 20_000;

const scripts = join(import.meta.dir, "..", "scripts"),
  TOKEN = `TTEST.hyp_${"a".repeat(64)}`;
const seen: { path: string; auth: string | null; said: (string | null)[]; form: Record<string, string> }[] = [];
let waiting: { ids: string; text: string } | null = null,
  refusal: { status: number; text: string } | null = null, // what the hub answers every hook route with, when set
  given = false, // the test has been given the words that are waiting
  readAfterGiven: boolean | null = null, // whether they had been given when the hub was told they were read
  declareStatus = 200,
  approved = false,
  renewals = 0,
  polls = 0;
const hub = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(req) {
    const u = new URL(req.url),
      form = Object.fromEntries(
        req.method === "POST" && !u.pathname.startsWith("/link/")
          ? new URLSearchParams(await req.text())
          : u.searchParams,
      );
    seen.push({
      path: u.pathname,
      auth: req.headers.get("authorization"),
      said: [req.headers.get("hypha-protocol"), req.headers.get("user-agent")],
      form,
    });
    if (refusal && u.pathname.startsWith("/hook/")) return new Response(refusal.text, { status: refusal.status });
    if (u.pathname === "/hook/declare")
      return new Response(declareStatus === 200 ? "ok" : "The name belongs to someone else's agent.", {
        status: declareStatus,
      });
    if (u.pathname === "/hook/inbox")
      return waiting
        ? new Response(waiting.text, { headers: { "x-hypha-ack": waiting.ids } })
        : new Response(null, { status: 204 });
    if (u.pathname === "/hook/ack") {
      await Bun.sleep(300); // long enough for words printed before this call to have reached the test
      readAfterGiven = given;
      waiting = null;
      return new Response("ok");
    }
    if (u.pathname === "/hook/renew")
      return renewals-- > 0 ? new Response("ok") : new Response("T-7 is not held by lead-app.", { status: 400 });
    if (u.pathname === "/link/start")
      return Response.json({
        device: "hyd_made_up",
        code: "ABCD-EFGH",
        expires: Date.now() + 60_000,
        say: "/hypha-test link ABCD-EFGH",
      });
    if (u.pathname === "/link/poll") {
      approved = polls++ > 0;
      return Response.json({ ok: true, token: approved ? TOKEN : null });
    }
    return new Response("Not found", { status: 404 });
  },
});
afterAll(() => hub.stop(true));

/** A machine: a home for Hypha's files and a checkout of a made-up project. */
function machine(signedIn = true) {
  const top = mkdtempSync(join(tmpdir(), "hypha-plugin-")),
    home = join(top, "hypha"),
    project = join(top, "app");
  mkdirSync(home);
  mkdirSync(project);
  const git = (...a: string[]) => Bun.spawnSync(["git", "-C", project, ...a]);
  git("init", "-q");
  git("remote", "add", "origin", "git@example.test:acme/app.git");
  if (signedIn) writeFileSync(join(home, "token"), TOKEN + "\n", { mode: 0o600 });
  const run = async (
    script: string,
    args: string[],
    o: { stdin?: string; env?: Record<string, string>; cwd?: string; script?: string } = {},
  ) => {
    const p = Bun.spawn(["bash", o.script ?? join(scripts, script), ...args], {
      cwd: o.cwd ?? project,
      stdin: new Response(o.stdin ?? "{}").body!,
      stdout: "pipe",
      stderr: "pipe",
      env: {
        PATH: process.env.PATH!,
        HOME: top,
        USER: "pat",
        TMPDIR: top,
        HYPHA_HOME: home,
        HYPHA_URL: `http://127.0.0.1:${hub.port}`,
        ...o.env,
      },
    });
    const [out, err, code] = await Promise.all([
      new Response(p.stdout).text(),
      new Response(p.stderr).text(),
      p.exited,
    ]);
    return { out: out.trim(), err: err.trim(), code };
  };
  return {
    top,
    home,
    project,
    run,
    hook: (what: string, o: Parameters<typeof run>[2] = {}) =>
      run("hook.sh", [what], { stdin: '{"session_id":"abcd1234-ef"}', ...o }),
  };
}
/** Waits for what another process is about to do, which is seen only from outside: a file it writes. */
async function appears(path: string) {
  for (let i = 0; i < 200 && !existsSync(path); i++) await Bun.sleep(25);
}
const since = (n: number, path: string) => seen.slice(n).filter((s) => s.path === path);

describe("a session in a project", () => {
  it("says nothing leaves the machine until the project joins, and mentions that once", async () => {
    const m = machine(),
      n = seen.length;
    expect((await m.hook("declare")).out).toContain("has not chosen whether its sessions take part");
    expect((await m.hook("declare")).out).toBe("");
    expect((await m.hook("context")).out).toBe("");
    expect(seen.length).toBe(n);
    expect((await m.run("headers.sh", [m.project])).out).toBe("{}");
  });

  it("is listed under a name that says what and whose once the project joins, with this machine's sign-in", async () => {
    const m = machine(),
      n = seen.length,
      envFile = join(m.top, "env");
    expect((await m.run("join.sh", ["reachable"])).out).toContain("Hypha for acme/app: reachable");
    const r = await m.hook("declare", { env: { CLAUDE_ENV_FILE: envFile } });
    expect(r.out).toContain('You are in Hypha as agent "app-pat"');
    expect(since(n, "/hook/declare")[0]).toMatchObject({
      auth: `Bearer ${TOKEN}`,
      form: { agent: "app-pat", kind: "session", project: "acme/app", available: "1" },
    });
    expect(readFileSync(envFile, "utf8")).toContain('BAGGAGE="hypha.agent=app-pat,hypha.sid=abcd"');
    expect(JSON.parse((await m.run("headers.sh", [m.project])).out)).toEqual({ Authorization: `Bearer ${TOKEN}` });
    expect((await m.run("headers.sh", [m.top])).out).toBe("{}"); // another folder is another project
  });

  it("is only listed when that is what was chosen: nothing is fetched", async () => {
    const m = machine(),
      n = seen.length;
    await m.run("join.sh", ["listed"]);
    expect((await m.hook("declare")).out).toContain("Nothing is delivered to you");
    expect(since(n, "/hook/declare")[0]!.form.available).toBe("0");
    waiting = { ids: "7", text: "should not be fetched" };
    expect((await m.hook("context")).out).toBe("");
    expect(since(n, "/hook/inbox")).toEqual([]);
    waiting = null;
  });

  it("is shown what arrived, and only then says it was read", async () => {
    const m = machine(),
      n = seen.length;
    await m.run("join.sh", ["reachable"]);
    expect((await m.hook("context")).out).toBe("");
    waiting = { ids: "7,8", text: "You are offered T-3.\n> Fix the build" };
    const r = await m.hook("context");
    expect(r.out).toContain('This arrived for you in Hypha as agent "app-pat"');
    expect(r.out).toContain("You are offered T-3.\n> Fix the build");
    expect(since(n, "/hook/ack")[0]!.form).toEqual({ agent: "app-pat", ids: "7,8" });
  });

  it(
    "is woken when something arrives while it is idle, by one waiter only",
    async () => {
      const m = machine(),
        n = seen.length;
      await m.run("join.sh", ["reachable"]);
      const first = m.hook("wake");
      await appears(join(m.top, "hypha-wake-app-pat.pid"));
      const second = await m.hook("wake");
      expect([second.code, second.err]).toEqual([0, ""]);
      waiting = { ids: "9", text: "bob-session wrote to you in T-4.\n> Are you there?" };
      const r = await first;
      expect(r.code).toBe(2);
      expect(r.err).toContain("> Are you there?");
      expect(since(n, "/hook/ack")).toHaveLength(1);
    },
    SLOW,
  );

  it(
    "gives the session what arrived before it tells the hub it was read, at a prompt and on waking",
    async () => {
      const m = machine();
      await m.run("join.sh", ["reachable"]);
      for (const [what, stream] of [
        ["context", "stdout"],
        ["wake", "stderr"],
      ] as const) {
        waiting = { ids: "3", text: "You are offered T-5.\n> Check the order" };
        given = false;
        readAfterGiven = null;
        const p = Bun.spawn(["bash", join(scripts, "hook.sh"), what], {
          cwd: m.project,
          stdin: new Response('{"session_id":"abcd1234-ef"}').body!,
          stdout: "pipe",
          stderr: "pipe",
          env: { PATH: process.env.PATH!, HOME: m.top, USER: "pat", TMPDIR: m.top, HYPHA_HOME: m.home, HYPHA_URL: `http://127.0.0.1:${hub.port}` }, // prettier-ignore
        });
        let text = "";
        for await (const chunk of p[stream]) {
          text += new TextDecoder().decode(chunk);
          if (text.includes("> Check the order")) given = true;
        }
        await p.exited;
        expect([what, given, readAfterGiven]).toEqual([what, true, true]);
      }
    },
    SLOW,
  );

  it(
    "stops waiting when the session that started the wait has gone, and leaves what arrives unread",
    async () => {
      const m = machine(),
        lock = join(m.top, "hypha-wake-app-pat.pid");
      await m.run("join.sh", ["reachable"]);
      // A session that starts the waiter and then goes: a shell that leaves it running behind it.
      writeFileSync(join(m.top, "input"), '{"session_id":"abcd1234-ef"}');
      writeFileSync(
        join(m.top, "session.sh"),
        'bash "$1/hook.sh" wake < "$3/input" > "$3/wake.out" 2> "$3/wake.err" &\nwhile [ ! -f "$2" ]; do sleep 0.1; done\n',
      );
      const n = seen.length;
      const session = await m.run("session.sh", [scripts, lock, m.top], { script: join(m.top, "session.sh") });
      expect(session.code).toBe(0);
      expect(existsSync(lock)).toBe(true); // the waiter is running, and its session is gone
      waiting = { ids: "4", text: "You are offered T-6.\n> Nobody is here" };
      for (let i = 0; i < 400 && existsSync(lock); i++) await Bun.sleep(50); // it ends, and takes its mark with it
      expect(existsSync(lock)).toBe(false);
      expect(since(n, "/hook/ack")).toEqual([]);
      expect(readFileSync(join(m.top, "wake.err"), "utf8")).toBe("");
      waiting = null;
    },
    SLOW,
  );

  it("stops waiting when the hub refuses it, instead of asking again and again", async () => {
    const m = machine(),
      n = seen.length;
    await m.run("join.sh", ["reachable"]);
    refusal = { status: 401, text: "This sign-in is not valid here. Sign in again." };
    try {
      const r = await m.hook("wake");
      expect([r.code, r.out, r.err]).toEqual([0, "", ""]);
      expect(since(n, "/hook/inbox")).toHaveLength(1);
    } finally {
      refusal = null;
    }
  });

  it(
    "keeps a task it claimed, every so often, until the hub says the task is no longer its own",
    async () => {
      const m = machine(),
        n = seen.length;
      await m.run("join.sh", ["reachable"]);
      // What Claude Code gives a hook after the claim tool: what was asked, and the hub's answer as the tool gave it.
      const claimed = JSON.stringify({
        session_id: "abcd1234-ef",
        tool_name: "mcp__plugin_hypha_hypha__claim",
        tool_input: { agent: "lead-app", task_id: "T-7" },
        tool_response: [
          {
            type: "text",
            text: JSON.stringify({ ok: true, epoch: 3, expires: 1, resume: false, task: { id: "T-7" } }),
          },
        ],
      });
      renewals = 2;
      const r = await m.hook("keep", { stdin: claimed, env: { HYPHA_KEEP_S: "1" } });
      expect([r.code, r.out, r.err]).toEqual([0, "", ""]);
      const sent = since(n, "/hook/renew");
      expect(sent).toHaveLength(3); // two kept, the third refused, and no more
      expect(sent[0]).toMatchObject({ auth: `Bearer ${TOKEN}`, form: { agent: "lead-app", task: "T-7", epoch: "3" } });
      // Words in the task that look like the lease's number do not change it: the number is read from its own field.
      const ask = 'Why did epoch: 99 and "epoch": 98 fail? \\"epoch\\": 97';
      const tricky = JSON.stringify({
        session_id: "abcd1234-ef",
        tool_input: { agent: "lead-app", task_id: "T-9" },
        tool_response: [
          {
            type: "text",
            text: JSON.stringify({ ok: true, epoch: 4, expires: 1, resume: false, task: { id: "T-9", ask } }),
          },
        ],
      });
      renewals = 0;
      await m.hook("keep", { stdin: tricky, env: { HYPHA_KEEP_S: "1" } });
      expect(since(n, "/hook/renew")[3]!.form).toMatchObject({ task: "T-9", epoch: "4" });
      // A claim the hub refused has nothing to keep.
      const refused = JSON.stringify({
        session_id: "abcd1234-ef",
        tool_input: { agent: "lead-app", task_id: "T-8" },
        tool_response: [
          { type: "text", text: JSON.stringify({ ok: false, error: "wrong_state", message: "T-8 is taken." }) },
        ],
      });
      await m.hook("keep", { stdin: refused, env: { HYPHA_KEEP_S: "1" } });
      expect(since(n, "/hook/renew")).toHaveLength(4); // none more
    },
    SLOW,
  );

  it("stays silent inside a task a host is running, and for a helper inside a session", async () => {
    const m = machine(),
      n = seen.length;
    await m.run("join.sh", ["reachable"]);
    expect((await m.hook("declare", { env: { HYPHA_TASK_ID: "T-1" } })).out).toBe("");
    expect((await m.hook("declare", { stdin: '{"session_id":"abcd1234","agent_id":"helper-1"}' })).out).toBe("");
    expect(seen.length).toBe(n);
  });

  it("is a worker of the session that launched it, listed whatever the project chose", async () => {
    const m = machine(),
      n = seen.length;
    const r = await m.hook("declare", {
      stdin: '{"session_id":"wxyz9876"}',
      env: { BAGGAGE: "hypha.agent=app-pat,hypha.sid=abcd" },
    });
    expect(r.out).toContain('listed in Hypha as agent "app-pat-w-wxyz"');
    expect(since(n, "/hook/declare")[0]!.form).toMatchObject({
      agent: "app-pat-w-wxyz",
      kind: "worker",
      lead: "app-pat",
      available: "0",
    });
  });

  it("says what to do when the machine is not signed in, or the name is someone else's", async () => {
    const out = machine(false);
    await out.run("join.sh", ["reachable"]);
    expect((await out.hook("declare")).out).toContain("/hypha:link");
    const m = machine();
    await m.run("join.sh", ["reachable"]);
    declareStatus = 403;
    expect((await m.hook("declare")).out).toContain("HYPHA_AGENT");
    declareStatus = 200;
  });

  it(
    "says which protocol it speaks and what it is on every call, the sign-in's included",
    async () => {
      const m = machine(false),
        n = seen.length;
      polls = 0;
      await m.run("link.sh", [`http://127.0.0.1:${hub.port}`]);
      await m.run("join.sh", ["reachable"]);
      await m.hook("declare");
      waiting = { ids: "5", text: "You are offered T-2.\n> Say hello" };
      await m.hook("context");
      const claimed = JSON.stringify({
        session_id: "abcd1234-ef",
        tool_input: { agent: "app-pat", task_id: "T-2" },
        tool_response: [{ type: "text", text: JSON.stringify({ ok: true, epoch: 1 }) }],
      });
      renewals = 0;
      await m.hook("keep", { stdin: claimed, env: { HYPHA_KEEP_S: "1" } });
      const calls = seen.slice(n);
      expect([...new Set(calls.map((c) => c.path))].sort()).toEqual(
        ["/hook/ack", "/hook/declare", "/hook/inbox", "/hook/renew", "/link/poll", "/link/start"].sort(),
      );
      for (const c of calls)
        expect([c.path, ...c.said]).toEqual([
          c.path,
          String(PROTOCOL_VERSION),
          `hypha-plugin-claude/${manifest.version}`,
        ]);
    },
    SLOW,
  );

  it("passes on what the hub said when it refuses, whatever the refusal, and says nothing when it cannot be reached", async () => {
    const m = machine();
    await m.run("join.sh", ["reachable"]);
    const update =
      "This hub speaks protocol 2; the caller speaks 1. Update it. Run `claude plugin marketplace update hypha`, then `claude plugin update hypha@hypha`, and start a new session.";
    try {
      refusal = { status: 426, text: update };
      const listed = (await m.hook("declare")).out;
      expect(listed).toContain("Hypha would not list this session");
      expect(listed).toContain(update);
      const shown = (await m.hook("context")).out;
      expect(shown).toContain("Hypha is not giving this session what arrives for it");
      expect(shown).toContain(update);
      // Words on two lines are passed on as one, so the line that says whose they are stays with them.
      refusal = { status: 400, text: "An agent's name is 2 to 40 lower-case letters.\nChoose another." };
      expect((await m.hook("declare")).out).toBe(
        "Hypha would not list this session. Tell the person what it said: An agent's name is 2 to 40 lower-case letters. Choose another.",
      );
      refusal = { status: 401, text: "This sign-in is not valid here. Sign in again." };
      expect((await m.hook("context")).out).toContain("/hypha:link");
      refusal = { status: 503, text: "<html>upstream error</html>" };
      expect([(await m.hook("declare")).out, (await m.hook("context")).out]).toEqual(["", ""]);
    } finally {
      refusal = null;
    }
  });

  it(
    "signs the machine in by a code, keeping the sign-in where only its owner can read it and never showing it",
    async () => {
      const m = machine(false);
      polls = 0; // the first poll finds it not yet approved; the next finds it approved
      const r = await m.run("link.sh", [`http://127.0.0.1:${hub.port}/`]);
      expect(r.out.split("\n")[0]).toBe("/hypha-test link ABCD-EFGH");
      expect(r.out).toContain("Signed in.");
      expect(r.out + r.err).not.toContain("hyp_");
      expect(readFileSync(join(m.home, "token"), "utf8").trim()).toBe(TOKEN);
      // Windows keeps who may read a file in its own lists, which the home folder's already close to others.
      if (process.platform !== "win32") expect(statSync(join(m.home, "token")).mode & 0o777).toBe(0o600);
      expect(readFileSync(join(m.home, "url"), "utf8").trim()).toBe(`http://127.0.0.1:${hub.port}`);
      expect(existsSync(join(m.home, "projects"))).toBe(false);
    },
    SLOW,
  );

  it("does not replace a sign-in for another hub unless told to", async () => {
    const m = machine();
    writeFileSync(join(m.home, "url"), "https://other.example.test\n");
    const r = await m.run("link.sh", [`http://127.0.0.1:${hub.port}`]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("signed in to https://other.example.test");
    expect(readFileSync(join(m.home, "url"), "utf8").trim()).toBe("https://other.example.test");
  });
});
