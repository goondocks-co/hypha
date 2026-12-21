// Build the hub into the one file a host carries, so that `hypha-host hub install` and `hub update` need no
// checkout and no build on the operator's machine.
//   bun scripts/build-hub.ts
// Writes packages/hub/dist/hub.bundle: the Worker as Wrangler builds it for a deploy, under one first line, a
// comment that names its release, the Wrangler that built it and the Node that Wrangler needs. The host deploys the file
// as it is, with that same Wrangler. Run `bun install --frozen-lockfile` first.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const hub = join(import.meta.dir, "..", "packages", "hub");
const wrangler = dirname(Bun.resolveSync("wrangler/package.json", hub));
const { version, engines } = JSON.parse(readFileSync(join(wrangler, "package.json"), "utf8")) as {
  version: string;
  engines?: { node?: string };
};
// The release the hub will say it is: the repository's, as the hub itself reads it.
const { version: release } = JSON.parse(readFileSync(join(hub, "..", "..", "package.json"), "utf8")) as {
  version: string;
};
const out = mkdtempSync(join(tmpdir(), "hypha-hub-build-"));
try {
  // `bun x`, as the checks build it: the Wrangler of the lockfile, from this checkout.
  const made = Bun.spawnSync([process.execPath, "x", "wrangler", "deploy", "--dry-run", "--outdir", out], {
    cwd: hub,
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, WRANGLER_HIDE_BANNER: "true" },
  });
  if (made.exitCode !== 0) {
    console.error(made.stdout.toString() + made.stderr.toString());
    console.error("The hub could not be built.");
    process.exit(1);
  }
  mkdirSync(join(hub, "dist"), { recursive: true });
  writeFileSync(
    join(hub, "dist", "hub.bundle"),
    `// hypha-hub ${JSON.stringify({ release, wrangler: version, node: engines?.node ?? "" })}\n` +
      readFileSync(join(out, "index.js"), "utf8"),
  );
} finally {
  rmSync(out, { recursive: true, force: true });
}
