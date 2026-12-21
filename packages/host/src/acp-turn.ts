// One turn of a lead that speaks the Agent Client Protocol. Not a command for a person: a turn's command for
// such a harness is this (drivers/acp.ts), so the host starts it as it starts any harness, tethered or not.
//
// It starts the agent, speaks protocol version 1 to it through the protocol's own client library, opens a
// session or takes one up again, hands it Hypha's tools, sends one prompt, and prints what happened as lines
// of JSON for the driver: the session, each message, each tool, what it was asked and answered, and how the
// turn ended. It ends when the turn does, and the agent and all it started end with it. Asked to stop
// (interrupted), it tells the agent to cancel the turn, which leaves the session whole to go on in.
//
// Nothing here knows one agent from another: what differs is the agent's row.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { client, methods, ndJsonStream, RequestError } from "@agentclientprotocol/sdk";
import { AGENTS, type Agent, type Conf, type Seen } from "./drivers/acp";
import { descendants, program } from "./tree";
import { VERSION } from "./version";

const windows = process.platform === "win32";

/** End a process and what it started: an agent's helpers do not all end when the agent is killed. */
function endAll(pid: number): void {
  if (windows) {
    Bun.spawnSync(["taskkill", "/PID", String(pid), "/T", "/F"], { stdout: "ignore", stderr: "ignore" });
    return;
  }
  for (const p of [pid, ...descendants(pid)])
    try {
      process.kill(p, "SIGKILL");
    } catch {
      // Already gone.
    }
}

const within = <T>(p: Promise<T>, ms: number, what: string): Promise<T> =>
  new Promise((done, fail) => {
    const t = setTimeout(() => fail(new Error(`${what} was not answered in ${Math.round(ms / 1000)} seconds`)), ms);
    p.then(
      (v) => (clearTimeout(t), done(v)),
      (e) => (clearTimeout(t), fail(e)),
    );
  });

/** Why a request failed, in a line. */
const why = (e: unknown): string => {
  const data = (e as any)?.data;
  return `${String((e as any)?.message ?? e)}${data ? ` ${JSON.stringify(data)}` : ""}`
    .replace(/\s+/g, " ")
    .slice(0, 400);
};

/** A turn that ended for another reason than being done, as a person reads it. */
const STOPPED: Record<string, string> = {
  max_tokens: "it reached the most tokens its model gives in a turn",
  max_turn_requests: "it reached the most requests to its model it makes in a turn",
  refusal: "its model refused to go on",
};

/** `agents`: the rows it knows. The tests give it a stand-in's as well. */
export async function acpTurn(argv: string[], agents: Agent[] = AGENTS): Promise<number> {
  const [confPath, prompt, session] = argv;
  const say = (line: Record<string, unknown>) => void process.stdout.write(JSON.stringify(line) + "\n");
  if (!confPath || prompt === undefined) {
    say({ t: "error", message: "usage: acp-turn <settings file> <prompt> [session]" });
    return 2;
  }
  let conf: Conf;
  try {
    conf = JSON.parse(readFileSync(confPath, "utf8"));
  } catch (e) {
    say({ t: "error", message: `the turn's settings could not be read: ${why(e)}` });
    return 2;
  }
  const agent = [...AGENTS, ...agents].find((a) => a.name === conf.agent);
  const first = agent && program(agent.bin);
  if (!agent || !first) {
    say({ t: "error", message: `${conf.agent} is not a program this host can start.` });
    return 127;
  }
  const instructions = readFileSync(conf.instructions, "utf8");
  const child = Bun.spawn(
    [...first, ...agent.speak, ...(conf.effort && agent.effortArgs ? agent.effortArgs(conf.effort) : [])],
    {
      cwd: conf.cwd,
      env: { ...process.env, ...agent.env?.(conf, process.env) },
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  let errors = "",
    gone = false;
  const drained = (async () => {
    const dec = new TextDecoder();
    for await (const chunk of child.stderr) errors = (errors + dec.decode(chunk)).slice(-2000);
  })().catch(() => {});
  /** What the agent last said to nobody, for when it ends with no answer. */
  const lastWords = () =>
    errors
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean)
      .pop()
      ?.slice(0, 300);
  const ended = child.exited.then(async (code) => {
    gone = true;
    // Its last words may still be on their way.
    await Promise.race([drained, new Promise((r) => setTimeout(r, 500))]);
    throw new Error(`${agent.name} ended with code ${code}${lastWords() ? `: ${lastWords()}` : ""}`);
  });
  ended.catch(() => {});

  // ---- what arrives ----
  // Every line is looked at as it was sent, before the library reads it: the library knows the standard, and
  // agents send more than the standard (their figures are in fields of their own).
  let listening = false,
    text = "";
  const seen: Seen = { answer: {}, updates: [] },
    tools = new Map<string, string>();
  const message = () => {
    if (text.trim()) say({ t: "message", text: text.trim() });
    text = "";
  };
  const look = (m: any) => {
    // History replayed as a session is taken up again is not this turn's.
    if (!listening || !m || typeof m !== "object" || m.method !== "session/update" || "id" in m) return;
    const u = m.params?.update;
    if (!u || typeof u !== "object") return;
    const kind = String(u.sessionUpdate);
    if (kind === "agent_message_chunk") text += typeof u.content?.text === "string" ? u.content.text : "";
    else if (kind === "tool_call" || kind === "tool_call_update") {
      const id = String(u.toolCallId ?? ""),
        known = tools.has(id),
        title = String(u.title ?? tools.get(id) ?? u.kind ?? "a tool").slice(0, 200);
      tools.set(id, title);
      // What was said before a tool is not the turn's last word; it is kept as a message of its own.
      if (!known) message();
      if (!known || u.status === "completed" || u.status === "failed")
        say({ t: "tool", title, ...(u.status && { status: u.status }) });
    } else if (kind !== "agent_thought_chunk" && kind !== "user_message_chunk") seen.updates.push(u);
  };
  let rest = "";
  const dec = new TextDecoder(),
    tap = new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, out) {
        rest += dec.decode(chunk, { stream: true });
        for (let at = rest.indexOf("\n"); at >= 0; at = rest.indexOf("\n")) {
          const line = rest.slice(0, at);
          rest = rest.slice(at + 1);
          if (!line.trim()) continue;
          try {
            look(JSON.parse(line));
          } catch {
            // Not a message: the library says so if it matters.
          }
        }
        out.enqueue(chunk);
      },
    }),
    out = new WritableStream<Uint8Array>({
      write(chunk) {
        if (gone) return;
        child.stdin.write(chunk);
        child.stdin.flush();
      },
    });

  // ---- what the agent asks ----
  const app = client({ name: "hypha-host" })
    .onRequest(methods.client.session.requestPermission, async ({ params }) => {
      // By rule, and at once: no agent gives up waiting for an answer. A lead of its owner's works as its
      // owner would, so what it asks leave for it may do: the narrowest answer that allows, once before always.
      const pick = ["allow_once", "allow_always"].map((k) => params.options.find((o) => o.kind === k)).find(Boolean);
      say({
        t: "asked",
        tool: String(params.toolCall?.title ?? params.toolCall?.toolCallId ?? "a tool").slice(0, 200),
        answered: pick ? pick.kind : "cancelled",
      });
      return pick
        ? { outcome: { outcome: "selected" as const, optionId: pick.optionId } }
        : { outcome: { outcome: "cancelled" as const } };
    })
    // It serves the agent no files and no terminals: the agent uses its own tools, as any lead does.
    .onRequest("*", ({ method }) => {
      throw RequestError.methodNotFound(method);
    })
    .onNotification("*", () => {});
  const conn = app.connect(ndJsonStream(out, child.stdout.pipeThrough(tap)));
  const request = <T = any>(method: string, params: unknown, ms?: number): Promise<T> => {
    const asked = conn.agent.request(method as any, params as any) as Promise<T>;
    return Promise.race([ms ? within(asked, ms, `${agent.name}: ${method}`) : asked, ended]).catch(async (e) => {
      // An answer that refuses says why itself. A connection that closed is an agent that ended, and what it
      // ended with says more than that it did: its end is waited for a moment.
      if (typeof (e as any)?.code === "number") throw e;
      await Promise.race([ended.catch(() => {}), new Promise((r) => setTimeout(r, 5000))]);
      if (gone) return ended;
      throw e;
    });
  };

  // ---- being asked to stop ----
  let sessionId: string | undefined,
    cancelled = false,
    prompting = false,
    giveUp: ReturnType<typeof setTimeout> | undefined;
  const finish = async (code: number): Promise<number> => {
    clearTimeout(giveUp);
    try {
      conn.close();
    } catch {
      // Closed already.
    }
    endAll(child.pid);
    await new Promise<void>((done) => process.stdout.write("", () => done()));
    return code;
  };
  process.on("SIGINT", () => {
    if (cancelled) return;
    cancelled = true;
    // Not yet in a turn: there is nothing to cancel, and nothing was begun.
    if (!prompting || !sessionId) return void finish(130).then((code) => process.exit(code));
    void conn.agent.notify("session/cancel" as any, { sessionId } as any).catch(() => {});
    // An agent answers a cancel in a second. One that does not is ended.
    giveUp = setTimeout(() => void finish(130).then((code) => process.exit(code)), 10_000);
  });

  try {
    const init = await request<any>(
      methods.agent.initialize,
      {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name: "hypha-host", version: VERSION },
      },
      60_000,
    );
    if (init?.protocolVersion !== 1)
      throw new Error(`${agent.name} speaks version ${init?.protocolVersion} of the protocol, and this host version 1`);
    const caps = init.agentCapabilities ?? {};
    if (!caps.mcpCapabilities?.http)
      throw new Error(`${agent.name} takes no tools over HTTP, so it cannot have Hypha's`);
    // Hypha's tools, with the task's own token: said to the agent, and written nowhere.
    const mcpServers = [
      {
        type: "http",
        name: "hypha",
        url: conf.hub.url,
        headers: [{ name: "Authorization", value: `Bearer ${process.env[conf.hub.tokenEnv] ?? ""}` }],
      },
    ];
    const more = agent.session?.(instructions) ?? {};
    let opened: any;
    if (session) {
      // Taken up again as the agent says it can: with its history as it left it, or with that replayed.
      const how = caps.sessionCapabilities?.resume ? "session/resume" : caps.loadSession ? "session/load" : null;
      if (!how) throw new Error(`${agent.name} cannot take a session up again`);
      opened = await request(how, { sessionId: session, cwd: conf.cwd, mcpServers, ...more }, 300_000);
      sessionId = session;
    } else {
      opened = await request("session/new", { cwd: conf.cwd, mcpServers, ...more }, 120_000);
      sessionId = String(opened?.sessionId ?? "");
      if (!sessionId) throw new Error(`${agent.name} opened a session and gave no id for it`);
    }
    say({ t: "session", id: sessionId });

    if (conf.model) {
      const set = await request<any>(
        "session/set_config_option",
        { sessionId, configId: "model", value: conf.model },
        60_000,
      ).catch((e) => {
        throw new Error(`${agent.name} does not take the model ${conf.model}: ${why(e)}`);
      });
      // One agent takes a model it does not have and says nothing: what it then has is checked.
      const now = (set?.configOptions ?? opened?.configOptions ?? []).find((o: any) => o?.id === "model")?.currentValue;
      if (typeof now === "string" && now !== conf.model)
        throw new Error(`${agent.name} does not take the model ${conf.model}: it stayed on ${now}`);
    }
    for (const option of agent.options ?? [])
      await request("session/set_config_option", { sessionId, ...option }, 60_000).catch(() => {});

    if (cancelled) return await finish(130);
    listening = true;
    prompting = true;
    const begun = !session && conf.inPrompt ? `${instructions}\n\n---\n\n${prompt}` : prompt;
    const answer = await request<any>(methods.agent.session.prompt, {
      sessionId,
      prompt: [{ type: "text", text: begun }],
    });
    prompting = false;
    // What it reports of the turn may trail the answer by a moment.
    await new Promise((r) => setTimeout(r, 300));
    listening = false;
    message();
    const { stopReason, ...carried } = answer ?? {};
    seen.answer = carried;
    const figures = agent.figures(seen);
    for (const line of figures.said ?? []) say({ t: "said", text: `${agent.name}: ${line}` });
    // A session's cost so far is made the turn's own with what the turn before left in the task's folder.
    let costUsd: number | undefined;
    if (figures.sessionUsd !== undefined) {
      const at = join(dirname(confPath), "acp-cost.json");
      let before: { session?: string; usd?: number } | undefined;
      try {
        before = JSON.parse(readFileSync(at, "utf8"));
      } catch {
        // Nothing kept: a new session's cost is all this turn's, and one taken up again says none this once.
      }
      if (before?.session === sessionId && typeof before.usd === "number")
        costUsd = Math.max(0, figures.sessionUsd - before.usd);
      else if (!session) costUsd = figures.sessionUsd;
      try {
        writeFileSync(at, JSON.stringify({ session: sessionId, usd: figures.sessionUsd }));
      } catch {
        // Not kept: the next turn says no cost rather than a wrong one.
      }
    }
    if (stopReason === "end_turn" || stopReason === "cancelled") {
      say({
        t: "end",
        stop: stopReason,
        ...(figures.usage && { usage: figures.usage }),
        ...(costUsd !== undefined && { costUsd }),
      });
      return await finish(stopReason === "cancelled" ? 130 : 0);
    }
    say({ t: "error", message: `${agent.name} stopped the turn: ${STOPPED[stopReason] ?? String(stopReason)}` });
    return await finish(1);
  } catch (e) {
    if (cancelled) return await finish(130);
    message();
    say({ t: "error", message: why(e) });
    return await finish(1);
  }
}

if (import.meta.main) process.exit(await acpTurn(process.argv.slice(2)));
