import { readFileSync } from "node:fs";
import { join } from "node:path";
import { manifest } from "./hub-manifest";

const hub = join(import.meta.dir, "..", "packages", "hub");
const bytes = readFileSync(join(hub, "dist", "hub.bundle"));
const config = Bun.JSONC.parse(readFileSync(join(hub, "wrangler.jsonc"), "utf8"));
const metadata = manifest(config, process.argv[2]!, bytes);
if (
  metadata.sha256 !== process.argv[3] ||
  JSON.stringify(metadata) + "\n" !== readFileSync(join(hub, "dist", "hub.json"), "utf8")
) {
  throw new Error("The hub does not match the release build.");
}
