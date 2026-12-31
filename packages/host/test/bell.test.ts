import { expect, it } from "bun:test";
import { BELL } from "@hypha/protocol";
import { bell } from "../src/bell";

it("hears at once what arrives, also while the inbox is read, and goes back to calls that wait when the line does not hold", async () => {
  let has = false;
  const lines = new Set<Bun.ServerWebSocket<unknown>>(),
    hub = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req, server) {
        const { pathname, searchParams } = new URL(req.url);
        const right = pathname === BELL.path && searchParams.get("agent") === "bench";
        if (has && right && req.headers.get("authorization") === "Bearer T1.made-up" && server.upgrade(req)) return;
        return new Response("Not found", { status: 404 });
      },
      websocket: {
        open: (ws) => void lines.add(ws),
        close: (ws) => void lines.delete(ws),
        message: (ws, said) => void (said === BELL.ask && ws.send(BELL.answer)),
      },
    }),
    { signal } = new AbortController(),
    rings = () => lines.forEach((ws) => ws.send(BELL.ring));
  try {
    // A hub without one: whoever asks goes on with calls that wait.
    expect(await bell(hub.url.origin, "T1.made-up", "bench").on()).toBe(false);
    has = true;
    const b = bell(hub.url.origin, "T1.made-up", "bench", 60_000);
    expect(await b.on()).toBe(true);
    const heard = b.rung(signal);
    rings();
    await heard;
    expect(await b.on()).toBe(true);
    rings();
    await Bun.sleep(50); // it rang while the inbox was read
    await b.rung(signal);
    const broke = b.rung(signal);
    lines.forEach((ws) => ws.terminate());
    await broke;
    expect(await b.on()).toBe(false); // a line that did not hold is not opened again and again
    b.close();
  } finally {
    await hub.stop(true);
  }
});
