// A task's lead: a harness driven one turn at a time. This starts each turn's command through whatever the
// runner gives it (the task's sandbox, or the machine itself for the owner's work outside the sandbox), reads the
// harness's output as it comes, and keeps the session to continue in.
import type { Subprocess } from "bun";
import type { Driver, Setup, Step, Turn } from "./drivers";
import { endTree } from "./tree";

/** Starts a command with its output piped. The sandbox's `start` in a sandboxed task. */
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
  /** Would the next turn continue a session? Not when there is none, or when it is no longer kept (`on.kept`). */
  continues(): boolean;
  /** Let the session go: the next turn begins a new one. */
  forget(): void;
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
    /** The harness's own id for the session, as soon as a turn says it and again when it is another. */
    session?: (id: string) => void;
  } = {},
  /** A session begun before, by a run of this task that waited: the first turn continues it. */
  from?: string,
): Lead {
  let session = from,
    running: Subprocess | undefined,
    interrupted = false;
  const continues = () => {
    if (session && on.kept && !on.kept(session)) session = undefined;
    return !!session;
  };
  return {
    get session() {
      return session;
    },
    continues,
    forget() {
      session = undefined;
    },
    interrupt() {
      interrupted = true;
      if (running) endTree(running, "SIGINT");
    },
    async turn(prompt) {
      if (running) throw new Error("a turn is already running");
      interrupted = false;
      continues();
      const turn: Turn = { text: "", ...(session && { session }) };
      let said = session;
      const proc = await start(driver.turn(setup, prompt, session));
      running = proc;
      let err = "";
      try {
        await Promise.all([
          lines(proc.stdout, (l) => {
            on.line?.(l);
            for (const s of driver.read(l, turn)) on.step?.(s);
            if (turn.session && turn.session !== said) on.session?.((said = turn.session));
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
