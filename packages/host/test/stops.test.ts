// A host that is killed. Whatever a host does with a task it does in steps: something is written here, or the hub
// is told. Here the host is killed after each of them in turn, started again, and must end the task as if nothing
// had happened: nothing anyone said is lost, nothing is stuck, and nothing stays behind.
//
// The hub is the real one's own code (packages/hub/src) on a database in memory with a clock the test moves. The
// host is the real one in a process of its own (stops/machine.ts), and the kill is a real one. The same is done with
// each reply of the hub, which gets lost on its way instead. That is some hundreds of tasks, so it runs when it is
// asked for (`bun run test:stops`) and in CI. For looking into one: STOPS_STORY names a story, STOPS_STEP is a pattern
// for its steps, STOPS_AT_ONCE says how many run side by side, STOPS_SHOW prints the steps and the log of the one with
// no stop, and STOPS_LOGS is a folder for the logs of those that went wrong.
import { Database } from "bun:sqlite";
import { describe, expect, it } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LEASE_MS, STOP_GRACE_MS, isTerminal, type Task } from "@hypha/protocol";
import { sh } from "./lead";
import { windows } from "./shell";

// Named so that this package's type check does not read the hub's source, which is written for another runtime.
const from = (name: string): Promise<any> => import(`../../hub/src/${name}`);
const { migrate, rows } = await from("db"),
  api = await from("api"),
  tasks = await from("tasks"),
  routing = await from("routing"),
  people = await from("people"),
  handoffs = await from("handoffs");

/** A hub: the real one's rules, and the people and the other machine of the story. */
async function hub({ ask, person, checkpoint }: Story) {
  const db = new Database(":memory:"),
    sql = {
      exec(q: string, ...args: any[]) {
        let all: any[] = [],
          rowsWritten = 0;
        if (!args.length && /;\s*\S/.test(q.trim())) db.exec(q);
        else if (/^\s*(?:SELECT|WITH)|RETURNING/i.test(q)) all = db.query(q).all(...args);
        // What the hub goes by to know that it was the one who ended a task.
        else rowsWritten = db.query(q).run(...args).changes;
        return { rowsWritten, toArray: () => all, one: () => all[0], [Symbol.iterator]: () => all[Symbol.iterator]() };
      },
    };
  migrate({ sql, transactionSync: (f: () => void) => f() });
  let ahead = 0;
  const c = { sql, now: () => Date.now() + ahead },
    seen = new Set<string>();
  people.sawPerson(c, "U1", "Ann");
  people.declare(c, "U1", { name: "other", kind: "host", available: true, card: { projects: ["acme/app"] } });
  people.declare(c, "U1", {
    name: "bench",
    kind: "host",
    available: true,
    card: { projects: ["acme/app"], startsFrom: true, checkpoint: true },
  });
  if (checkpoint) {
    const who = { person: "U1", taskId: null, label: "bench" };
    const card = { project: "acme/app" };
    const said = [
      api.enter(
        c,
        { ...who, ...(await people.whoIs(c, await people.issue(c, "U1", "owner"))) },
        {
          session: "alpha-session",
          wish: "alpha",
          kind: "session",
          available: true,
          card,
        },
      ),
      handoffs.ask(c, "U1", "acme/app"),
      await api.call(c, who, "handoff", {
        agent: "alpha",
        can_go: true,
        next: ask,
        brief: "All of it.",
        branch: "save/it",
        commit: checkpoint,
        stays: "Nothing.",
      }),
    ];
    const version = `H-1.${rows(c, "SELECT revision FROM handoffs")[0].revision}`;
    handoffs.press(c, "U1", "move", version, {
      values: { block: { [`host-${version}`]: { selected_option: { value: "bench" } } } },
    });
    if (!tasks.get(c, "T-1"))
      throw new Error(`the work was not moved: ${JSON.stringify([said, rows(c, "SELECT notice FROM handoffs")])}`);
  } else {
    const made = tasks.create(c, { ask, createdBy: "person:U1", assignee: "bench", project: "acme/app" });
    if (!made.ok) throw new Error(made.message);
  }
  const refused: string[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const { tool, args } = (await req.json()) as { tool: string; args: any },
        token = req.headers.get("token"),
        who = token ? await people.whoIs(c, token) : { person: "U1", taskId: null, label: "bench" };
      if (!who) return Response.json({ ok: false, error: "signed_out", message: "no" });
      let r: any;
      for (let n = 0; n < 6; n++) {
        r = await api.call(c, who, tool, args);
        if (tool !== "inbox" || !r.ok || r.items.length || args.ack?.length) break;
        await Bun.sleep(20);
      }
      if (!r.ok) refused.push(`${tool}: ${r.message}`);
      return Response.json(r);
    },
  });
  const time = setInterval(() => {
    tasks.tick(c, routing.reoffer);
    person(c, tasks.get(c, "T-1"), seen);
  }, 20);
  return {
    c,
    url: `http://127.0.0.1:${server.port}`,
    refused,
    task: () => tasks.get(c, "T-1") as Task,
    asked: () => tasks.events(c, "T-1").filter((e: any) => e.type === "asked").length as number,
    /** What its runs used, but for the one named. */
    read: (but = -1) =>
      (rows(c, "SELECT SUM(input) AS n FROM usage_runs WHERE task_id = 'T-1' AND run != ?", but)[0].n ?? 0) as number,
    unread: () => rows(c, "SELECT * FROM inbox WHERE acked = 0 AND agent LIKE 'bench%'") as any[],
    later(ms: number) {
      ahead += ms;
    },
    close() {
      clearInterval(time);
      void server.stop(true);
    },
  };
}

const once = (seen: Set<string>, what: string, when: boolean, then: () => void) => {
  if (!when || seen.has(what)) return;
  seen.add(what);
  then();
};
const say = (c: any, text: string) => {
  const t = tasks.get(c, "T-1");
  tasks.deliver(c, t.lease?.holder ?? t.assignee, "message", "T-1", { from: "person:U1", text });
};

interface Story {
  ask: string;
  /** The commit it goes on from, when it is work a session handed over. */
  checkpoint?: string;
  person(c: any, t: Task, seen: Set<string>): void;
  ends: Task["state"];
  /** The words its result has to hold. */
  knows: string[];
  /** Turns of the lead when nothing goes wrong. */
  turns: number;
  /** How the task stood when a host of 0.20.1 was stopped: the one that is killed here begins with what that left. */
  left?: "work" | "wait";
}
const STORIES: Record<string, Story> = {
  "a task that asks a person": {
    ask: "Ask a person which one.",
    person(c, t, seen) {
      once(seen, "told 1", t.state === "working", () => say(c, "TOLD-1"));
      once(seen, "told 2", t.state === "input-required", () => say(c, "TOLD-2"));
      if (t.state === "input-required" && t.question) {
        // A person takes a moment, so the wait is under way.
        const key = `answer to ${rows(c, "SELECT MAX(id) AS n FROM events")[0].n}`;
        if (seen.has(key)) return;
        seen.add(key);
        setTimeout(() => tasks.answer(c, "T-1", "person:U1", "ANSWER-1"), 200);
      }
    },
    ends: "completed",
    knows: ["ANSWER-1", "TOLD-1", "TOLD-2"],
    turns: 4,
  },
  "a task that waits for tasks it opened": {
    ask: "Open two tasks.",
    person(c, t, seen) {
      for (const n of [1, 2]) {
        const part = tasks.get(c, `T-${n + 1}`);
        once(seen, `part ${n}`, !!part, () =>
          setTimeout(() => {
            const { epoch } = tasks.claim(c, part.id, "other");
            tasks.complete(c, part.id, "other", epoch, "completed", `RESULT-${n}`);
          }, 250 * n),
        );
      }
      once(seen, "told 1", seen.has("part 1") && !!t.lease, () => say(c, "TOLD-1"));
    },
    ends: "completed",
    knows: ["RESULT-1", "RESULT-2", "TOLD-1"],
    turns: 4,
  },
  "a task that is stopped while it waits": {
    ask: "Ask a person which one.",
    person(c, t, seen) {
      once(seen, "stop", t.state === "input-required", () =>
        setTimeout(() => tasks.stop(c, "T-1", "person:U1", "not needed"), 150),
      );
    },
    ends: "canceled",
    knows: [],
    turns: 1,
  },
};

const template = realpathSync(mkdtempSync(join(tmpdir(), "hypha-stops-")));
sh(template, "init", "-q", "--bare", "-b", "main", join(template, "acme", "app.git"));
sh(template, "clone", "-q", join(template, "acme", "app.git"), join(template, "code"));
for (const [k, v] of [
  ["user.name", "Pat Example"],
  ["user.email", "pat@example.test"],
])
  sh(join(template, "code"), "config", k!, v!);
writeFileSync(join(template, "code", "README.md"), "hello\n");
sh(join(template, "code"), "add", "-A");
sh(join(template, "code"), "commit", "-q", "-m", "start");
sh(join(template, "code"), "push", "-q", "origin", "main");
writeFileSync(join(template, "code", "saved.txt"), "saved\n");
sh(join(template, "code"), "add", "-A");
sh(join(template, "code"), "commit", "-q", "-m", "add saved.txt");
sh(join(template, "code"), "push", "-q", "origin", "HEAD:save/it");
STORIES["work that was handed over"] = {
  ...STORIES["a task that asks a person"]!,
  checkpoint: sh(join(template, "code"), "rev-parse", "HEAD").trim(),
};

STORIES["what 0.20.1 left of a task that waited"] = { ...STORIES["a task that asks a person"]!, left: "wait" };
STORIES["what 0.20.1 left of a task at work"] = { ...STORIES["a task that asks a person"]!, left: "work" };

/**
 * What befalls the host: it is killed and started again at once, or once its lease has run out; a reply is lost; the
 * disk is full until it is started again; or one change fails and the host goes on.
 */
type How = "back soon" | "back late" | "no reply" | "disk full" | "fails once";
const kills = (how?: How) => how !== "no reply" && how !== "fails once";

/**
 * The remote's side of a push, which is a step too: the host is killed as the push reaches the remote. What was sent is
 * on its way all the same, and arrives as the next push does, after that one's look at the remote. With "no reply" the
 * push arrives and the line breaks before the host hears so.
 */
const hooks = (top: string) => ({
  "pre-receive": `#!/bin/sh
cd '${top}' || exit 1
n=$(($(cat pushes 2>/dev/null || echo 0) + 1)); echo $n > pushes; echo "push #$n" >> steps
i=0
if [ "$(cat stop-at)" = "push #$n" ] && [ ! -e drop ]; then
  : > late; kill -9 "$(cat pid)"
  while [ ! -e second ] && [ $i -lt 40 ]; do sleep 0.05; i=$((i + 1)); done
elif [ -e late ] && [ ! -e landed ]; then
  : > second
  while [ ! -e landed ] && [ $i -lt 60 ]; do sleep 0.05; i=$((i + 1)); done
fi
exit 0
`,
  "post-receive": `#!/bin/sh
cd '${top}' || exit 1
[ -e late ] && : > landed
if [ -e drop ] && [ "$(cat stop-at)" = "push #$(cat pushes)" ]; then
  p=$PPID
  while [ "$p" -gt 1 ]; do
    case "$(ps -o command= -p "$p")" in *" push "*) kill -9 "$p"; break;; esac
    p=$(ps -o ppid= -p "$p" | tr -d ' ')
  done
fi
exit 0
`,
});

/** Write what the record says as 0.20.1 kept it, in its four files. */
function asBefore(tasksDir: string) {
  const f = join(tasksDir, "T-1.json"),
    { stands, epoch, harness, session, account, work, counted, wait, usage, unsaid, mail } = JSON.parse(
      readFileSync(f, "utf8"),
    ),
    put = (name: string, x: object) => writeFileSync(join(tasksDir, name), JSON.stringify({ v: 1, ...x })),
    both = { epoch, harness, session, account, work };
  put("T-1/going.json", { task: "T-1", ...both, counted });
  if (stands === "wait") put("T-1/waiting.json", { ...both, ...wait, usage: usage ?? null, arrived: [] });
  if (mail.length) put("T-1.mail.json", { items: mail });
  if (unsaid) writeFileSync(join(tasksDir, "T-1", "usage.json"), JSON.stringify(usage));
  rmSync(f);
}

/** Play one story, with that befalling it after the step `at`. What was wrong at its end, and the steps taken. */
async function play(story: Story, at?: string, how?: How) {
  const top = realpathSync(mkdtempSync(join(tmpdir(), "hypha-stop-"))),
    tasksDir = join(top, "tasks"),
    stepsFile = join(top, "steps"),
    h = await hub(story);
  sh(top, "clone", "-q", "--bare", join(template, "acme", "app.git"), join(top, "acme", "app.git"));
  sh(top, "clone", "-q", join(top, "acme", "app.git"), join(top, "code"));
  for (const [k, v] of [
    ["user.name", "Pat Example"],
    ["user.email", "pat@example.test"],
  ])
    sh(join(top, "code"), "config", k!, v!);
  mkdirSync(tasksDir);
  writeFileSync(stepsFile, "");
  for (const [name, text] of Object.entries(hooks(top)))
    writeFileSync(join(top, "acme", "app.git", "hooks", name), text, { mode: 0o755 });
  if (how === "no reply") writeFileSync(join(top, "drop"), "");
  let log = "";
  const begin = (stopAt = "", steps = stepsFile) => {
    writeFileSync(join(top, "stop-at"), stopAt);
    const p = Bun.spawn([process.execPath, join(import.meta.dir, "stops", "machine.ts")], {
      env: {
        ...process.env,
        STOP_HUB: h.url,
        STOP_TOP: top,
        STOP_TASKS: tasksDir,
        STOP_STEPS: steps,
        STOP_AT: stopAt,
        STOP_DROP: how === "no reply" ? "1" : "",
        STOP_FULL: how === "disk full" && stopAt ? "1" : "",
        STOP_ONCE: how === "fails once" ? "1" : "",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    writeFileSync(join(top, "pid"), String(p.pid));
    for (const s of [p.stdout, p.stderr])
      void (async () => {
        for await (const b of s) log += new TextDecoder().decode(b);
      })();
    return p;
  };
  const wrong: string[] = [];
  const turns = () =>
    existsSync(join(top, "turns")) ? readFileSync(join(top, "turns"), "utf8").split("\n").length - 1 : 0;
  // A turn whose end the host did not live to write down is not counted, and every other one is.
  let uncounted = 0;
  const cutOff = async () => {
    await Bun.sleep(150); // Its lead goes with it, a moment later.
    const read = (name: string) => {
      const f = join(tasksDir, name);
      return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : undefined;
    };
    const kept = read("T-1.json")?.usage ?? read("T-1/usage.json") ?? read("T-1/waiting.json")?.usage,
      counted = kept ? Math.max(h.read(), h.read(kept.run) + (kept.reported?.input ?? 0)) : h.read();
    uncounted = turns() - counted / 10;
    if (uncounted < 0) wrong.push(`${counted / 10} turns were counted when ${turns()} had ended`);
  };
  if (story.left) {
    const first = begin("", join(top, "steps-before")),
      stands = () => {
        try {
          return JSON.parse(readFileSync(join(tasksDir, "T-1.json"), "utf8"));
        } catch {
          return {};
        }
      };
    for (const end = Date.now() + 20_000; Date.now() < end; await Bun.sleep(5)) {
      const now = stands();
      if (now.stands === story.left && now.session) break;
    }
    first.kill("SIGKILL");
    await first.exited;
    await cutOff();
    if (stands().stands !== story.left) throw new Error(`it never came to ${story.left}: ${log}`);
    if (process.env.STOPS_SHOW) log += `---- left: ${readFileSync(join(tasksDir, "T-1.json"), "utf8")}\n`;
    asBefore(tasksDir);
    // The steps that count are those of the host that follows.
    rmSync(join(top, "pushes"), { force: true });
    writeFileSync(stepsFile, "");
  }
  let p = begin(at),
    killed = false;
  // What could not be sent is said to be on that host only, and its folder is kept.
  let stays = false;
  const left = () =>
    readdirSync(tasksDir, { recursive: false })
      .map(String)
      .filter((n) => !(stays && n === "T-1"))
      .filter((n) => !/\.lead\.jsonl$|^shared$|^hub\.json$/.test(n));
  const until = async (test: () => boolean, ms: number) => {
    for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(20)) {
      if (test()) return true;
      if (p.exitCode === null && p.signalCode === null) continue;
      if (killed || !at) {
        wrong.push(`the host ended by itself (${p.exitCode ?? p.signalCode})`);
        return false;
      }
      killed = true;
      await cutOff();
      log += `---- killed after ${at}\n`;
      if (how === "back late") h.later(LEASE_MS + 5_000);
      p = begin();
    }
    return false;
  };
  try {
    // A stop that no run is left to hear is the hub's to carry out, once the time to hear it has passed.
    let passed = false;
    const ended = () => {
      const t = h.task();
      if (killed && !passed && t.stopBy !== null && t.stopBy - STOP_GRACE_MS + 2_000 < h.c.now()) {
        passed = true;
        h.later(STOP_GRACE_MS);
      }
      return isTerminal(t.state);
    };
    if (!(await until(ended, 20_000)))
      wrong.push(`stuck: the task is ${h.task().state}, unread: ${JSON.stringify(h.unread().map((x) => x.kind))}`);
    else {
      const t = h.task();
      if (t.state !== story.ends) wrong.push(`ended ${t.state}: ${t.result}`);
      const lost = story.knows.filter((w) => !t.result?.includes(w));
      if (lost.length) wrong.push(`lost ${lost.join(", ")}: ${t.result?.split("\n")[0]}`);
      if (story.ends === "completed") {
        stays = !kills(how) && !!t.result?.includes("on this host only");
        const [repo, branch] = stays
          ? [join(tasksDir, "T-1", "work"), "HEAD"]
          : [join(top, "acme", "app.git"), "hypha/t-1"];
        const files = sh(repo, "ls-tree", "--name-only", branch).split("\n");
        for (const f of ["made.txt", ...(story.checkpoint ? ["saved.txt"] : [])])
          if (!files.includes(f)) wrong.push(`its branch has no ${f}`);
        const notes = files.includes("notes.txt") ? sh(repo, "show", `${branch}:notes.txt`).trim().split("\n") : [];
        if (notes.at(-1) !== readFileSync(join(top, "last"), "utf8"))
          wrong.push("its branch has not the last turn's work");
      }
      // Killed at the very end: that it was is seen a moment later, and then it is started once more.
      const met = () => !!at && kills(how) && readFileSync(stepsFile, "utf8").split("\n").includes(at);
      if (!(await until(() => !left().length && killed === met(), 6_000)))
        wrong.push(`left behind: ${left().join(", ")}`);
    }
    const n = turns(),
      counted = h.read() / 10;
    if (n > story.turns + 2) wrong.push(`${n} turns where ${story.turns} do`);
    if (counted !== n - uncounted) wrong.push(`${counted} of ${n} turns counted, and ${uncounted} could not be`);
    if (h.asked() > (at ? 2 : 1)) wrong.push(`asked ${h.asked()} times`);
    return { wrong, killed, steps: readFileSync(stepsFile, "utf8").trim().split("\n"), log, refused: h.refused };
  } finally {
    p.kill("SIGKILL");
    await p.exited;
    h.close();
    rmSync(top, { recursive: true, force: true, maxRetries: 5 });
  }
}

const only = process.env.STOPS_STORY;
describe.skipIf(windows || !process.env.STOPS)("a host that is killed", () => {
  for (const [name, story] of Object.entries(STORIES)) {
    if (only && !name.includes(only)) continue;
    it(`${name}: goes on after a stop at each step`, async () => {
      const whole = await play(story);
      if (process.env.STOPS_SHOW) console.log(whole.steps.join("\n"), "\n", whole.log);
      expect(whole.wrong).toEqual([]);
      // A task is renewed every so often however long it takes: twice is enough of that.
      // What comes after a takeover is as in the other stories.
      const taken = story.left ? whole.steps.findIndex((x) => /^hub (?:claim|renew)/.test(x)) + 1 : undefined;
      const steps = [...new Set(whole.steps.slice(0, taken))]
          .filter((x) => !/renew #(?:[3-9]|\d\d)/.test(x))
          .filter((x) => new RegExp(process.env.STOPS_STEP ?? "").test(x)),
        cases = steps.flatMap((at) =>
          (["back soon", "back late", "no reply", "disk full", "fails once"] as How[])
            .filter((how) => how !== "no reply" || /^(?:hub|push) /.test(at))
            .filter((how) => how !== "fails once" || /^write |^rename to .*old/.test(at))
            // A file is written beside the one it replaces: once that is there, a kill is as one before it, but for
            // what is left over. A disk is full at the writing.
            .filter((how) =>
              /full|once/.test(how)
                ? how === "fails once" || at.startsWith("write")
                : !/^write .*tmp #(?:[3-9]|\d\d)/.test(at),
            )
            .map((how) => ({ at, how })),
        ),
        bad: string[] = [],
        missed: string[] = [];
      const wanted = cases.length;
      let hit = 0;
      await Promise.all(
        Array.from({ length: Number(process.env.STOPS_AT_ONCE ?? 6) }, async () => {
          for (let x; (x = cases.shift());) {
            let r = await play(story, x.at, x.how);
            // Not every run comes by every step (a renewal more, an inbox read in two parts): tried again then.
            const met = () => r.steps.includes(x.at) && (!kills(x.how) || r.killed);
            for (let n = 0; n < 3 && !met() && !r.wrong.length; n++) r = await play(story, x.at, x.how);
            if (met()) hit++;
            else missed.push(`${x.how}: ${x.at}`);
            for (const w of r.wrong) bad.push(`${x.how}: ${x.at}: ${w}`);
            if (r.wrong.length && process.env.STOPS_LOGS)
              writeFileSync(join(process.env.STOPS_LOGS, `${x.at}-${x.how}`.replace(/\W+/g, "_")), r.log);
          }
        }),
      );
      console.log(`${name}: ${hit} of ${wanted} stops${missed.length ? `, not met: ${missed.sort().join("; ")}` : ""}`);
      expect(bad.sort()).toEqual([]);
      expect(missed.length).toBeLessThanOrEqual(wanted / 6);
    }, 600_000);
  }
});
