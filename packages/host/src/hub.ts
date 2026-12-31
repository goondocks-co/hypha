// The host's line to the hub: MCP over streamable HTTP, with this machine's sign-in.
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { MAX_WAIT_MS, PROTOCOL_VERSION, type Result, type ToolArgs, type ToolName } from "@hypha/protocol";
import { bell, type Bell } from "./bell";
import { newer } from "./update";
import { VERSION } from "./version";

export interface Hub {
  /** Call one of the hub's tools. A refusal comes back as a result, not an error; only a broken line throws. */
  call<N extends ToolName, T = Record<string, unknown>>(tool: N, args: NoInfer<ToolArgs<N>>): Promise<Result<T>>;
  /**
   * Does this hub's tool take this field? Read from what the hub lists of its tools (MCP's tools/list), at the
   * moment it is asked: a hub older than the program refuses a call with a field it does not know, so one it
   * has only since a later release is sent only to a hub that lists it. Left out: it does not.
   */
  takes?(tool: ToolName, field: string): Promise<boolean>;
  /** What rings when something arrives for this agent (bell.ts). Left out: there is none. */
  bell?(agent: string): Bell;
  close(): Promise<void>;
}

/** A line to a hub that is open, and the release that hub said it is as it answered (null when it said none). */
export interface Line extends Hub {
  release: string | null;
}

/**
 * The oldest hub release this program is held to work with. The program moves to each release by itself and a
 * hub is updated by whoever deployed it, so a hub is often the older of the two: the tests run this program
 * against that release's answers, kept as text (test/hub-contract.test.ts, test/hub-0.5). It moves on only to
 * a hub release that is already out, together with those files.
 */
export const HUB_FROM = "0.5.0";

/** What to tell a person whose hub is older than that, and what to do about it. Null when it is not, or did not say. */
export const behind = (release: string | null): string | null =>
  release && /^\d+\.\d+\.\d+/.test(release) && newer(HUB_FROM, release)
    ? `This hub says it is Hypha ${release}. This hypha-host (${VERSION}) works with hubs from ${HUB_FROM} on, so some of what it asks may be refused or go unanswered. Whoever deployed the hub updates it with hypha-host hub update; the first time, hypha-host hub install takes over the hub that is there ("The hub" in the setup guide says more).`
    : null;

/**
 * The release a hub says it is, asked as a connection's first words and nothing after: a session's status asks
 * this, and keeps no line open. Null when the hub did not answer in time, or did not say.
 */
export async function releaseOf(url: string, token: string, ms = 6_000): Promise<string | null> {
  try {
    const r = await fetch(url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "hypha-protocol": String(PROTOCOL_VERSION),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "hypha-host", version: VERSION },
        },
      }),
      redirect: "error",
      signal: AbortSignal.timeout(ms),
    });
    // The answer is one message: as it is, or as the last event of a stream.
    const text = await r.text(),
      said = text.trimStart().startsWith("{")
        ? text
        : (text
            .split("\n")
            .filter((l) => l.startsWith("data:"))
            .at(-1)
            ?.slice(5) ?? "");
    const version: unknown = JSON.parse(said)?.result?.serverInfo?.version;
    return typeof version === "string" && version ? version : null;
  } catch {
    return null;
  }
}

/**
 * What a host's hub says it is, for the host's page. The host's line stays open across a hub's deploy, so a
 * hub that was too old is asked again, at most once a minute and only while someone looks: whoever just
 * updated it sees the page stop saying so. One that is not too old is not asked again.
 */
export function hubSaid(first: string | null, ask: () => Promise<string | null>, now = Date.now, every = 60_000) {
  let release = first,
    asked = now();
  return {
    async release(): Promise<string | null> {
      if (behind(release) && now() - asked >= every) {
        asked = now();
        release = (await ask()) ?? release;
      }
      return release;
    },
    /** What to say when it is older than this program works with (see `behind`). */
    old: () => behind(release),
  };
}

/** These results settle what the host may do with an offer. A connection or sign-in failure does not. */
export const offerDecided = (r: Result) =>
  r.ok || ["not_found", "wrong_state", "not_yours", "over_budget"].includes(r.error);

export async function connect(url: string, token: string, name: string): Promise<Line> {
  const client = new Client({ name, version: String(PROTOCOL_VERSION) });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: { authorization: `Bearer ${token}`, "hypha-protocol": String(PROTOCOL_VERSION) } },
    }),
  );
  return {
    release: client.getServerVersion()?.version || null,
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
    async takes(tool, field) {
      const { tools } = await client.listTools();
      return field in (tools.find((t) => t.name === tool)?.inputSchema.properties ?? {});
    },
    bell: (agent) => bell(new URL(url).origin, token, agent),
    close: () => client.close(),
  };
}
