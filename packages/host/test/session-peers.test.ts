// The hub's recorded replies, delivered through the lines the two harnesses run.
import { afterEach, beforeEach, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { machine, SHELLS } from "./standin";
import claude from "../../plugin/hooks/hooks.json";
import codex from "../../codex/hooks/hooks.json";

const session = "0a1b2c3d-1111-2222-3333-444455556666";
const sh = SHELLS[0]!;
let m: ReturnType<typeof machine>;
const declare = claude.hooks.SessionStart[0]!.hooks[0]!.command;
const prompt = claude.hooks.UserPromptSubmit[0]!.hooks[0]!.command;
const first = codex.hooks.SessionStart[0]!.hooks[0]!.command;
const submit = codex.hooks.UserPromptSubmit[0]!.hooks[0]!.command;
const requests = () => m.hub.calls.filter((c) => c.route === "peers").map((c) => c.fields);
beforeEach(() => {
  m = machine(session);
  m.hub.later = true;
  m.hub.given = ["signed in", "peers at the start", "nothing waiting", "peers unchanged"];
});
afterEach(async () => {
  await m.gone();
  expect(m.hub.unrecorded).toEqual([]);
});

it("gives the name before all the news, then just changes with the message in one Codex object", async () => {
  const start = await m.run(sh, first);
  expect(start.out).toMatch(/as agent "app-ann"[\s\S]+working_on[\s\S]+Other leads: none/);
  expect(start.out).toContain("conversation");
  expect((await m.run(sh, submit)).out).toBe("");
  // The program is updated under the open session, and asks something else of sessions than it did.
  const file = join(
    m.top,
    "state",
    "sessions",
    readdirSync(join(m.top, "state", "sessions")).find((f) => f.endsWith(".json"))!,
  );
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), ways: "older" }));
  expect((await m.run(sh, submit)).out).toContain("call_person");
  expect((await m.run(sh, submit)).out).toBe("");
  m.hub.given = ["a conversation waiting", "an offer waiting", "a lead came"];
  // Neither read can depend on the other having finished.
  let inbox = false,
    peers = false;
  m.hub.on.inbox = async () => {
    inbox = true;
    await m.until(() => peers, 500);
  };
  m.hub.on.peers = async () => {
    peers = true;
    await m.until(() => inbox, 500);
  };
  const { out } = await m.run(sh, submit);
  const words = JSON.parse(out).hookSpecificOutput.additionalContext;
  expect(words).toContain("> Shall we compare notes?");
  expect(words).toContain("Joined: app-ann-2");
  expect(m.hub.routes().at(-1)).toBe("ack");
  m.hub.given = ["nothing waiting", "a lead ended"];
  const ended = (await m.run(sh, submit)).out;
  expect(ended).toContain("Ended: app-ann-2");
  expect(ended).not.toContain("approve nothing");
  expect(requests().map((r) => r.seen)).toEqual([undefined, "1", "1", "1", "1", "2"]);
});

it("asks an older hub only once and still delivers its offers", async () => {
  m.hub.later = false;
  expect((await m.run(sh, declare)).out).not.toContain("working_on");
  expect((await m.run(sh, prompt)).out).toBe("");
  m.hub.given = ["an offer waiting"];
  expect((await m.run(sh, prompt)).out).toContain("Is the build green?");
  expect(m.hub.missing).toEqual(["peers"]);
});

it.skipIf(process.platform === "win32")(
  "steers a running Codex turn to news of another lead, and gives it once",
  async () => {
    const temp = realpathSync(mkdtempSync("/tmp/hypha-news-"));
    const dir = join(temp, "app-server-control");
    mkdirSync(dir);
    const env = { CODEX_HOME: temp };
    const actions: string[] = [];
    let notification = "";
    const server = Bun.serve({
      unix: join(dir, "app-server-control.sock"),
      fetch(req, s) {
        s.upgrade(req);
      },
      websocket: {
        message(ws, raw) {
          const { method, id, params } = JSON.parse(String(raw));
          if (!id) return;
          const answer = (result: unknown) => ws.send(JSON.stringify({ id, result }));
          if (method === "initialize") answer({});
          else if (method === "thread/read" || method === "thread/resume") {
            answer({ thread: { id: session, cwd: m.app, status: { type: "active" } } });
          } else if (method === "thread/turns/list") {
            answer({ data: [{ id: "original", status: "inProgress" }] });
          } else {
            actions.push(method);
            notification = params.input[0].text;
            answer({ turnId: params.expectedTurnId });
          }
        },
      },
    });
    try {
      await m.run(sh, first, {}, env);
      await m.run(sh, submit, { turn_id: "original" }, env);
      m.hub.given = ["a session listed", "nothing waiting", "work in a turn"];
      await m.until(() => actions.length > 0, 7000);
      expect(actions).toEqual(["turn/steer"]);
      expect(notification).not.toContain("Fixing the build");
      m.hub.given = ["a session listed", "work in a turn", "a conversation waiting", "an offer waiting"];
      const result = await m.run(sh, submit, { turn_id: "original", prompt: notification }, env);
      const text = JSON.parse(result.out).hookSpecificOutput.additionalContext;
      expect(text).toContain("> Fixing the build");
      expect(text).toContain("> Shall we compare notes?");
      m.hub.given = ["a session listed", "nothing waiting"];
      expect((await m.run(sh, submit, { turn_id: "original", prompt: notification }, env)).out).toBe("");
    } finally {
      await m.run(sh, codex.hooks.SessionEnd[0]!.hooks[0]!.command, {}, env);
      server.stop(true);
      rmSync(temp, { recursive: true, force: true });
    }
  },
  15000,
);
