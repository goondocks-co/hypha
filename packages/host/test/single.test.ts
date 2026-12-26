import { afterEach, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { other } from "../src/single";

const dirs: string[] = [];
const dir = () => dirs[dirs.push(mkdtempSync(join(tmpdir(), "hypha-single-"))) - 1]!;
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
const written = (d: string) => readFileSync(join(d, "host.pid"), "utf8");

it("a second host does not take the first one's place while that one is there", () => {
  const d = dir();
  other(d, 41, () => "");
  expect(other(d, 42, (pid) => (pid === 41 ? "bun /somewhere/packages/host/src/main.ts run" : ""))).toBe(41);
  expect(written(d)).toBe("41\n");
  // One that is gone does not hold the folder, even when its number is another program's now.
  expect(other(d, 42, () => "")).toBeNull();
  expect(written(d)).toBe("42\n");
  expect(other(d, 43, () => "/usr/bin/vim notes.txt")).toBeNull();
  expect(written(d)).toBe("43\n");
});
