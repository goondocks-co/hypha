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

  // As Claude Code's own installer leaves it since 2.1.347: the name links to a version, and the version is
  // itself a link into the application it came in. With the folder of the second link shut, the name led nowhere.
  it("opens the folder of each link between a name and its program, and the application the program is in", () => {
    const h = home(),
      versions = join(h, ".local/share/claude/versions"),
      app = join(versions, "bundles/2.0.0@abc/claude.app");
    file(join(app, "Contents/MacOS/claude"));
    link(join(app, "Contents/MacOS/claude"), join(versions, "2.0.0"));
    link(join(versions, "2.0.0"), join(h, ".local/bin/claude"));
    expect(programs(join(h, ".local/bin"), h, ["claude"])).toEqual([join(h, ".local/bin"), versions]);
    // An application elsewhere is opened whole, not only the folder its program is in.
    file(join(h, "Applications/Tool.app/Contents/MacOS/tool"));
    file(join(h, "Applications/Tool.app/Contents/Resources/data"));
    link(join(h, "Applications/Tool.app/Contents/MacOS/tool"), join(h, "bin/tool"));
    expect(programs(join(h, "bin"), h, ["tool"])).toEqual([join(h, "bin"), join(h, "Applications/Tool.app")]);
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
