import { expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { version } from "../../../package.json";
import manifest from "../.claude-plugin/plugin.json";
import { PROTOCOL_VERSION } from "../../protocol/src/index";

it("publishes the root package version in the plugin manifest", () => {
  expect(manifest.version).toBe(version);
});

// The scripts are installed without the rest of the repository, so they cannot read the number from the
// protocol package. This is what keeps the copy in lib.sh from drifting.
it("speaks the protocol the hub does", () => {
  const said = /^HYPHA_PROTOCOL=(\d+)$/m.exec(readFileSync(join(import.meta.dir, "../scripts/lib.sh"), "utf8"));
  expect(Number(said?.[1])).toBe(PROTOCOL_VERSION);
});
