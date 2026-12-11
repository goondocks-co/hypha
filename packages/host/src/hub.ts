// The host's line to the hub: MCP over streamable HTTP, with this machine's sign-in.
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { MAX_WAIT_MS, PROTOCOL_VERSION, type Result, type ToolArgs, type ToolName } from "@hypha/protocol";

export interface Hub {
  /** Call one of the hub's tools. A refusal comes back as a result, not an error; only a broken line throws. */
  call<N extends ToolName, T = Record<string, unknown>>(tool: N, args: NoInfer<ToolArgs<N>>): Promise<Result<T>>;
  close(): Promise<void>;
}

/** These results settle what the host may do with an offer. A connection or sign-in failure does not. */
export const offerDecided = (r: Result) =>
  r.ok || ["not_found", "wrong_state", "not_yours", "over_budget"].includes(r.error);

export async function connect(url: string, token: string, name: string): Promise<Hub> {
  const client = new Client({ name, version: String(PROTOCOL_VERSION) });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: { authorization: `Bearer ${token}`, "hypha-protocol": String(PROTOCOL_VERSION) } },
    }),
  );
  return {
    async call(tool, args) {
      // A waiting call answers within the hub's limit; the line allows a little more than that.
      const r = (await client.callTool({ name: tool, arguments: args }, { timeout: MAX_WAIT_MS + 30_000 })) as {
        content?: { type: string; text?: string }[];
      };
      const text = r.content?.find((c) => c.type === "text")?.text;
      if (!text) throw new Error(`${tool}: the hub answered with nothing`);
      // The hub's own answers are JSON. Anything else is the line saying what went wrong (a restart, say).
      try {
        return JSON.parse(text);
      } catch {
        throw new Error(`${tool}: ${text.slice(0, 160)}`);
      }
    },
    close: () => client.close(),
  };
}
