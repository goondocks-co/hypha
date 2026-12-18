// A task's lead: a harness driven one turn at a time. This starts each turn's command through whatever the
// runner gives it (the task's sandbox, or the machine itself for the owner's own unconfined work), reads the
// harness's output as it comes, and keeps the session to continue in.
import type { Subprocess } from "bun";
import type { Driver, Setup, Step, Turn } from "./drivers";
import { endTree } from "./tree";

/** Starts a command with its output piped. The sandbox's `start` in a confined task. */
export type Start = (
  command: string[],
) => Promise<Subprocess<"ignore" | "pipe", "pipe", "pipe">> | Subprocess<"ignore" | "pipe", "pipe", "pipe">;

export interface Finished extends Omit<Turn, "status"> {
  status: "ok" | "error" | "interrupted";
  exitCode: number;
}

export interface Lead {
  /** Run a turn to its end. One at a time. */
  turn(prompt: string): Promise<Finished>;
  /** End the turn that is running; the session can still be continued. */
  interrupt(): void;
  readonly session: string | undefined;
}

async function lines(stream: ReadableStream<Uint8Array>, each: (line: string) => void): Promise<void> {
  const dec = new TextDecoder();
  let buf = "";
  for await (const chunk of stream) {
    buf += dec.decode(chunk, { stream: true });
    for (let i; (i = buf.indexOf("\n")) > -1; buf = buf.slice(i + 1)) {
      const l = buf.slice(0, i).trim();
      if (l) each(l);
    }
  }
  if (buf.trim()) each(buf.trim());
}

export function lead(
  driver: Driver,
  setup: Setup,
  start: Start,
  on: {
    step?: (s: Step) => void;
    line?: (l: string) => void;
    /** Asked before a turn that would continue a session: is it still there to continue? When not, the turn begins a new one. */
    kept?: (session: string) => boolean;
  } = {},
): Lead {
  let session: string | undefined,
    running: Subprocess | undefined,
    interrupted = false;
  return {
    get session() {
      return session;
    },
    interrupt() {
      interrupted = true;
      if (running) endTree(running, "SIGINT");
    },
    async turn(prompt) {
      if (running) throw new Error("a turn is already running");
      interrupted = false;
      if (session && on.kept && !on.kept(session)) session = undefined;
      const turn: Turn = { text: "", ...(session && { session }) };
      const proc = await start(driver.turn(setup, prompt, session));
      running = proc;
      let err = "";
      try {
        await Promise.all([
          lines(proc.stdout, (l) => {
            on.line?.(l);
            for (const s of driver.read(l, turn)) on.step?.(s);
          }),
          lines(proc.stderr, (l) => {
            err = `${err}\n${l}`.slice(-2000);
          }),
        ]);
        const exitCode = await proc.exited;
        if (turn.session) session = turn.session;
        if (interrupted) return { ...turn, status: "interrupted", exitCode };
        // A harness that ended without saying how its turn went did not finish it.
        if (!turn.status || (exitCode !== 0 && turn.status === "ok" && !turn.text))
          return {
            ...turn,
            status: "error",
            error: turn.error ?? (err.trim() || `the harness exited with code ${exitCode} and no result`),
            exitCode,
          };
        return { ...turn, status: turn.status, exitCode };
      } finally {
        running = undefined;
      }
    },
  };
}
