// What a harness's hooks call. A hook is a shell script: it can send a form and read plain text, and should
// not need a JSON tool to do either. Each route is one of the MCP tools said that way; none does more.
import { MAX_WAIT_MS, PROTOCOL_VERSION, type InboxItem } from "@hypha/protocol";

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
function words(i: InboxItem): string {
  const b = i.body as Record<string, unknown>,
    quoted = (s: unknown) =>
      cut(s)
        .split("\n")
        .map((l) => `> ${l}`)
        .join("\n");
  switch (i.kind) {
    case "message":
      return `${b.from} wrote to you in ${i.taskId}. Answer with the message tool (to: "${b.from}", task_id: "${i.taskId}"):\n${quoted(b.text)}`;
    case "offer":
      return `You are offered ${i.taskId}${b.resume ? ", which someone began and could not finish" : ""}. Take it with claim, or say no with decline and the reason:\n${quoted(b.ask)}`;
    case "answer":
      return `${b.by} answered your question in ${i.taskId}:\n${quoted(b.text)}`;
    case "stop":
      return `Stop work on ${i.taskId} now and report what you have with complete. The reason given:\n${quoted(b.why)}`;
    case "result":
      return `${i.taskId}, which you opened, ended as ${b.state}:\n${quoted(b.result)}`;
  }
}

/** What a person runs to take a plugin's newest release, by what the caller says it is (its user-agent). */
function update(agent: string | null): string {
  const claude = "`claude plugin marketplace update hypha`, then `claude plugin update hypha@hypha`",
    codex = "`codex plugin marketplace upgrade hypha`, then `codex plugin add hypha@hypha`";
  const how = agent?.startsWith("hypha-plugin-claude/")
    ? `Run ${claude}`
    : agent?.startsWith("hypha-plugin-codex/")
      ? `Run ${codex}`
      : `For Claude Code run ${claude}; for Codex run ${codex}`;
  return `${how}, and start a new session.`;
}

/** The hook routes. Null when the path is not one. */
export async function hook(req: Request, env: Env, url: URL): Promise<Response | null> {
  if (!url.pathname.startsWith("/hook/")) return null;
  const auth = req.headers.get("authorization");
  const m = auth?.startsWith("Bearer ") && OWN.exec(auth.slice("Bearer ".length));
  if (!m) return text("Sign this machine in to Hypha first.", 401);
  // A plugin says which protocol it speaks, as a host does (mcp.ts), so an old one is told to update. One that
  // says nothing is taken as current: the first plugins said nothing.
  const said = Number(req.headers.get("hypha-protocol") ?? PROTOCOL_VERSION),
    version = Number.isInteger(said) ? said : 0;
  const hub = env.HUB.getByName(m[1]!),
    call = (tool: string, args: unknown) => hub.call(m[2]!, tool, args, version);
  // Each refusal is one line a hook can show a person as it is.
  const refused = (r: { error: string; message: string }) =>
    r.error === "old_protocol"
      ? text(`${r.message} ${update(req.headers.get("user-agent"))}`, 426)
      : text(r.message, r.error === "signed_out" ? 401 : r.error === "not_yours" ? 403 : 400);
  const form =
      req.method === "POST" ? new URLSearchParams(new TextDecoder().decode(await req.arrayBuffer())) : url.searchParams,
    f = (k: string) => form.get(k)?.trim() || undefined;
  const agent = f("agent") ?? "";

  if (url.pathname === "/hook/whoami" && req.method === "GET") {
    // What a plugin's status asks: is this sign-in good, and is this caller current. It lists nothing.
    const r = await call("whoami", {});
    return r.ok ? text(String((r as unknown as { sign_in?: string }).sign_in ?? "")) : refused(r);
  }
  if (url.pathname === "/hook/declare" && req.method === "POST") {
    const kind = f("kind"),
      available = f("available");
    const card: Record<string, unknown> = Object.fromEntries(
      ["description", "project", "lead"].flatMap((k) => (f(k) ? [[k, cut(f(k), 300)]] : [])),
    );
    if (kind === "session" && f("ended") === "1" && available === "0") card.ended = true;
    const r = await call("declare", {
      agent,
      ...(kind && { kind }),
      ...(Object.keys(card).length && { card }),
      ...(available !== undefined && { available: available === "1" }),
    });
    return r.ok ? text("ok") : refused(r);
  }
  if (url.pathname === "/hook/inbox" && req.method === "GET") {
    const r = await call("inbox", { agent, wait_s: Math.min(MAX_WAIT_MS / 1000, Math.max(0, Number(f("wait")) || 0)) });
    if (!r.ok) return refused(r);
    const items = (r as unknown as { items: InboxItem[] }).items;
    // Nothing is marked read here: the hook says so with /hook/ack once the model has been given the words.
    return items.length
      ? text(items.map(words).join("\n\n"), 200, { "x-hypha-ack": items.map((i) => i.id).join(",") })
      : new Response(null, { status: 204 });
  }
  if (url.pathname === "/hook/ack" && req.method === "POST") {
    const ids = (f("ids") ?? "")
      .split(",")
      .map(Number)
      .filter((n) => Number.isInteger(n) && n > 0);
    const r = await call("inbox", { agent, ack: ids });
    return r.ok ? text("ok") : refused(r);
  }
  if (url.pathname === "/hook/wake" && req.method === "POST") {
    // Where to call an agent that runs only when called. No address takes the calling away.
    const r = await hub.setWake(m[2]!, agent, f("url") ?? null, f("key") ?? null);
    return r.ok ? text(r.woken ? "on" : "off") : refused(r);
  }
  if (url.pathname === "/hook/renew" && req.method === "POST") {
    // Keeps a task a session holds while the session works: its hook calls this, as a host's own loop calls renew.
    const r = await call("renew", { agent, task_id: f("task") ?? "", epoch: Number(f("epoch")) });
    return r.ok ? text("ok") : refused(r);
  }
  return text("Not found", 404);
}
