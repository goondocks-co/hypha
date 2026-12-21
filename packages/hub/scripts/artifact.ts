/// <reference path="./bundle.d.ts" />
// Bun entry point for programs that distribute the built hub. Worker code never loads the build tools.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
export { default as base } from "../../../deploy/hub/wrangler.json";

const hubDir = join(import.meta.dir, "..");

/** What the built hub's first line says of it: its release, the Wrangler that built it, the Node that Wrangler needs. */
export function madeBy(bundle: string): { release: string; wrangler: string; node: string } | null {
  const m = /^\/\/ hypha-hub (\{.*\})\n/.exec(bundle);
  try {
    const d = m && (JSON.parse(m[1]!) as Record<string, unknown>);
    return d && typeof d.release === "string" && typeof d.wrangler === "string" && typeof d.node === "string"
      ? { release: d.release, wrangler: d.wrangler, node: d.node }
      : null;
  } catch {
    return null;
  }
}

/** The hub's built code and what built it. In a release it is in the program; from a checkout it is built now. */
export async function built(
  compiled: boolean,
): Promise<{ bundle: string; release: string; wrangler: string; node: string }> {
  let bundle: string;
  if (compiled)
    bundle = ((await import("../dist/hub.bundle", { with: { type: "text" } })) as { default: string }).default;
  else {
    const made = Bun.spawnSync([process.execPath, join(hubDir, "..", "..", "scripts", "build-hub.ts")], {
      stdout: "inherit",
      stderr: "inherit",
    });
    if (made.exitCode !== 0) throw new Error("the hub could not be built from this checkout");
    bundle = readFileSync(join(hubDir, "dist", "hub.bundle"), "utf8");
  }
  const by = madeBy(bundle);
  if (!by) throw new Error("its copy of the hub does not say what built it");
  return { bundle, ...by };
}

export function checkoutWrangler() {
  return join(dirname(Bun.resolveSync("wrangler/package.json", hubDir)), "bin", "wrangler.js");
}
