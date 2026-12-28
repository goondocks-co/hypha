// Build the hub into the one file a host carries, so that `hypha-host hub install` and `hub update` need no
// checkout and no build on the operator's machine.
//   bun scripts/build-hub.ts [release]
// release: the release of the program that will carry it, which the hub then says it is. Left out: the
// repository's version, as for a hub deployed from a checkout.
// Writes packages/hub/dist/hub.bundle: the Worker as Wrangler builds it for a deploy, under one first line, a
// comment that names its release, the Wrangler that built it and the Node that Wrangler needs. The host deploys the file
// as it is, with that same Wrangler. Run `bun install --frozen-lockfile` first.
// The adjacent hub.json describes those exact bytes for the release signer.
import { manifest, releasePattern, requireSingleModule } from "./hub-manifest";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";

const hub = join(import.meta.dir, "..", "packages", "hub");
const wrangler = dirname(Bun.resolveSync("wrangler/package.json", hub));
const { version, engines } = JSON.parse(readFileSync(join(wrangler, "package.json"), "utf8")) as {
  version: string;
  engines?: { node?: string };
};
const release =
  process.argv[2] ??
  (JSON.parse(readFileSync(join(hub, "..", "..", "package.json"), "utf8")) as { version: string }).version;
if (!releasePattern.test(release)) {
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
  requireSingleModule(readdirSync(out));
  mkdirSync(join(hub, "dist"), { recursive: true });
  const bundle = Buffer.from(
    `// hypha-hub ${JSON.stringify({ release, wrangler: version, node: engines?.node ?? "" })}\n` +
      readFileSync(join(out, "index.js"), "utf8"),
  );
  const config = Bun.JSONC.parse(readFileSync(join(hub, "wrangler.jsonc"), "utf8"));
  const metadata = manifest(config, release, bundle);
  // The commands and the installer deploy from a configuration of their own. What the hub is made of must be the same in
  // both: a part left out there is taken away from every hub they touch.
  const { $schema: _, main: __, vars: ___, ...parts } = config as Record<string, unknown>;
  const { main, no_bundle, find_additional_modules, ...carried } = JSON.parse(
    readFileSync(join(hub, "..", "..", "deploy", "hub", "wrangler.json"), "utf8"),
  ) as Record<string, unknown>;
  if (!isDeepStrictEqual(carried, parts)) {
    console.error("deploy/hub/wrangler.json does not have the parts of packages/hub/wrangler.jsonc.");
    process.exit(1);
  }
  writeFileSync(join(hub, "dist", "hub.bundle"), bundle);
  writeFileSync(join(hub, "dist", "hub.json"), JSON.stringify(metadata) + "\n");
} finally {
  rmSync(out, { recursive: true, force: true });
}
