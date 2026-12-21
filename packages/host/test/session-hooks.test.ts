// The line a harness's hook runs, in the shells that run it. A hook cannot be given a program's place: its
// line has to find the program, say so in one line when it is missing or too old, pass the hook's input and
// output through, and never end with a code that stops a prompt or wakes a session by mistake. Run here
// against a stand-in for the program, in every shell this machine has that a harness would use: a POSIX
// shell (which is Git's on Windows) and, on Windows, PowerShell (Windows PowerShell 5.1, PowerShell 7, or both).
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { NOT_INSTALLED, TOO_OLD, WOKE, either, headers, powershell, sh } from "../src/drivers/session";
import { CONNECTOR_SHELLS, crashed } from "./standin";

const windows = process.platform === "win32";
let top: string, bin: string, home: string;
// The program a person installed must not answer for the stand-in: every folder that holds one is left out.
const PATH = (process.env.PATH ?? "")
  .split(delimiter)
  .filter((d) => d && !["hypha-host", "hypha-host.exe", "hypha-host.cmd"].some((f) => existsSync(join(d, f))))
  .join(delimiter);

beforeAll(() => {
  top = realpathSync(mkdtempSync(join(tmpdir(), "hypha-hookline-")));
  bin = join(top, "bin");
  home = join(top, "home");
  mkdirSync(bin);
  mkdirSync(join(home, ".local", "bin"), { recursive: true });
});
afterAll(() => rmSync(top, { recursive: true, force: true }));

/** Put the stand-in in a folder, or take it away. What it does is said by STANDIN, as each test sets it. */
function program(dir: string, there = true) {
  for (const f of ["hypha-host", "hypha-host.cmd"]) rmSync(join(dir, f), { force: true });
  if (!there) return;
  writeFileSync(
    join(dir, "hypha-host"),
    `#!/bin/sh
case "$STANDIN" in
  old) echo "hypha-host <command>" >&2; exit 2 ;;
  woke) cat >/dev/null; echo "arrived" >&2; exit ${WOKE} ;;
  *) echo "ran $* with $(cat)" ;;
esac
`,
  );
  chmodSync(join(dir, "hypha-host"), 0o755);
  // What PowerShell on Windows finds by that name.
  if (windows)
    writeFileSync(
      join(dir, "hypha-host.cmd"),
      `@echo off\r\nif "%STANDIN%"=="old" (\r\n  echo hypha-host ^<command^> 1>&2\r\n  exit /b 2\r\n)\r\nif "%STANDIN%"=="woke" (\r\n  more > nul\r\n  echo arrived 1>&2\r\n  exit /b ${WOKE}\r\n)\r\nset /p IN=\r\necho ran %* with %IN%\r\n`,
    );
}

type Shell = {
  name: string;
  run: (line: string) => string[];
  line: (event: string, harness: string, rewake?: number) => string;
};
const posix: Shell[] = Bun.which("sh") ? [{ name: "sh", run: (l) => ["sh", "-c", l], line: sh }] : [];
// No harness runs a hook in PowerShell anywhere but on Windows, and its line is written for Windows alone.
const power: Shell[] = (windows ? ["powershell", "pwsh"] : [])
  .filter((p) => Bun.which(p))
  .map((p) => ({ name: p, run: (l) => [p, "-NoProfile", "-NonInteractive", "-Command", l], line: powershell }));
// Each shell with its own line (as Codex is given them), and with the one line that is both (as Claude Code is).
const shells = [...posix, ...power].flatMap((s) => [
  s,
  { ...s, name: `${s.name}, given the line for either shell`, line: either },
]);

async function hook(
  s: { run: (line: string) => string[]; verbatim?: boolean },
  line: string,
  standin: string,
  path = `${bin}${delimiter}${PATH}`,
) {
  for (let again = 2; ; again--) {
    const p = Bun.spawn(s.run(line), {
      cwd: top,
      windowsVerbatimArguments: !!s.verbatim,
      // Windows writes the variable as Path, and a second one beside it would be the one a shell reads.
      env: {
        ...Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() !== "PATH")),
        PATH: path,
        HOME: home,
        USERPROFILE: home,
        STANDIN: standin,
        CLAUDE_CODE_SESSION_ID: "one",
        HYPHA_STATE: home,
      },
      stdin: new Blob(['{"session_id":"one"}\n']),
      stdout: "pipe",
      stderr: "pipe",
    });
    const [code, out, err] = await Promise.all([
      p.exited,
      new Response(p.stdout).text(),
      new Response(p.stderr).text(),
    ]);
    const r = { code, out: out.replace(/\r/g, "").trim(), err: err.replace(/\r/g, "") };
    if (!again || !crashed(r)) return r; // the shell's own crash says nothing of the line (standin.ts)
  }
}

describe.each(shells.map((s) => [s.name, s] as const))("a hook's line in %s", (_, s) => {
  it("runs the program with the hook's input, and gives the session what it printed", async () => {
    program(bin);
    for (const event of ["declare", "context", "end"])
      expect(await hook(s, s.line(event, "claude"), "new")).toMatchObject({
        code: 0,
        out: `ran session ${event} --harness claude with {"session_id":"one"}`,
      });
    expect((await hook(s, s.line("declare", "codex"), "new")).out).toStartWith("ran session declare --harness codex");
  });

  it("wakes a harness that is woken by a code only when the program says it woke the session", async () => {
    program(bin);
    const woke = await hook(s, s.line("wake", "claude", 2), "woke");
    expect(woke.code).toBe(2);
    expect(woke.err).toContain("arrived");
    expect((await hook(s, s.line("wake", "codex"), "woke")).code).toBe(0); // a harness that is not woken by a code
    expect((await hook(s, s.line("wake", "claude", 2), "new")).code).toBe(0);
  });

  it("stays in the shell until a wake calls for another waiter", async () => {
    program(bin);
    const line = s.line("rearm", "claude", 2);
    expect(await hook(s, line, "new")).toEqual({ code: 0, out: "", err: "" });
    const dir = join(home, "sessions"),
      mark = join(dir, "rearm-one");
    mkdirSync(dir, { recursive: true });
    writeFileSync(mark, "");
    try {
      expect((await hook(s, line, "woke")).code).toBe(2);
      expect((await hook(s, line, "old")).code).toBe(0);
    } finally {
      rmSync(mark);
    }
  });

  it("says once that the program is too old, and neither stops a prompt nor wakes a session for it", async () => {
    program(bin);
    // A host of 0.4.0 has no `session` command: it prints its usage and ends with 2, which is the code that
    // stops a prompt in both harnesses and wakes a session in Claude Code.
    expect(await hook(s, s.line("declare", "claude"), "old")).toMatchObject({ code: 0, out: TOO_OLD });
    for (const event of ["context", "keep", "end"])
      expect(await hook(s, s.line(event, "claude"), "old")).toMatchObject({ code: 0, out: "" });
    expect(await hook(s, s.line("wake", "claude", 2), "old")).toMatchObject({ code: 0, out: "" });
  });

  it("says once that the program is not installed, and is silent after", async () => {
    program(bin, false);
    program(join(home, ".local", "bin"), false);
    expect(await hook(s, s.line("declare", "claude"), "new")).toMatchObject({ code: 0, out: NOT_INSTALLED });
    for (const event of ["context", "wake", "keep", "end"])
      expect(await hook(s, s.line(event, "claude", event === "wake" ? 2 : undefined), "new")).toMatchObject({
        code: 0,
        out: "",
      });
  });

  it("finds the program where its installer puts it, when that folder is not on PATH", async () => {
    program(bin, false);
    program(join(home, ".local", "bin"));
    expect((await hook(s, s.line("context", "claude"), "new", PATH)).out).toBe(
      'ran session context --harness claude with {"session_id":"one"}',
    );
    program(join(home, ".local", "bin"), false);
  });
});

// A harness may run a hook in whichever POSIX shell the person has, and the line for either shell opens with
// words a shell has to read as nothing. Each such shell this machine has reads them so, and says nothing.
it.each(["bash", "dash", "zsh", "ksh"].filter((name) => !windows && Bun.which(name)))(
  "the line for either shell is read by %s as sh reads it",
  async (name) => {
    program(bin);
    expect(await hook({ run: (l) => [name, "-c", l] }, either("wake", "claude", 2), "woke")).toEqual({
      code: 2,
      out: "",
      err: "arrived\n",
    });
    expect(await hook({ run: (l) => [name, "-c", l] }, either("context", "claude"), "new")).toEqual({
      code: 0,
      out: 'ran session context --harness claude with {"session_id":"one"}',
      err: "",
    });
  },
);

// The line that gives a connection its headers. Its answer is read as JSON, so it is always that: what the
// program printed, or `{}` (no sign-in) when the program cannot say.
describe.each(CONNECTOR_SHELLS.map((s) => [s.name, s] as const))("the connector's line in %s", (_, s) => {
  const line = headers("claude", "proj"),
    connect = (standin: string) => hook(s, line, standin);
  it("gives what the program printed, and no sign-in when the program is too old or is not there", async () => {
    program(bin);
    expect(await connect("new")).toMatchObject({
      code: 0,
      out: 'ran session headers --harness claude proj with {"session_id":"one"}',
    });
    expect(await connect("old")).toMatchObject({ code: 0, out: "{}" });
    program(bin, false);
    expect(await connect("new")).toMatchObject({ code: 0, out: "{}" });
  });

  // Where its installer puts it: a file named for the system, so on Windows only a real program stands there.
  it.skipIf(windows)("finds the program where its installer puts it, when that folder is not on PATH", async () => {
    program(bin, false);
    program(join(home, ".local", "bin"));
    expect((await hook(s, line, "new", PATH)).out).toStartWith("ran session headers --harness claude proj");
    program(join(home, ".local", "bin"), false);
  });
});

it("has a shell to run a hook's line in, and words for it that no shell reads as its own", () => {
  expect(shells.length).toBeGreaterThan(0);
  for (const words of [NOT_INSTALLED, TOO_OLD]) expect(words).toMatch(/^[A-Za-z0-9 .,:()/-]+$/);
});
