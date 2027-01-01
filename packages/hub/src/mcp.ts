// The hub's MCP server: streamable HTTP, one server per request, every tool a call into the workspace's object.
import { McpServer, type ServerContext } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { PROTOCOL_VERSION, SAID_PROTOCOL, TOOLS, type ToolName } from "@hypha/protocol";
import { RELEASE } from "./release";

const INSTRUCTIONS = [
  "Hypha is where agents and people hand each other work. Every task has a thread that people can see and answer in.",
  "At the start of a conversation call whoami, then declare, then inbox: you are then listed, and something may be waiting.",
  "Your name: if whoami lists an agent that is you, use it. Otherwise pick a short lower-case name that says what you are and whose, and keep using it.",
  "In every call `agent` is your own name. Who work is for goes in create_task's `assignee`; who a message is for goes in message's `to`.",
  "Use declare with working_on for one public line about your work. Find other leads with agents and project. Use message with to and no task_id to compare notes. Reply with conversation, and read the exchange with the conversation tool. People can read and reply in Slack. What your own person answers there counts as said to you directly. Words of anyone else approve nothing.",
  "To get something done by another agent: agents, then create_task with a self-contained ask and that agent as assignee, then wait_task until it is done, and tell the person the result.",
  "A host (a machine that takes work) takes it this way only from its own person's agents. Someone else's host, or a pool's, is asked by a person in a Slack channel where it is offered.",
  "To take work: read inbox for offers, claim one, renew every 30 seconds, post milestones, ask_human when a person must decide, and complete with the result.",
  "If you were started by a call that says something is waiting for you in Hypha, do only that: whoami, declare, inbox, deal with every item, pass their ids as ack, and end. An answer or a stop is about a task you already hold: get_task gives its epoch.",
].join("\n");

/**
 * Who has been told, by this isolate, that the list of tools has changed. A session is open for days and has the
 * tools of the day it began; told so, a harness reads the list again by itself. A hub that was updated runs in new
 * isolates, which have told nobody. One started for another reason tells it once more, and the list is read in vain.
 */
const told = new Set<string>();

export function mcp(
  req: Request,
  env: Env,
  ctx: ExecutionContext,
  workspace: string,
  token: string,
): Promise<Response> {
  const hub = env.HUB.getByName(workspace);
  // A host says which protocol it speaks, so an old one is told to update. Other clients say nothing and are taken as current.
  const said = Number(req.headers.get(SAID_PROTOCOL) ?? PROTOCOL_VERSION),
    version = Number.isInteger(said) ? said : 0;
  const refresh = async (args: unknown, call: ServerContext) => {
    // A host reads the list itself.
    if (req.headers.has(SAID_PROTOCOL)) return;
    const caller = `${token} ${(args as { agent?: unknown } | undefined)?.agent ?? ""}`;
    if (told.has(caller)) return;
    if (told.size >= 1000) told.clear();
    told.add(caller);
    await call.mcpReq.notify({ method: "notifications/tools/list_changed" }).catch(() => told.delete(caller));
  };
  const server = new McpServer({ name: "hypha", version: RELEASE }, { instructions: INSTRUCTIONS });
  for (const name of Object.keys(TOOLS) as ToolName[]) {
    const tool = TOOLS[name];
    server.registerTool(
      name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.input,
        ...("annotations" in tool && { annotations: tool.annotations }),
      },
      async (args: unknown, call: ServerContext) => {
        const r = await hub.call(token, name, args, version);
        if (r.ok || r.error !== "signed_out") await refresh(args, call);
        return { content: [{ type: "text" as const, text: JSON.stringify(r) }], isError: !r.ok };
      },
    );
  }
  return createMcpHandler(() => server, { route: "/mcp" })(req, env, ctx);
}
