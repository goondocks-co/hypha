// A stand-in for Cloudflare's models, for Hypha's own agent on the practice hub. It answers as a chat completions stream
// does, by a script and not by thought: it says what the walk needs said, and calls the tools a model would call.

interface Message {
  role: string;
  content?: unknown;
}
/** What it does with a talk that ends this way: words, or a tool to call. */
export type Does = string | [tool: string, args: object];
export type Script = (last: string, role: string, talk: Message[]) => Does | Promise<Does>;

const words = (m: Message): string =>
  typeof m.content === "string"
    ? m.content
    : Array.isArray(m.content)
      ? m.content.map((x: { text?: string }) => x.text ?? "").join("")
      : "";

export const model = (script: Script) =>
  Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const { messages } = (await req.json()) as { messages: Message[] };
      const last = messages.at(-1)!,
        does = await script(words(last), last.role, messages);
      const id = crypto.randomUUID().slice(0, 8);
      const chunk = (delta: object, finish_reason: string | null = null) =>
        `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created: 1, model: "standin", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
      const body =
        typeof does === "string"
          ? chunk({ role: "assistant", content: does }) + chunk({}, "stop")
          : chunk({
              role: "assistant",
              tool_calls: [
                { index: 0, id, type: "function", function: { name: does[0], arguments: JSON.stringify(does[1]) } },
              ],
            }) + chunk({}, "tool_calls");
      return new Response(`${body}data: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
    },
  });
