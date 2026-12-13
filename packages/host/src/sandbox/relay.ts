// Linux, inside a task's sandbox: the first thing that runs. The task has no network of its own, only one
// Unix socket that leads to its proxy on the host. Programs speak to a proxy over TCP, so this listens on the
// proxy's port on the sandbox's own loopback and carries each connection to that socket. Then it runs the
// task's command and ends with it, which ends everything else in the sandbox.
//   bun relay.ts <port> <socket> -- <command...>          from a checkout
//   hypha-host relay <port> <socket> -- <command...>     in a release binary, which has no file to hand to bun
import type { EventEmitter } from "node:events";
import { connect, createServer } from "node:net";

export function relay([port, socket, , ...command]: string[]): void {
  const server = createServer((inside) => {
    const out = connect(socket!);
    inside.pipe(out).pipe(inside);
    inside.on("error", () => out.destroy());
    out.on("error", () => inside.destroy());
  });
  (server as unknown as EventEmitter).on("error", (e: Error) => {
    console.error(`hypha: the way to the proxy could not be opened: ${e.message}`);
    process.exit(125);
  });
  server.listen(Number(port), "127.0.0.1", () => {
    let child;
    try {
      child = Bun.spawn(command, { stdin: "inherit", stdout: "inherit", stderr: "inherit" });
    } catch (e) {
      console.error(`hypha: ${command[0]}: ${(e as Error).message}`);
      process.exit(127);
    }
    child.exited.then((code) => process.exit(code));
  });
}

if (import.meta.main) relay(process.argv.slice(2));
