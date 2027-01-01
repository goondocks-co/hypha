import { HAND } from "./forms";
import { hook } from "./hook";
import { identity, route } from "./oauth";
import { sha256 } from "./people";
import { web } from "./pipeline";
import { RELEASE } from "./release";
import { hasSlack, inUse, recordInUse, recordSlackVerification, setup } from "./setup";
import { fromSlack, renamed } from "./slack";

export { Bot } from "./bot";
export { Hub } from "./hub";
export { Links } from "./links";

export default {
  async scheduled(_event: ScheduledController, env: Env) {
    await env.LINKS.getByName("updates").checkUpdates();
  },
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);
    // For the build this hub asked for. What became of an update is said to those who run the hub, on its Settings page.
    const build = req.headers.get("Hypha-Build");
    if (req.method === "GET" && url.pathname === "/updates") {
      const status = build ? await env.LINKS.getByName("updates").updateStatus(build) : { release: RELEASE };
      return Response.json(status, { status: status ? 200 : 409, headers: { "cache-control": "no-store" } });
    }
    // Its release too: what `hypha-host hub status` and `hub update` read to know what is deployed.
    if (url.pathname === "/health") return Response.json({ ok: true, release: RELEASE });
    // The steps to connect Slack until someone uses the hub there. From then on the hub is one site, and its Settings
    // page says how it is set up.
    if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/setup")) {
      const steps = url.pathname === "/" ? !hasSlack(env) : !(await inUse(env));
      if (steps) return setup(env, url);
      const location = url.pathname === "/" ? "/pipeline" : "/pipeline?view=settings";
      return new Response(null, { status: 302, headers: { location, "cache-control": "no-store" } });
    }

    const links = env.LINKS.getByName("links");
    if (url.pathname.startsWith("/slack/") && req.method === "POST") {
      // Slack signs the original body, including form encoding.
      const body = new TextDecoder().decode(await req.arrayBuffer());
      if (!(await fromSlack(req, body, env.SLACK_SIGNING_SECRET ?? "")))
        return new Response("Not from Slack", { status: 401 });
      // Slack wants an answer within three seconds. Events and presses only wait for storage.
      if (url.pathname === "/slack/events") {
        const e = JSON.parse(body);
        if (e.type === "url_verification") {
          if (typeof e.challenge !== "string" || !e.challenge) return new Response("", { status: 400 });
          ctx.waitUntil(recordSlackVerification(env, url));
          return new Response(e.challenge);
        }
        ctx.waitUntil(recordInUse(env));
        if (e.type === "event_callback" && e.team_id) {
          const { event_id, event, api_app_id, team_id } = e;
          if (typeof event_id !== "string" || !event_id) return new Response("", { status: 400 });
          // Bot DMs can contain private tool input, including in an edit's previous_message.
          // No bot message or edit starts work. Keep them out of the durable Slack inbox.
          if (
            event?.type === "message" &&
            (event.bot_id || event.subtype === "message_changed" || event.subtype === "message_deleted")
          )
            return new Response("");
          await env.HUB.getByName(team_id).slackEvent({ event_id, event, api_app_id, team_id }, false, url.origin);
        }
        return new Response("");
      }
      ctx.waitUntil(recordInUse(env));
      const form = new URLSearchParams(body);
      if (url.pathname === "/slack/interactive") {
        const p = JSON.parse(form.get("payload") ?? "{}");
        if (p.type === "view_submission" && p.team?.id && p.user?.id && p.view) {
          const reply = await env.HUB.getByName(p.team.id).slackForm(p.user.id, p.view, p.team.id);
          return reply ? Response.json(reply) : new Response("");
        }
        if (p.type === "message_action" && p.callback_id === HAND && p.team?.id && p.user?.id && p.channel?.id) {
          const { ts, thread_ts, text, files, blocks, attachments } = p.message ?? {};
          await env.HUB.getByName(p.team.id).slackMessage(
            p.user.id,
            p.channel.id,
            { ts, thread_ts, text, files, blocks, attachments },
            p.trigger_id ?? "",
            p.team.id,
          );
        }
        if (p.type === "block_actions" && p.team?.id) {
          const { user, actions, state, trigger_id, container } = p,
            // Home is a view as well. Only a form that is open can be changed by what is pressed in it.
            // What stands in it comes in the view, and in a newer payload beside it.
            values = { ...p.view?.state?.values, ...state?.values },
            // A press can be kept until it is dealt with. What the form showed is left out of it: the menu shows a link
            // that signs its person in.
            { id, hash, type, callback_id, private_metadata } = p.view ?? {},
            view = type === "modal" ? { id, hash, type, callback_id, private_metadata, state: { values } } : undefined;
          await env.HUB.getByName(p.team.id).slackAction(
            {
              user,
              actions: actions?.map((a: { url?: string }) => ({ ...a, url: undefined })),
              state,
              trigger_id,
              container: {
                type: container?.type,
                channel_id: container?.channel_id,
                message_ts: container?.message_ts,
              },
              ...(view && { view }),
            },
            p.trigger_id || (await sha256(body)),
            p.team.id,
          );
        }
        return new Response("");
      }
      if (url.pathname === "/slack/commands") {
        const team = form.get("team_id") ?? "",
          user = form.get("user_id") ?? "";
        if (!team || !user) return new Response("", { status: 400 });
        const r = await env.HUB.getByName(team).slackCommand(
          user,
          form.get("text") ?? "",
          form.get("channel_id") ?? "",
          team,
          form.get("trigger_id") ?? undefined,
          url.origin,
          form.get("api_app_id") ?? undefined,
        );
        let text = r.text;
        if (r.link) {
          const a = await links.approve(r.link, team, user);
          text = a.ok ? `Signed in \`${a.label}\` as you. \`/hypha unlink ${a.label}\` takes it back.` : a.message;
        }
        if (!text) return new Response(""); // the menu is open
        return Response.json({ response_type: "ephemeral", text: renamed(text, env.SLASH_COMMAND) });
      }
      return new Response("Not found", { status: 404 });
    }

    const hooked = await hook(req, env, url);
    if (hooked) return hooked;
    const paged = await web(req, env, url, identity);
    if (paged) return paged;

    // Signing in a machine by code. Approval happens in Slack, above.
    if (url.pathname === "/link/start" && req.method === "POST") {
      const body = (await req.json().catch(() => ({}))) as { label?: unknown };
      const started = await links.start(typeof body.label === "string" ? body.label : "");
      // What the person types in Slack, with this deployment's own name for the command.
      return Response.json({
        ...started,
        say: `${env.SLASH_COMMAND ?? "/hypha"} link ${started.code}`,
        page: `${url.origin}/link`,
      });
    }
    if (url.pathname === "/link/poll" && req.method === "POST") {
      const body = (await req.json().catch(() => ({}))) as { device?: unknown };
      const device = typeof body.device === "string" ? body.device : "",
        r = await links.poll(device);
      if (!r.ok) return Response.json(r, { status: 404 });
      if (!r.approved) return Response.json({ ok: true, token: null });
      const { workspace, person, label } = r.approved;
      const token = await env.HUB.getByName(workspace).issue(person, label);
      // Only now is the code used up. Had the token not been made, the machine's next ask finds its approval still here.
      await links.done(device);
      return Response.json({ ok: true, token: `${workspace}.${token}` });
    }
    // The MCP endpoint, which takes a bearer of either kind (`<workspace>.<secret>` from a sign-in by code, or
    // an OAuth access token from a sign-in through a browser), and the OAuth endpoints.
    return (await route(req, env, ctx)) ?? new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
