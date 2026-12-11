// Counting what a model reply says it cost, without changing the reply. Providers put token counts in the
// reply itself: OpenAI in `usage` of the response (the last event of a stream), Anthropic in `message_start`
// and `message_delta`. Counts inside one reply only grow, so the largest seen is the reply's total.

export interface Count {
  model: string;
  /** Input not read from cache. */
  input: number;
  /** Input read from cache. */
  cached: number;
  /** Input written to cache. */
  written: number;
  output: number;
}

/** Reads a reply to its end. Null when it never said what it cost. `stream`: server-sent events, else one JSON body. */
export async function meter(body: ReadableStream<Uint8Array>, stream: boolean): Promise<Count | null> {
  const dec = new TextDecoder(),
    u: Count = { model: "?", input: 0, cached: 0, written: 0, output: 0 };
  let buf = "",
    seen = false;
  const take = (o: any) => {
    const r = o?.response ?? o?.message ?? o;
    if (typeof r?.model === "string") u.model = r.model;
    const g = r?.usage ?? o?.usage;
    if (!g || typeof g !== "object") return;
    seen = true;
    const cached =
      g.input_tokens_details?.cached_tokens ?? g.prompt_tokens_details?.cached_tokens ?? g.cache_read_input_tokens ?? 0;
    const all = g.input_tokens ?? g.prompt_tokens ?? 0;
    // OpenAI's input count includes what came from cache; Anthropic's does not.
    const fresh =
      g.cache_read_input_tokens !== undefined || g.cache_creation_input_tokens !== undefined
        ? all
        : Math.max(0, all - cached);
    u.input = Math.max(u.input, fresh);
    u.cached = Math.max(u.cached, cached);
    u.written = Math.max(u.written, g.cache_creation_input_tokens ?? 0);
    u.output = Math.max(u.output, g.output_tokens ?? g.completion_tokens ?? 0);
  };
  const line = (l: string) => {
    if (l.startsWith("data:")) {
      try {
        take(JSON.parse(l.slice(5)));
      } catch {}
    }
  };
  try {
    for await (const chunk of body) {
      buf += dec.decode(chunk, { stream: true });
      if (stream) {
        const parts = buf.split("\n");
        buf = parts.pop()!;
        parts.forEach(line);
      } else if (buf.length > 4_000_000) return null; // not a model reply worth holding
    }
    if (stream) line(buf);
    else {
      try {
        take(JSON.parse(buf));
      } catch {}
    }
  } catch {
    /* the reply was cut short: what was counted so far stands */
  }
  return seen ? u : null;
}
