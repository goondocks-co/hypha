// Build the hub into the one file a host carries, so that `hypha-host hub install` and `hub update` need no
// checkout and no build on the operator's machine.
//   bun scripts/build-hub.ts [release]
// release: the release of the program that will carry it, which the hub then says it is. Left out: the
// repository's version, as for a hub deployed from a checkout.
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
const release =
  process.argv[2] ??
  (JSON.parse(readFileSync(join(hub, "..", "..", "package.json"), "utf8")) as { version: string }).version;
if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.]{1,20})?$/.test(release)) {
  console.error(`"${release}" is not a release.`);
  process.exit(2);
}
const out = mkdtempSync(join(tmpdir(), "hypha-hub-build-"));
try {
  // `bun x`, as the checks build it: the Wrangler of the lockfile, from this checkout.
  // The release goes into the code where the hub reads it (packages/hub/src/release.ts).
  const define = `HYPHA_HUB_RELEASE:${JSON.stringify(release)}`;
  const made = Bun.spawnSync(
    [process.execPath, "x", "wrangler", "deploy", "--dry-run", "--outdir", out, "--define", define],
    { cwd: hub, stdout: "pipe", stderr: "pipe", env: { ...process.env, WRANGLER_HIDE_BANNER: "true" } },
  );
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
