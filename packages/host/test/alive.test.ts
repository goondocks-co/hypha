// What the waiter of a session on Windows makes of a machine too busy to answer at once. A stand-in for
// PowerShell answers here, so that it can be tried on any system with a shell.
import { expect, it } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileAt } from "../src/session/alive";

it.skipIf(process.platform === "win32")("asks Windows again when the first answer did not come", () => {
  const dir = mkdtempSync(join(tmpdir(), "hypha-alive-")),
    asked = join(dir, "asked");
  // The first two times it says nothing, as one that was ended for being slow.
  writeFileSync(
    join(dir, "powershell"),
    `#!/bin/sh\necho x >> "${asked}"\n[ "$(wc -l < "${asked}")" -lt 3 ] || echo "$HOOK_PARENT 1 1 harness.exe"\n`,
  );
  chmodSync(join(dir, "powershell"), 0o755);
  const hook = `import { session } from ${JSON.stringify(join(import.meta.dir, "../src/session/alive.ts"))};
    session((pid) => { console.log(pid); process.exit(0); }, "win32", 10);
    setTimeout(() => process.exit(1), 5000);`;
  try {
    const p = Bun.spawnSync([process.execPath, "-e", hook], {
      env: { ...process.env, PATH: dir + delimiter + process.env.PATH, HOOK_PARENT: String(process.pid) },
    });
    expect(p.stdout.toString().trim()).toBe(String(process.pid));
    expect(readFileSync(asked, "utf8").trim().split("\n")).toHaveLength(3);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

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
