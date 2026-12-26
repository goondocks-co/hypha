import { describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { programs } from "../src/reads";
import { windows } from "./shell";

const home = () => realpathSync(mkdtempSync(join(tmpdir(), "hypha-reads-")));
const file = (path: string) => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, "");
};
/** A name on PATH that is a link to where the program was installed, as package managers leave it. */
const link = (target: string, at: string) => {
  mkdirSync(join(at, ".."), { recursive: true });
  symlinkSync(target, at);
};

// Links need a privilege on Windows that a test run does not have, and no task is confined there.
describe.skipIf(windows)("what a confined lead may read of the programs it runs", () => {
  // As npm installs Codex: the name on PATH links to a script in the package's `bin`, and the program it
  // starts is a second package inside the first. Opening `bin` alone left the lead unable to start.
  it("opens the whole install tree of a program installed with a package manager", () => {
    const h = home(),
      tree = join(h, ".npm-global/lib/node_modules");
    file(join(tree, "@openai/codex/bin/codex.js"));
    file(join(tree, "@openai/codex/node_modules/@openai/codex-linux-arm64/vendor/bin/codex"));
    link(join(tree, "@openai/codex/bin/codex.js"), join(h, ".npm-global/bin/codex"));
    expect(programs(join(h, ".npm-global/bin"), h, ["codex"])).toEqual([join(h, ".npm-global/bin"), tree]);
  });

  it("opens no more than the links' own folders and the application: nothing above them, and never the home folder", () => {
    // The version's link and the application it leads to in folders side by side, with other things above both.
    const h = home(),
      top = join(h, ".local/share/claude"),
      app = join(top, "bundles/2.0.0@abc/claude.app");
    file(join(top, "other-things/kept"));
    file(join(app, "Contents/MacOS/claude"));
    link(join(app, "Contents/MacOS/claude"), join(top, "versions/2.0.0"));
    link(join(top, "versions/2.0.0"), join(h, ".local/bin/claude"));
    expect(programs(join(h, ".local/bin"), h, ["claude"])).toEqual([join(h, ".local/bin"), join(top, "versions"), app]);
    // A link in the chain that sits in the home folder itself opens nothing there.
    file(join(h, "opt/tool/tool"));
    link(join(h, "opt/tool/tool"), join(h, "tool-current"));
    link(join(h, "tool-current"), join(h, "bin/tool"));
    expect(programs(join(h, "bin"), h, ["tool"])).toEqual([join(h, "bin"), join(h, "opt/tool")]);
  });
});
