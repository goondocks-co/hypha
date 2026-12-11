import { expect, it } from "bun:test";
import { version } from "../../../package.json";
import manifest from "../.claude-plugin/plugin.json";

it("publishes the root package version in the plugin manifest", () => {
  expect(manifest.version).toBe(version);
});
