// Waiting for what arrives without keeping the hub awake (BELL in the protocol): a line to the hub that rings.
import { BELL } from "@hypha/protocol";

/** After a line that could not be opened, or was not held, the next is tried this much later. Meanwhile calls wait at the hub. */
const AGAIN_MS = 5 * 60_000;
const OPEN_MS = 10_000;

export interface Bell {
  /** Is the line open? Opens it when it is not. False: this hub has none, or not now, so ask with a call that waits. */
  on(): Promise<boolean>;
  /** Until it rings, the line breaks, `signal` aborts, or it is time to read unasked. At once when it rang since the last time. */
  rung(signal: AbortSignal): Promise<void>;
  close(): void;
}

export function bell(hub: string, token: string, agent: string, readMs: number = BELL.readMs): Bell {
  let line: WebSocket | null = null,
    rang = false,
    heard = () => {},
    asked = 0, // when the line was asked whether it stands, until it answers
    notBefore = 0;
  const drop = () => {
    const was = line;
    line = null;
    asked = 0;
    if (was) was.onclose = was.onerror = was.onmessage = null;
    was?.close();
    heard();
  };
  const open = () =>
    new Promise<boolean>((done) => {
      const url = `${hub.replace(/^http/, "ws")}${BELL.path}?agent=${encodeURIComponent(agent)}`,
        // Bun's own: a WebSocket that carries headers. The sign-in is never part of an address.
        ws = new WebSocket(url, { headers: { authorization: `Bearer ${token}` } } as unknown as string[]),
        late = setTimeout(() => over(), OPEN_MS);
      let opened = 0;
      const over = () => {
        clearTimeout(late);
        // One that stood a while is opened again at once: the hub was deployed, or this machine slept.
        notBefore = opened && Date.now() - opened > OPEN_MS ? 0 : Date.now() + AGAIN_MS;
        ws.onclose = ws.onerror = null;
        if (line === ws) drop();
        else ws.close();
        done(false);
      };
      ws.onopen = () => {
        clearTimeout(late);
        line = ws;
        opened = Date.now();
        done(true);
      };
      ws.onmessage = (e) => {
        if (line !== ws) return;
        if (e.data === BELL.answer) asked = 0;
        else {
          rang = true;
          heard();
        }
      };
      ws.onclose = ws.onerror = over;
    });
  return {
    async on() {
      // A machine that slept, or changed networks, holds a line that will never say anything again.
      if (line && asked && Date.now() - asked > OPEN_MS) drop();
      if (line && !asked) {
        asked = Date.now();
        line.send(BELL.ask);
      }
      return !!line || (Date.now() >= notBefore && (await open()));
    },
    async rung(signal) {
      if (!rang && line && !signal.aborted)
        await new Promise<void>((done) => {
          const end = () => {
            clearTimeout(timer);
            signal.removeEventListener("abort", end);
            heard = () => {};
            done();
          };
          const timer = setTimeout(end, readMs);
          signal.addEventListener("abort", end, { once: true });
          heard = end;
        });
      rang = false;
    },
    close: drop,
  };
}
