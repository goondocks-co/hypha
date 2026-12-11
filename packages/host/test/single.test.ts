import { afterEach, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { other } from "../src/single";

const dirs: string[] = [];
const dir = () => dirs[dirs.push(mkdtempSync(join(tmpdir(), "hypha-single-"))) - 1]!;
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
const written = (d: string) => readFileSync(join(d, "host.pid"), "utf8");

it("the first host in a folder writes itself down", () => {
  const d = dir();
  expect(other(d, 41, () => "")).toBeNull();
  expect(written(d)).toBe("41\n");
});

it("a second host is told which process is the first, and does not take its place", () => {
  const d = dir();
  other(d, 41, () => "");
  expect(other(d, 42, (pid) => (pid === 41 ? "bun /somewhere/packages/host/src/main.ts run" : ""))).toBe(41);
  expect(written(d)).toBe("41\n");
});

it("a host that is gone does not hold the folder, even when its number is another program's now", () => {
  const d = dir();
  other(d, 41, () => "");
  expect(other(d, 42, () => "")).toBeNull();
  expect(written(d)).toBe("42\n");
  expect(other(d, 43, () => "/usr/bin/vim notes.txt")).toBeNull();
  expect(written(d)).toBe("43\n");
});

it("a host started again under the same number goes on, and nonsense in the file is ignored", () => {
  const d = dir();
  other(d, 41, () => "bun main.ts run");
  expect(other(d, 41, () => "bun main.ts run")).toBeNull();
  writeFileSync(join(d, "host.pid"), "not a number\n");
  expect(other(d, 44, () => "bun main.ts run")).toBeNull();
  expect(written(d)).toBe("44\n");
});
