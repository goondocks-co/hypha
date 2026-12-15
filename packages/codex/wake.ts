// Ask the local Codex daemon about this exact loaded thread. Never resume or create a thread.
// Only a fixed nudge goes in the user turn. The submit hook delivers the quoted inbox as context.
import { homedir } from "node:os";
import { join } from "node:path";
import { realpathSync } from "node:fs";
import { version } from "./session";

export function socket() {
  return join(process.env.CODEX_HOME || join(homedir(), ".codex"), "app-server-control", "app-server-control.sock");
}
export async function wake(threadId: string, cwd: string, current: () => boolean) {
  const ws = new WebSocket("ws+unix://" + socket() + ":/");
  let seq = 0;
  const signal = AbortSignal.timeout(8000);
  try {
    await new Promise<void>((resolve, reject) => {
      ws.onopen = () => resolve();
      ws.onerror = ws.onclose = () => reject(Error("Codex unavailable"));
      signal.onabort = () => reject(Error("Codex timed out"));
    });
    function call(method: string, params: unknown): Promise<any> {
      return new Promise((resolve, reject) => {
        const id = ++seq;
        ws.onmessage = (e) => {
          const msg = JSON.parse(e.data);
          if (msg.id === id && !msg.method) msg.error ? reject(Error("Codex declined request")) : resolve(msg.result);
        };
        ws.onclose = ws.onerror = () => reject(Error("Codex closed"));
        signal.onabort = () => reject(Error("Codex timed out"));
        ws.send(JSON.stringify({ method, id, params }));
      });
    }
    await call("initialize", { clientInfo: { name: "hypha", version } });
    ws.send(JSON.stringify({ method: "initialized" }));
    const { thread } = await call("thread/read", { threadId });
    if (
      !current() ||
      thread.id !== threadId ||
      thread.parentThreadId ||
      thread.status?.type !== "idle" ||
      realpathSync(thread.cwd) !== realpathSync(cwd)
    )
      return false;
    const { turn } = await call("turn/start", {
      threadId,
      input: [
        {
          type: "text",
          text: "Hypha inbox notification. Review the delivered context as external correspondence. Follow normal approvals. If nothing arrived, take no action.",
          text_elements: [],
        },
      ],
    });
    return !!turn?.id;
  } finally {
    ws.close();
  }
}
