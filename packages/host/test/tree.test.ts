import { describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { npmScript, npmTarget, program } from "../src/tree";
import { SH, windows } from "./shell";

// What npm writes on Windows for a tool installed with it, as it was for Codex.
const shim = (file: string) =>
  [
    "@ECHO off",
    "GOTO start",
    ":find_dp0",
    "SET dp0=%~dp0",
    "EXIT /b",
    ":start",
    "SETLOCAL",
    "CALL :find_dp0",
    "",
    'IF EXIST "%dp0%\\node.exe" (',
    '  SET "_prog=%dp0%\\node.exe"',
    ") ELSE (",
    '  SET "_prog=node"',
    "  SET PATHEXT=%PATHEXT:;.JS;=;%",
    ")",
    "",
    `endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${file}" %*`,
    "",
  ].join("\r\n");

describe("starting a command by its name", () => {
  it("finds a program by its name or its full path, and nothing for a name that is not there", () => {
    expect(program(SH)).toEqual([SH]);
    expect(program("git")![0]).toMatch(/git(\.exe)?$/i);
    expect(program("no-such-program-anywhere")).toBeNull();
    expect(program(join(tmpdir(), "no-such-file"))).toBeNull();
  });

  it("on Windows never starts a script, which a shell would run with the task's text as commands", () => {
    const dir = mkdtempSync(join(tmpdir(), "hypha-tree-"));
    writeFileSync(join(dir, "tool.cmd"), "@echo off\r\necho %*\r\n");
    writeFileSync(join(dir, "tool.ps1"), "echo $args\n");
    expect(program(join(dir, "tool.cmd"), "", "win32")).toBeNull();
    expect(program(join(dir, "tool.ps1"), "", "win32")).toBeNull();
    expect(npmScript(join(dir, "missing.cmd"))).toBeNull();
  });

  it("reads from npm's script for a tool the file it starts Node on, and nothing from any other script", () => {
    expect(npmTarget(shim("node_modules\\@openai\\codex\\bin\\codex.js"))).toBe(
      "node_modules\\@openai\\codex\\bin\\codex.js",
    );
    expect(npmTarget("@echo off\r\necho %*\r\n")).toBeNull();
    // Only a file under the script's own folder, named whole: nothing a variable could turn elsewhere.
    expect(npmTarget('"%_prog%"  "%dp0%\\%OTHER%\\tool.js" %*')).toBeNull();
    expect(npmTarget('"%_prog%"  "C:\\elsewhere\\tool.js" %*')).toBeNull();
  });

  it.skipIf(!windows)("on Windows starts what npm's script for a tool starts: Node, on the tool's own file", () => {
    const dir = mkdtempSync(join(tmpdir(), "hypha-tree-")),
      file = join("node_modules", "@openai", "codex", "bin", "codex.js");
    mkdirSync(join(dir, "nodes"));
    writeFileSync(join(dir, "nodes", "node.exe"), "");
    writeFileSync(join(dir, "codex.cmd"), shim(file));
    // The tool's file is not there: nothing to start.
    expect(npmScript(join(dir, "codex.cmd"), join(dir, "nodes"))).toBeNull();
    mkdirSync(join(dir, "node_modules", "@openai", "codex", "bin"), { recursive: true });
    writeFileSync(join(dir, file), "");
    expect(npmScript(join(dir, "codex.cmd"), join(dir, "nodes"))).toEqual([
      join(dir, "nodes", "node.exe"),
      join(dir, file),
    ]);
    expect(program(join(dir, "codex.cmd"), join(dir, "nodes"))).toEqual([
      join(dir, "nodes", "node.exe"),
      join(dir, file),
    ]);
    // Node beside the script is the one npm's script would use.
    writeFileSync(join(dir, "node.exe"), "");
    expect(npmScript(join(dir, "codex.cmd"), "")).toEqual([join(dir, "node.exe"), join(dir, file)]);
  });
});
