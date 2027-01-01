// A stand-in for Slack's Web API, for trying the hub on this machine with made-up people and no Slack.
// Start the hub with SLACK_API pointing at it (scripts/second-person.ts does both). It answers the methods the
// hub calls in the shapes Slack documents, from a made-up workspace it is given, and keeps every call so a
// script can check what was shown to whom. It listens on this machine only and knows no real token.
//   bun scripts/slack-standin.ts [port]      then POST a workspace to /_/world and read /_/calls

/** What Slack would say of one person. Plain: a full member of the workspace. */
export interface Person {
  name?: string;
  /** A guest: in several channels, or in one. */
  guest?: "multi" | "single";
  /** Their own workspace, when it is another one: someone from outside, in a shared channel. */
  team?: string;
  /** From another workspace and in no channel the app can see. */
  stranger?: boolean;
  bot?: boolean;
  deleted?: boolean;
  /** In an organisation of several workspaces: the ones this person is in. */
  workspaces?: string[];
}
export interface Channel {
  members: string[];
  private?: boolean;
  /** Is the app in it? */ app?: boolean;
  archived?: boolean;
}
export interface World {
  team: string;
  /** The bot token the hub must send. */
  token: string;
  users: Record<string, Person>;
  channels: Record<string, Channel>;
  /** The most members one answer gives, so a reader has to turn pages. */
  page?: number;
  /** Slack turning calls away for now: the two that read, or all of them. */
  down?: "reads" | "all" | null;
}
export interface Call {
  n: number;
  at: number;
  method: string;
  params: Record<string, any>;
  answer: Record<string, any>;
  status: number;
}

const BOT = "U0HYPHABOT",
  BOT_ID = "B0HYPHABOT";

export function standin(port: number, world: World) {
  const calls: Call[] = [],
    messages = new Map<string, Record<string, any>>();
  let clock = Math.floor(Date.now() / 1000),
    tick = 0;
  const ts = () => `${clock}.${String(++tick).padStart(6, "0")}`;
  const no = (error: string) => ({ ok: false, error });

  /** Where a post lands: the channel itself, or the conversation with a person. An error when Slack would refuse. */
  function place(id: string): { channel: string } | { error: string } {
    if (/^[CG]/.test(id)) {
      const ch = world.channels[id];
      if (!ch || (ch.private && !ch.app)) return { error: "channel_not_found" };
      if (ch.archived) return { error: "is_archived" };
      return ch.app === false ? { error: "not_in_channel" } : { channel: id };
    }
    if (/^D/.test(id)) return { channel: id };
    const u = world.users[id];
    if (!u || u.deleted) return { error: "channel_not_found" };
    return u.bot ? { error: "cannot_dm_bot" } : { channel: `D${id.slice(1)}` };
  }

  function answer(method: string, p: Record<string, any>): Record<string, any> {
    switch (method) {
      case "auth.test":
        return { ok: true, url: "https://standin.slack.com/", team_id: world.team };
      case "conversations.members": {
        const ch = world.channels[p.channel];
        if (!ch || (ch.private && !ch.app)) return no("channel_not_found");
        const from = p.cursor ? Number(atob(String(p.cursor)).replace(/^at:/, "")) : 0;
        if (!Number.isInteger(from) || from < 0 || from > ch.members.length) return no("invalid_cursor");
        const size = Math.min(Number(p.limit) || 100, world.page ?? 1000),
          to = from + size;
        return {
          ok: true,
          members: ch.members.slice(from, to),
          response_metadata: { next_cursor: to < ch.members.length ? btoa(`at:${to}`) : "" },
        };
      }
      case "conversations.info": {
        const ch = world.channels[p.channel];
        if (!ch || (ch.private && !ch.app)) return no("channel_not_found");
        return { ok: true, channel: { id: p.channel, name: String(p.channel).toLowerCase(), is_member: !!ch.app } };
      }
      case "users.info": {
        const u = world.users[p.user];
        if (!u) return no("user_not_found");
        const name = u.name ?? p.user.toLowerCase();
        return {
          ok: true,
          user: {
            id: p.user,
            team_id: u.team ?? world.team,
            name,
            deleted: !!u.deleted,
            real_name: name,
            tz: "Etc/UTC",
            profile: { real_name: name, display_name: name, team: u.team ?? world.team },
            is_admin: false,
            is_owner: false,
            is_primary_owner: false,
            is_restricted: !!u.guest,
            is_ultra_restricted: u.guest === "single",
            is_bot: !!u.bot,
            is_app_user: false,
            updated: clock,
            ...(u.team && u.team !== world.team && { is_stranger: !!u.stranger }),
            ...(u.workspaces && { enterprise_user: { id: p.user, enterprise_id: "E0STANDIN", teams: u.workspaces } }),
          },
        };
      }
      case "chat.postMessage": {
        const at = place(String(p.channel ?? ""));
        if ("error" in at) return no(at.error);
        if (p.thread_ts && !messages.has(`${at.channel}:${p.thread_ts}`)) return no("thread_not_found");
        if (!p.text && !p.blocks) return no("no_text");
        const message = {
          type: "message",
          user: BOT,
          bot_id: BOT_ID,
          text: p.text ?? "",
          ts: ts(),
          ...(p.thread_ts && { thread_ts: p.thread_ts }),
          ...(p.blocks && { blocks: p.blocks }),
        };
        messages.set(`${at.channel}:${message.ts}`, message);
        return { ok: true, channel: at.channel, ts: message.ts, message };
      }
      // The app is an agent's: each message of a person begins a thread, where it is answered.
      case "agents.sessions.setStatus":
        messages.set(`${p.channel_id}:${p.thread_ts}`, messages.get(`${p.channel_id}:${p.thread_ts}`) ?? {});
        return { ok: true };
      case "chat.postEphemeral":
        return world.users[p.user] ? { ok: true, message_ts: ts() } : no("user_not_found");
      case "chat.update": {
        const m = messages.get(`${p.channel}:${p.ts}`);
        if (!m) return no("message_not_found");
        Object.assign(m, { text: p.text ?? m.text, ...(p.blocks && { blocks: p.blocks }) });
        return { ok: true, channel: p.channel, ts: p.ts, text: m.text, message: m };
      }
      case "views.update":
        return p.view_id ? { ok: true, view: { id: p.view_id, type: "modal", hash: ts() } } : no("not_found");
      case "views.open":
        return p.trigger_id ? { ok: true, view: { id: "V0", type: "modal" } } : no("invalid_trigger_id");
      case "views.publish":
        if (!world.users[p.user_id]) return no("not_found");
        return {
          ok: true,
          view: {
            id: `V${p.user_id.slice(1)}`,
            team_id: world.team,
            type: "home",
            blocks: p.view?.blocks ?? [],
            hash: ts(),
          },
        };
      default:
        return no("unknown_method");
    }
  }

  const server = Bun.serve({
    port,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/_/calls")
        return Response.json(calls.filter((c) => c.n > Number(url.searchParams.get("since") ?? 0)));
      if (url.pathname === "/_/world") {
        if (req.method === "POST") Object.assign(world, await req.json());
        return Response.json({ ...world, token: "…" });
      }
      const method = url.pathname.match(/^\/api\/([\w.]+)$/)?.[1];
      if (!method || req.method !== "POST") return new Response("Not found", { status: 404 });
      const body = await req.text();
      // Who signs in is what the code says, with the nonce their browser was sent with: `U123.<nonce>`.
      if (method === "openid.connect.token") {
        const [user, nonce] = (new URLSearchParams(body).get("code") ?? "").split("."),
          part = (x: object) => Buffer.from(JSON.stringify(x)).toString("base64url");
        const claims = {
          iss: "https://slack.com",
          aud: new URLSearchParams(body).get("client_id"),
          exp: Math.floor(Date.now() / 1000) + 300,
          nonce,
          name: world.users[user!]?.name,
          "https://slack.com/team_id": world.team,
          "https://slack.com/user_id": user,
        };
        return Response.json({ ok: true, id_token: `${part({})}.${part(claims)}.standin` });
      }
      const json = (req.headers.get("content-type") ?? "").includes("json");
      let params: Record<string, any> = {};
      try {
        params = json ? JSON.parse(body) : Object.fromEntries(new URLSearchParams(body));
      } catch {
        /* answered below as Slack would */
      }
      const bearer = (req.headers.get("authorization") ?? "").replace(/^Bearer /, "");
      const reads = ["conversations.members", "conversations.info", "users.info"].includes(method);
      let status = 200,
        a: Record<string, any>;
      if (world.down === "all" || (world.down === "reads" && reads)) {
        status = 429;
        a = no("ratelimited");
      } else if (!bearer) a = no("not_authed");
      else if (bearer !== world.token) a = no("invalid_auth");
      else a = answer(method, params);
      calls.push({ n: calls.length + 1, at: Date.now(), method, params, answer: a, status });
      return Response.json(a, { status, headers: status === 429 ? { "retry-after": "30" } : {} });
    },
  });
  return { port: server.port!, world, calls, bot: BOT, stop: () => server.stop(true) };
}

if (import.meta.main) {
  const s = standin(Number(process.argv[2] ?? 8790), {
    team: "T0STANDIN",
    token: "xoxb-standin",
    users: {},
    channels: {},
  });
  console.log(
    `A stand-in for Slack's Web API is at http://127.0.0.1:${s.port}/api (its workspace: POST /_/world; what it was asked: GET /_/calls)`,
  );
}
