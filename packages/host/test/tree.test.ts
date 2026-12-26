import { describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { npmScript, program } from "../src/tree";
import { windows } from "./shell";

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

// And for a tool that is a program of its own, as it was for OpenCode 1.18.29.
const ownShim = (file: string) =>
  ["@ECHO off", "GOTO start", ":find_dp0", "SET dp0=%~dp0", "EXIT /b", ":start", "SETLOCAL", "CALL :find_dp0"]
    .concat(`"%dp0%\\${file}"   %*`, "")
    .join("\r\n");

describe("starting a command by its name", () => {
  it("on Windows never starts a script, which a shell would run with the task's text as commands", () => {
    const dir = mkdtempSync(join(tmpdir(), "hypha-tree-"));
    writeFileSync(join(dir, "tool.cmd"), "@echo off\r\necho %*\r\n");
    writeFileSync(join(dir, "tool.ps1"), "echo $args\n");
    expect(program(join(dir, "tool.cmd"), "", "win32")).toBeNull();
    expect(program(join(dir, "tool.ps1"), "", "win32")).toBeNull();
    expect(npmScript(join(dir, "missing.cmd"))).toBeNull();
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
  it.skipIf(!windows)("on Windows starts the program of its own that npm's script for a tool starts", () => {
    const dir = mkdtempSync(join(tmpdir(), "hypha-tree-")),
      file = join("node_modules", "opencode-ai", "bin", "opencode.exe");
    writeFileSync(join(dir, "opencode.cmd"), ownShim(file));
    // The program is not there: nothing to start.
    expect(npmScript(join(dir, "opencode.cmd"), "")).toBeNull();
    mkdirSync(join(dir, "node_modules", "opencode-ai", "bin"), { recursive: true });
    writeFileSync(join(dir, file), "");
    expect(npmScript(join(dir, "opencode.cmd"), "")).toEqual([join(dir, file)]);
    expect(program(join(dir, "opencode.cmd"), "")).toEqual([join(dir, file)]);
  });
});
