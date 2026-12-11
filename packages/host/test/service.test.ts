import { describe, expect, it } from "bun:test";
import { LABEL, stepFailure, unit } from "../src/service";

const want = {
  home: "/home/owner",
  uid: 501,
  program: ["/opt/bun dir/bun", "/opt/hypha/main.ts", "run"],
  env: { PATH: "/usr/bin:/home/owner/.local/bin", HYPHA_HOME: "/home/owner/a&b <c>" },
  log: "/home/owner/.local/state/hypha/host.log",
};

describe("keeping a host going", () => {
  it("on macOS: a launch agent of the owner's own, started at sign-in and again if it stops", () => {
    const u = unit({ ...want, platform: "darwin" })!;
    expect(u.path).toBe(`/home/owner/Library/LaunchAgents/${LABEL}.plist`);
    expect(u.text).toContain(
      "<string>/opt/bun dir/bun</string>\n    <string>/opt/hypha/main.ts</string>\n    <string>run</string>",
    );
    expect(u.text).toContain("<key>HYPHA_HOME</key><string>/home/owner/a&amp;b &lt;c&gt;</string>");
    expect(u.text).toContain("<key>HYPHA_SERVICE</key><string>1</string>");
    expect(u.text).toContain("<key>KeepAlive</key><true/>");
    expect(u.start.at(-1)!.run).toEqual(["launchctl", "bootstrap", "gui/501", u.path]);
    // Installed over a host that is running: the start is tried until the old one has gone.
    expect(u.start.at(-1)!.tries).toBeGreaterThan(30);
    expect(u.stop[0]!.run).toEqual(["launchctl", "bootout", `gui/501/${LABEL}`]);
  });

  it("on Linux: a unit of the owner's own systemd, with what systemd would read as its own made plain", () => {
    const u = unit({ ...want, platform: "linux", env: { ...want.env, ODD: 'a "b" 100% $HOME' } })!;
    expect(u.path).toBe(`/home/owner/.config/systemd/user/${LABEL}.service`);
    expect(u.text).toContain('ExecStart="/opt/bun dir/bun" "/opt/hypha/main.ts" "run"');
    expect(u.text).toContain('Environment="ODD=a \\"b\\" 100%% $$HOME"');
    expect(u.text).toContain("Restart=always");
    expect(u.text).toContain("StandardOutput=append:/home/owner/.local/state/hypha/host.log");
    expect(u.start.map((s) => s.run[2])).toEqual(["daemon-reload", "enable", "restart"]);
    expect(u.note).toContain("enable-linger");
  });

  it.each(["darwin", "linux"])("on %s, uninstall requires confirmation when stopping fails", (platform) => {
    const stop = unit({ ...want, platform })!.stop[0]!;
    const result = (exitCode: number, stdout = "", stderr = "") => ({
      exitCode,
      stdout: Buffer.from(stdout),
      stderr: Buffer.from(stderr),
    });
    const denied = result(1, "", "permission denied");
    expect(stepFailure(stop, denied, () => denied)).toBe("permission denied");
    expect(stepFailure(stop, denied, () => result(0, "loaded"))).toBe("permission denied");
    const absent =
      platform === "darwin"
        ? result(1, "", `Bad request.\nCould not find service "${LABEL}" in domain for user gui: 501\n`)
        : result(0, "not-found\n");
    expect(stepFailure(stop, denied, () => absent)).toBeNull();
    expect(
      stepFailure(stop, result(0), () => {
        throw new Error("should not probe");
      }),
    ).toBeNull();
  });

  it("refuses a setting that would break out of its line, and says so where it has no way", () => {
    expect(() => unit({ ...want, platform: "linux", env: { PATH: "/usr/bin\nExecStartPre=/bin/evil" } })).toThrow();
    expect(unit({ ...want, platform: "win32" })).toBeNull();
  });
});
