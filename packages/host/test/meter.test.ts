import { describe, expect, it } from "bun:test";
import { meter } from "../src/meter";

const body = (...parts: string[]) =>
  new ReadableStream<Uint8Array>({
    start(c) {
      for (const p of parts) c.enqueue(new TextEncoder().encode(p));
      c.close();
    },
  });

describe("counting a model reply", () => {
  it("reads a stream that reports the way Anthropic does, input apart from cache", async () => {
    const r = await meter(
      body(
        'event: message_start\ndata: {"type":"message_start","message":{"model":"model-a","usage":{"input_tokens":12,"cache_read_input_tokens":300,"cache_creation_input_tokens":40,"output_tokens":1}}}\n\n',
        'data: {"type":"message_delta","usage":{"output_to',
        'kens":57}}\n\n',
      ),
      true,
    );
    expect(r).toEqual({ model: "model-a", input: 12, cached: 300, written: 40, output: 57 });
  });
  it("reads a stream that reports the way OpenAI does, input including cache", async () => {
    const r = await meter(
      body(
        'data: {"type":"response.completed","response":{"model":"model-b","usage":{"input_tokens":500,"input_tokens_details":{"cached_tokens":420},"output_tokens":9}}}\n\ndata: [DONE]\n',
      ),
      true,
    );
    expect(r).toEqual({ model: "model-b", input: 80, cached: 420, written: 0, output: 9 });
  });
  it("reads a single JSON reply", async () => {
    const r = await meter(body('{"model":"model-c","usage":{"prompt_tokens":10,"completion_tokens":4}}'), false);
    expect(r).toEqual({ model: "model-c", input: 10, cached: 0, written: 0, output: 4 });
  });
  it("says nothing for a reply that reports no cost", async () => {
    expect(await meter(body('{"ok":true}'), false)).toBeNull();
    expect(await meter(body("not json"), false)).toBeNull();
  });
});
