import { expect, it } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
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
  for (const line of [
    "link [hub address] [--replace]",
    "install",
    "uninstall",
    "run",
    "update [--check] [--channel stable|beta] [--force]\n",
    "update --auto on|off",
    "wake <agent> [--off]",
    "session <what> --harness <name>",
    "--version",
  ])
    expect(out).toContain(`\n  ${line}${line.endsWith("\n") ? "" : " "}`);
});

it("says which Hypha it is: the repository's version, marked as a checkout, when run from one", async () => {
  const [code, out] = await command("{}", "--version");
  expect(code).toBe(0);
  const root = (await Bun.file(join(import.meta.dir, "../../../package.json")).json()) as { version: string };
  expect(out.trim()).toBe(`${root.version}+checkout`);
});

it("refuses an update channel it does not know, before asking anything", async () => {
  const [code, , err] = await command('{"format":1}', "update", "--channel", "nightly");
  expect(code).toBe(2);
  expect(err).toContain("hypha-host update [--check] [--channel stable|beta] [--force]");
  for (const bad of [["--auto"], ["--auto", "maybe"], ["--auto", "off", "extra"], ["--background", "--force"]])
    expect((await command('{"format":1}', "update", ...bad))[0]).toBe(2);
});

it("turns updating by itself off and on in the settings, asking nothing of the network, and says how it stands", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hypha-auto-")),
    file = join(dir, "host.json"),
    env = { PATH: process.env.PATH, HOME: dir, HYPHA_HOME: dir, HYPHA_STATE: dir };
  const run = async (...args: string[]) => {
    const p = Bun.spawn([process.execPath, join(import.meta.dir, "../src/main.ts"), "update", ...args], {
      env,
      stdout: "pipe",
      stderr: "pipe",
    });
    return [await p.exited, await new Response(p.stdout).text(), await new Response(p.stderr).text()] as const;
  };
  try {
    writeFileSync(file, '{"format":1,"name":"kept","channel":"beta"}');
    const [code, out] = await run("--auto", "off");
    expect(code).toBe(0);
    // From a checkout it says so; the setting is kept all the same, for the release that is installed later.
    expect(out).toContain("Updates: not automatic here: this program runs from a checkout");
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({ name: "kept", channel: "beta", autoUpdate: false });
    expect((await run("--auto", "on"))[0]).toBe(0);
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({ name: "kept", channel: "beta", autoUpdate: true });
    // The updater a command starts does nothing from a checkout, and writes nothing.
    expect(await run("--background")).toEqual([0, "", ""]);
    expect(readdirSync(dir).filter((f) => f.startsWith("update."))).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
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
