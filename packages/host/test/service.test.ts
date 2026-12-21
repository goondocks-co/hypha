import { describe, expect, it } from "bun:test";
import { LABEL, kept, startsSoon, stepFailure, unit } from "../src/service";

const want = {
  home: "/home/owner",
  uid: 501,
  program: ["/opt/bun dir/bun", "/opt/hypha/main.ts", "run"],
  env: { PATH: "/usr/bin:/home/owner/.local/bin", HYPHA_HOME: "/home/owner/a&b <c>" },
  log: "/home/owner/.local/state/hypha/host.log",
};

describe("what a host kept going is given from the shell it was installed in", () => {
  const shell = {
    PATH: "/usr/bin",
    LANG: "en_GB.UTF-8",
    HYPHA_HOME: "/home/owner/.config/hypha",
    HTTPS_PROXY: "http://proxy.example.test:3128",
    http_proxy: "http://proxy.example.test:3128",
    NO_PROXY: "localhost,.example.test",
    SSL_CERT_FILE: "/etc/ssl/example-ca.pem",
    NODE_EXTRA_CA_CERTS: "/etc/ssl/example-ca.pem",
    GIT_SSH_COMMAND: "ssh -i /home/owner/.ssh/work",
    SSH_AUTH_SOCK: "/run/user/1000/ssh-agent.socket",
    EDITOR: "vi",
    MADE_UP_TOKEN: "not-for-the-unit",
    HYPHA_STATE: "",
  };
  const { SSH_AUTH_SOCK, EDITOR, MADE_UP_TOKEN, HYPHA_STATE, ...common } = shell;

  it("the way out of a network that has only a proxy, its certificates, and nothing it was not asked to keep", () => {
    expect(kept("darwin", shell)).toEqual(common);
    expect(kept("win32", shell)).toEqual(common);
  });

  it("on Linux the owner's ssh agent too, which macOS gives a host itself", () => {
    expect(kept("linux", shell)).toEqual({ ...common, SSH_AUTH_SOCK });
  });

  it("on Windows, where a name is the same in either case, each once", () => {
    // As Windows gives them: asked for in either case, the one value.
    const env = { HTTPS_PROXY: "http://proxy.example.test:3128", https_proxy: "http://proxy.example.test:3128" };
    expect(kept("win32", env)).toEqual({ HTTPS_PROXY: "http://proxy.example.test:3128" });
    expect(Object.keys(kept("linux", env))).toEqual(["HTTPS_PROXY", "https_proxy"]);
  });

  it("is written into the unit", () => {
    const u = unit({ ...want, platform: "linux", env: kept("linux", shell) })!;
    expect(u.text).toContain('Environment="HTTPS_PROXY=http://proxy.example.test:3128"');
    expect(u.text).toContain('Environment="SSH_AUTH_SOCK=/run/user/1000/ssh-agent.socket"');
    expect(u.text).not.toContain("MADE_UP_TOKEN");
  });
});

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
    expect(unit({ ...want, platform: "freebsd" })).toBeNull();
  });

  it("on Windows: a task of the owner's own, started at sign-in with no window and no administrator", () => {
    const state = "C:\\Users\\Pat Example\\.local\\state\\hypha";
    const u = unit({
      platform: "win32",
      home: "C:\\Users\\Pat Example",
      uid: -1,
      user: "S-1-5-21-1-2-3-1001",
      program: ["C:\\Users\\Pat Example\\.local\\bin\\hypha-host.exe", "run"],
      env: { PATH: "C:\\Windows;C:\\100% <odd> & co", HYPHA_HOME: "D:\\hypha" },
      log: `${state}\\host.log`,
    })!;
    expect(u.path).toBe(`${state}\\${LABEL}.xml`);
    expect(u.encoding).toBe("utf16le");
    expect(u.text).toContain("<UserId>S-1-5-21-1-2-3-1001</UserId>");
    expect(u.text).toContain("<LogonType>InteractiveToken</LogonType>");
    expect(u.text).toContain("<RunLevel>LeastPrivilege</RunLevel>");
    expect(u.text).toContain("<Command>conhost.exe</Command>");
    expect(u.text).toContain(`<Arguments>--headless cmd.exe /d /s /c ""${state}\\${LABEL}.cmd""</Arguments>`);
    // The script holds the settings and where the lines go; a percent sign is made plain, as a script needs.
    expect(u.also!.path).toBe(`${state}\\${LABEL}.cmd`);
    const lines = u.also!.text.split("\r\n");
    expect(lines).toContain('set "PATH=C:\\Windows;C:\\100%% <odd> & co"');
    expect(lines).toContain('set "HYPHA_HOME=D:\\hypha"');
    expect(lines).toContain('set "HYPHA_SERVICE=1"');
    expect(lines).toContain(`"C:\\Users\\Pat Example\\.local\\bin\\hypha-host.exe" "run" >> "${state}\\host.log" 2>&1`);
    // Started at sign-in, and again within five minutes of stopping: a start while it runs does nothing.
    expect(u.text).toContain("<LogonTrigger>");
    expect(u.text).toContain("<Interval>PT5M</Interval>");
    expect(u.text).toContain("<MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>");
    expect(u.start.map((s) => s.run[1])).toEqual(["/End", "/Create", "/Run"]);
    expect(u.stop.map((s) => s.run[1])).toEqual(["/End", "/Delete"]);
    expect(u.note).toContain("Windows has no sandbox Hypha can use.");
    // Task Scheduler says a task is absent in the reader's language, so only that the question failed is read.
    const result = (exitCode: number) => ({ exitCode, stdout: Buffer.from(""), stderr: Buffer.from("") });
    expect(stepFailure(u.stop[1]!, result(1), () => result(1))).toBeNull();
    expect(stepFailure(u.stop[1]!, result(1), () => result(0))).toBe("exit 1");
  });

  it("on Windows: refuses a setting a script would read as its own, and needs to know who is signed in", () => {
    const w = { ...want, platform: "win32", user: "S-1-5-21-1-2-3-1001", log: "C:\\state\\host.log" };
    expect(() => unit({ ...w, env: { PATH: 'C:\\a" & calc & "' } })).toThrow("quotation mark");
    expect(() => unit({ ...w, user: "" })).toThrow("who is signed in");
  });
});

// The task's trigger and this are one fact said twice: Task Scheduler starts a stopped host on every fifth
// minute of the clock, and a host that stops by itself to move to a newer program does so just before one.
it("knows the seconds before Task Scheduler next starts a stopped host on Windows", () => {
  const windows = unit({ ...want, platform: "win32", user: "S-1-5-21-1" })!;
  expect(windows.text).toContain("<StartBoundary>2020-01-01T00:00:00</StartBoundary>");
  expect(windows.text).toContain("<Interval>PT5M</Interval>");
  const five = Date.UTC(2026, 5, 1, 12, 35, 0);
  for (const before of [3, 5, 8, 11]) expect(startsSoon(five - before * 1000)).toBe(true);
  // Not so near that stopping could still be under way when the minute comes, and not minutes ahead of it.
  for (const before of [0, 1, 2.9, 11.1, 60, 150, 299]) expect(startsSoon(five - before * 1000)).toBe(false);
  // A look every two seconds falls inside it at least three times.
  let inside = 0;
  for (let t = five - 300_000 + 700; t < five; t += 2000) if (startsSoon(t)) inside++;
  expect(inside).toBeGreaterThanOrEqual(3);
});
