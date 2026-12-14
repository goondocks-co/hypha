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
  it("opens the folders on PATH that are under the home folder, and no others", () => {
    const h = home();
    mkdirSync(join(h, "bin"));
    expect(programs(["/usr/bin", join(h, "bin"), join(h, "gone")].join(":"), h, [])).toEqual([join(h, "bin")]);
  });

  it("opens the folder a linked program was installed to", () => {
    const h = home();
    file(join(h, "tools/thing/thing"));
    link(join(h, "tools/thing/thing"), join(h, "bin/thing"));
    expect(programs(join(h, "bin"), h, ["thing"])).toEqual([join(h, "bin"), join(h, "tools/thing")]);
  });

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

  // As Bun installs it: the second package lies beside the first, not inside it.
  it("opens the tree when the program's other package lies beside it", () => {
    const h = home(),
      tree = join(h, ".bun/install/global/node_modules");
    file(join(tree, "@openai/codex/bin/codex.js"));
    file(join(tree, "@openai/codex-linux-arm64/vendor/bin/codex"));
    link(join(tree, "@openai/codex/bin/codex.js"), join(h, ".bun/bin/codex"));
    expect(programs(join(h, ".bun/bin"), h, ["codex"])).toEqual([join(h, ".bun/bin"), tree]);
  });

  it("never opens the home folder itself", () => {
    const h = home();
    file(join(h, "thing"));
    file(join(h, "node_modules/pkg/bin/tool"));
    link(join(h, "thing"), join(h, "bin/thing"));
    link(join(h, "node_modules/pkg/bin/tool"), join(h, "bin/tool"));
    expect(programs([h, join(h, "bin")].join(":"), h, ["thing", "tool"])).toEqual([
      join(h, "bin"),
      join(h, "node_modules"),
    ]);
  });
});
