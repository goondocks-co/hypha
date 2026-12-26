// How a waiting session on Windows tells that the program it runs was replaced.
import { expect, it } from "bun:test";
import { statSync } from "node:fs";
import { join } from "node:path";
import { fileAt } from "../src/session/alive";

it("tells two files apart whose numbers are the same once rounded, as Windows gives them", () => {
  // Two that stood side by side on a Windows 11. Copies of one program have the same size and time as well.
  const stat = (ino: bigint) =>
    ((_: string, how?: { bigint?: boolean }) =>
      how?.bigint
        ? { ino, size: 9n, mtimeNs: 5_000_000n, mtimeMs: 5n }
        : { ino: Number(ino), size: 9, mtimeMs: 5 }) as unknown as typeof statSync;
  const [one, other] = [15762598696012876n, 15762598696012877n] as const;
  expect(Number(one)).toBe(Number(other));
  expect(fileAt("x", stat(one))).not.toBe(fileAt("x", stat(other)));
  expect(fileAt("x", stat(one))).toBe(fileAt("x", stat(one)));
  expect(fileAt(join(import.meta.dir, "no-such-file"))).toBeNull();
});
