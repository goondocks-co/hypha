// What a harness's hooks call: a form in, plain text out. The routes, their fields and what each answers are
// written once, in packages/protocol/src/hook.ts, with the exchanges this file is tested to give. Each route
// uses the same calls as the tools, with naming and peer news for sessions alone.
import {
  ASKS_MOST,
  BELL,
  branchOf,
  CORE_AGENT,
  GIVEN_NAME,
  hookRoute,
  messageWords,
  quote,
  MAX_WAIT_MS,
  PROJECT,
  PEERS_SEEN,
  PROTOCOL_VERSION,
  saidWords,
  REFUSED,
  SAID_PROTOCOL,
  TO_ACK,
  type InboxItem,
} from "@hypha/protocol";

import { OWN } from "./people";

const text = (body: string, status = 200, headers: Record<string, string> = {}) =>
  new Response(body, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", ...headers },
  });
const cut = (s: unknown, n = 4000) => {
  const t = String(s ?? "");
  return t.length > n ? `${t.slice(0, n)} […]` : t;
};

/** One inbox item in words, for a model to read. What others wrote is quoted, not said as the hub's own. */
export function words(i: InboxItem): string {
  const b = i.body as Record<string, unknown>,
    quoted = (s: unknown) => quote(cut(s));
  switch (i.kind) {
    case "message":
      return messageWords(i, cut(b.text));
    case "offer": {
      // Work that builds on other tasks' work says where to begin: a session does by hand what a host does itself.
      const from = (Array.isArray(b.from) ? b.from : []).map((id) => `\`${branchOf(String(id))}\``),
        builds = from.length
          ? ` It builds on other tasks' work: start its branch from ${from[0]}${from.length > 1 ? ` and merge ${from.slice(1).join(", ")} into it` : ""}.`
          : "";
      const changes = b.changes
        ? ` It asks for changes to ${b.changes}, which is finished: read that with get_task, and go on with the same work.`
        : "";
      return `You are offered ${i.taskId}${b.resume ? ", which someone began and could not finish" : ""}.${PROJECT.test(String(b.project)) ? ` It is work on ${b.project}.` : ""}${changes || builds} Take it with claim, or say no with decline and the reason:\n${quoted(b.ask)}`;
    }
    case "answer":
      return `${b.name ?? b.by} answered your question in ${i.taskId}:\n${saidWords(i, cut(b.text))}`;
    case "stop":
      return `Stop work on ${i.taskId} now and report what you have with complete. The reason given:\n${quoted(b.why)}`;
    case "result":
      return `${i.taskId}, which you opened, ended as ${b.state}:\n${quoted(b.result)}`;
  }
}

/**
 * What a person runs to take the newest release of what is calling, by what it says it is (its user-agent).
 * That is the session core in the host program, for every harness. The plugins of 0.4.0 and before were
 * scripts of their own, each updated its own way, and are still answered.
 */
function update(agent: string | null): string {
  const claude = "`claude plugin marketplace update hypha`, then `claude plugin update hypha@hypha`",
    codex = "`codex plugin marketplace upgrade hypha`, then `codex plugin add hypha@hypha`";
  const how = agent?.startsWith(CORE_AGENT)
    ? "Run `hypha-host update`"
    : agent?.startsWith("hypha-plugin-claude/")
      ? `Run ${claude}`
      : agent?.startsWith("hypha-plugin-codex/")
        ? `Run ${codex}`
        : `Run \`hypha-host update\`. With a plugin of 0.4.0 or earlier: for Claude Code run ${claude}; for Codex run ${codex}`;
  return `${how}, and start a new session.`;
}

/** The hook routes. Null when the path is not one. */
export async function hook(req: Request, env: Env, url: URL): Promise<Response | null> {
  if (!url.pathname.startsWith("/hook/")) return null;
  const auth = req.headers.get("authorization");
  const m = auth?.startsWith("Bearer ") && OWN.exec(auth.slice("Bearer ".length));
  if (!m) return text("Sign this host in to Hypha first.", 401);
  // A plugin says which protocol it speaks, as a host does (mcp.ts), so an old one is told to update. One that
  // says nothing is taken as current: the first plugins said nothing.
  const said = Number(req.headers.get(SAID_PROTOCOL) ?? PROTOCOL_VERSION),
    version = Number.isInteger(said) ? said : 0;
  // `session`: on the routes a session asks under its name, which session it is (see hub.call).
  const hub = env.HUB.getByName(m[1]!),
    call = (tool: string, args: unknown, session?: string) => hub.call(m[2]!, tool, args, version, session);
  // Each refusal is one line a hook can show a person as it is.
  const refused = (r: { error: string; message: string }) =>
    r.error === "old_protocol"
      ? text(`${r.message} ${update(req.headers.get("user-agent"))}`, REFUSED.old_protocol)
      : text(
          r.message,
          r.error === "signed_out" || r.error === "not_yours" || r.error === "renamed"
            ? REFUSED[r.error]
            : REFUSED.other,
        );
  if (url.pathname === BELL.path) {
    if (req.headers.get("upgrade") !== "websocket" || !url.searchParams.get("agent"))
      return text("A bell is a WebSocket for one agent.", REFUSED.other);
    // The object is told the sign-in without the workspace, as in every call.
    const headers = new Headers(req.headers);
    headers.set("authorization", m[2]!);
    return hub.fetch(new Request(req, { headers }));
  }
  const route = hookRoute(req.method, url.pathname);
  if (!route) return text("Not found", 404);
  const form =
      req.method === "POST" ? new URLSearchParams(new TextDecoder().decode(await req.arrayBuffer())) : url.searchParams,
    f = (k: string) => form.get(k)?.trim() || undefined;
  const agent = f("agent") ?? "";

  if (route === "permission") {
    const id = f("id"),
      session = f("session");
    if (!agent || !session || !id || !/^[a-f0-9-]{36}$/.test(id) || version < PROTOCOL_VERSION) return text("", 400);
    const result = await hub.permission(m[2]!, agent, session, id, {
      question: f("question"),
      end: f("end"),
      now: f("wait") === "0",
    });
    return result ? text(id + " " + result) : new Response(null, { status: 204 });
  }
  if (route === "whoami") {
    // What a status asks: is this sign-in good, and is this caller current. It lists nothing.
    const r = await call("whoami", {});
    return r.ok ? text(String((r as unknown as { sign_in?: string }).sign_in ?? "")) : refused(r);
  }
  if (route === "declare") {
    const kind = f("kind"),
      available = f("available"),
      session = f("session");
    const card: Record<string, unknown> = Object.fromEntries(
      ["description", "project", "lead", "harness"].flatMap((k) => (f(k) ? [[k, cut(f(k), 300)]] : [])),
    );
    if (f("capabilities")) card.capabilities = cut(f("capabilities"), 300)!.split(",").filter(Boolean);
    if ((kind === "session" || kind === "worker") && f("ended") === "1" && available === "0") card.ended = true;
    const what = {
      ...(Object.keys(card).length && { card }),
      ...(available !== undefined && { available: available === "1" }),
    };
    if (!session) {
      // A caller that brings its own name: a plugin of 0.4.0, or anything else that speaks to these routes.
      const r = await call("declare", { agent, ...(kind && { kind }), ...what });
      return r.ok ? text("ok") : refused(r);
    }
    // A session of the core's: the hub says what it is called.
    const as = kind === "session" || kind === "worker" ? kind : undefined;
    if (kind && !as)
      return text("kind: a session is a session, or a worker when another session launched it.", REFUSED.other);
    const project = f("project"),
      login = f("login"),
      lead = f("lead");
    const r = await hub.enter(
      m[2]!,
      {
        session,
        ...(project && { project }),
        ...(login && { login }),
        ...(lead && { lead }),
        ...(agent && { wish: agent }),
        ...(as && { kind: as }),
        ...what,
      },
      version,
    );
    return r.ok ? text("ok", 200, { [GIVEN_NAME]: r.name }) : refused(r);
  }
  if (route === "peers") {
    const r = await hub.peers(m[2]!, agent, f("session") ?? "", f("seen"), version, f("turn") === "1");
    if (!r.ok) return refused(r);
    return r.body ? text(r.body, 200, { [PEERS_SEEN]: r.mark }) : new Response(null, { status: 204 });
  }
  if (route === "inbox") {
    const typed = f("typed") === "1" && f("session");
    if (typed) await hub.wrote(m[2]!, typed);
    const r = await call(
      "inbox",
      { agent, wait_s: Math.min(MAX_WAIT_MS / 1000, Math.max(0, Number(f("wait")) || 0)) },
      f("session"),
    );
    if (!r.ok) return refused(r);
    const items = (r as unknown as { items: InboxItem[] }).items;
    // Nothing is marked read here: the hook says so with /hook/ack once the model has been given the words.
    return items.length
      ? text(items.map(words).join("\n\n"), 200, { [TO_ACK]: items.map((i) => i.id).join(",") })
      : new Response(null, { status: 204 });
  }
  if (route === "ack") {
    const ids = (f("ids") ?? "")
      .split(",")
      .map(Number)
      .filter((n) => Number.isInteger(n) && n > 0);
    const r = await call("inbox", { agent, ack: ids }, f("session"));
    return r.ok ? text("ok") : refused(r);
  }
  if (route === "asks") {
    const r = await hub.asks(m[2]!, agent, f("session") ?? "", cut(f("words"), ASKS_MOST));
    return r.ok ? text("ok") : refused(r);
  }
  if (route === "wake") {
    // Where to call an agent that runs only when called. No address takes the calling away.
    const r = await hub.setWake(m[2]!, agent, f("url") ?? null, f("key") ?? null);
    return r.ok ? text(r.woken ? "on" : "off") : refused(r);
  }
  if (route === "ends" || route === "ended") {
    const [left, of] = route === "ends" ? [Number(f("left")), "claude"] : [0, f("of") ?? ""];
    const r = await hub.signInEnds(m[2]!, agent, f("day") ?? "", left, of);
    return r.ok ? text("told") : refused(r);
  }
  if (route === "renew") {
    // Keeps a task a session holds while the session works: its hook calls this, as a host's own loop calls renew.
    const r = await call("renew", { agent, task_id: f("task") ?? "", epoch: Number(f("epoch")) }, f("session"));
    return r.ok ? text("ok") : refused(r);
  }
  return text("Not found", 404);
}
