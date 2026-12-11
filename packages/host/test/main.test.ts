import { expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

function command(config: string, ...args: string[]) {
  const dir = mkdtempSync(join(tmpdir(), "hypha-command-"));
  writeFileSync(join(dir, "host.json"), config);
  const p = Bun.spawn([process.execPath, join(import.meta.dir, "../src/main.ts"), ...args], {
    env: { PATH: process.env.PATH, HOME: dir, HYPHA_HOME: dir, HYPHA_STATE: dir },
    stdout: "pipe",
    stderr: "pipe",
  });
  return Promise.all([p.exited, new Response(p.stdout).text(), new Response(p.stderr).text()]).finally(() =>
    rmSync(dir, { recursive: true, force: true }),
  );
}

it.each(["", "-h", "--help"])("'%s' lists the commands before loading settings, and starts nothing", async (flag) => {
  const [code, out] = await command("{}", ...(flag ? [flag] : []));
  expect(code).toBe(0);
  // Every command is named with what it does, and the options a person needs are there.
  for (const line of ["link [hub address] [--replace]", "install", "uninstall", "run", "wake <agent> [--off]"])
    expect(out).toContain(`\n  ${line} `);
});

it("reports the link endpoint and status when the address is wrong", async () => {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("not found", { status: 404 }) });
  try {
    const [code, , err] = await command('{"format":1}', "link", server.url.href + "wrong/");
    expect(code).toBe(1);
    expect(err).toContain(server.url.href + "wrong/link/start");
    expect(err).toContain("404");
  } finally {
    server.stop(true);
  }
});

it("accepts a valid link response and diagnoses an invalid approval", async () => {
  let valid = false;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (req) => {
      if (new URL(req.url).pathname === "/link/start")
        return Response.json({ device: "fixture", code: "TEST-CODE", expires: Date.now() + 5_000 });
      return Response.json({ ok: true, token: valid ? "TTEST.made-up" : "wrong-shape" });
    },
  });
  try {
    const [code, out, err] = await command('{"format":1}', "link", server.url.href);
    expect(code).toBe(1);
    expect(out).toContain("/hypha link TEST-CODE");
    expect(err).toContain("/link/poll: HTTP 200, unexpected link response");
    valid = true;
    const [success, signedIn] = await command('{"format":1}', "link", server.url.href);
    expect(success).toBe(0);
    expect(signedIn).toContain("Signed in.");
  } finally {
    server.stop(true);
  }
});
