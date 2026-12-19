import { describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { npmProgram, npmScript, npmTarget, program, storedFolders, withFolders } from "../src/tree";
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

// And for a tool that is a program of its own, as it was for OpenCode 1.18.29.
const ownShim = (file: string) =>
  ["@ECHO off", "GOTO start", ":find_dp0", "SET dp0=%~dp0", "EXIT /b", ":start", "SETLOCAL", "CALL :find_dp0"]
    .concat(`"%dp0%\\${file}"   %*`, "")
    .join("\r\n");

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
  it("reads from npm's script for a tool the program of its own that it starts, and only from a line that is all of that", () => {
    expect(npmProgram(ownShim("node_modules\\opencode-ai\\bin\\opencode.exe"))).toBe(
      "node_modules\\opencode-ai\\bin\\opencode.exe",
    );
    // As npm writes it for a tool installed in a project: a path from the script's folder, up and down.
    expect(npmProgram(ownShim("..\\opencode-ai\\bin\\opencode.exe"))).toBe("..\\opencode-ai\\bin\\opencode.exe");
    // The script for a Node tool starts Node, not the file: that is the other reading's.
    expect(npmProgram(shim("node_modules\\tool\\tool.exe"))).toBeNull();
    expect(npmProgram("@echo off\r\necho %*\r\n")).toBeNull();
    expect(npmProgram('"%dp0%\\tool.cmd"   %*')).toBeNull();
    expect(npmProgram('"%dp0%\\%OTHER%\\tool.exe"   %*')).toBeNull();
    expect(npmProgram('"C:\\elsewhere\\tool.exe"   %*')).toBeNull();
    expect(npmProgram('del /q x & "%dp0%\\tool.exe"   %*')).toBeNull();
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

describe("the folders Windows has stored for finding programs", () => {
  const printed = (type: string, value: string) =>
    `\r\nHKEY_CURRENT_USER\\Environment\r\n    Path    ${type}    ${value}\r\n\r\n`;

  it("reads them from what the registry prints, with a setting's name turned to its value", () => {
    expect(
      storedFolders(printed("REG_EXPAND_SZ", "%SystemRoot%\\system32;C:\\Program Files\\GitHub CLI\\;;%NOBODY%\\bin"), {
        SYSTEMROOT: "C:\\WINDOWS",
      }),
    ).toEqual(["C:\\WINDOWS\\system32", "C:\\Program Files\\GitHub CLI\\", "%NOBODY%\\bin"]);
    expect(storedFolders(printed("REG_SZ", "C:\\one"), {})).toEqual(["C:\\one"]);
    // A setting that holds several folders is several.
    expect(storedFolders(printed("REG_EXPAND_SZ", "C:\\one;%Tools%"), { TOOLS: "C:\\two;C:\\three" })).toEqual([
      "C:\\one",
      "C:\\two",
      "C:\\three",
    ]);
    // No such value, or the query failed: nothing.
    expect(storedFolders("", {})).toEqual([]);
    expect(storedFolders("\r\nHKEY_CURRENT_USER\\Environment\r\n    TEMP    REG_SZ    C:\\t\r\n", {})).toEqual([]);
  });

  it("adds after a host's own folders only the ones it was not given, however they are written", () => {
    expect(
      withFolders("C:\\WINDOWS\\system32;C:\\Tools\\", [
        "c:\\windows\\System32\\",
        "C:\\Program Files\\GitHub CLI\\",
        "C:\\tools",
        "C:\\Program Files\\GitHub CLI",
      ]),
    ).toEqual({
      path: "C:\\WINDOWS\\system32;C:\\Tools\\;C:\\Program Files\\GitHub CLI\\",
      added: ["C:\\Program Files\\GitHub CLI\\"],
    });
    expect(withFolders("C:\\a", [])).toEqual({ path: "C:\\a", added: [] });
    expect(withFolders("", ["C:\\a"])).toEqual({ path: "C:\\a", added: ["C:\\a"] });
  });
});
