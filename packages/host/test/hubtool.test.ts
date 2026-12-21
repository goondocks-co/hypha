// `hypha-host hub`: what it tells Wrangler, what it writes down, and what it refuses. Cloudflare, the keyboard
// and the hub's answer are stood in for; the folder it deploys from and the record it keeps are real files.
import { describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import own from "../../hub/wrangler.jsonc";
import { config, deployed, hub, madeBy, nodeIsEnough, readRecord, slackManifest, type World } from "../src/hubtool";

const ONE = "a".repeat(32),
  TWO = "b".repeat(32),
  V1 = "11111111-1111-4111-8111-111111111111",
  V2 = "22222222-2222-4222-8222-222222222222";

/** A world with a Cloudflare of two accounts, in which a deploy answers as Wrangler does. */
function world(
  over: Partial<World> & {
    answers?: (string | null)[];
    there?: string | null;
    secrets?: string[];
    live?: string;
    /** The release the Worker already there was stamped with, by this command on another machine. */
    stamped?: string;
    /** The storage namespace the Worker is bound to, when it is not the one made for it. */
    bound?: string;
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "hypha-hubtool-"));
  const calls: { args: string[]; account?: string; input?: string }[] = [],
    said: string[] = [],
    asked: [string, boolean][] = [],
    answers = [...(over.answers ?? [])];
  const vars: Record<string, string> = {};
  // Each version keeps the plain values it was deployed with.
  const held: Record<string, Record<string, string>> = {};
  if (over.there && over.stamped) held[over.there] = { HYPHA_RELEASE: over.stamped };
  let serving = over.there ?? null,
    live = over.live;
  const w: World = {
    async wrangler(args, o) {
      calls.push({ args, ...o });
      const [a, b] = args;
      if (a === "whoami")
        return {
          code: 0,
          out: JSON.stringify({
            loggedIn: true,
            accounts: [
              { id: ONE, name: "Mine" },
              { id: TWO, name: "Work" },
            ],
          }),
        };
      if (a === "deployments" && b === "status")
        return serving
          ? { code: 0, out: JSON.stringify({ versions: [{ version_id: serving, percentage: 100 }] }) }
          : {
              code: 1,
              out: "✘ [ERROR] A request to the Cloudflare API failed.\n  This Worker does not exist on your account. [code: 10007]",
            };
      if (a === "deploy") {
        // As Cloudflare does with --keep-vars: what the file names is set, and the rest stays.
        Object.assign(
          vars,
          (JSON.parse(readFileSync(join(w.stage, "wrangler.json"), "utf8")) as { vars?: Record<string, string> }).vars,
        );
        serving = serving === V1 ? V2 : V1;
        live = w.release; // the hub then says the release it was given
        held[serving] = { ...vars };
        return {
          code: 0,
          out: `Uploaded x\n  https://hypha-hub.example.workers.dev\nCurrent Version ID: ${serving}\n`,
        };
      }
      if (a === "secret" && b === "list")
        return { code: 0, out: JSON.stringify((over.secrets ?? []).map((name) => ({ name, type: "secret_text" }))) };
      if (a === "secret" && b === "bulk") return { code: 0, out: "done" };
      // The hub's own answer lags a rollback for a moment: it still says the release that was replaced.
      if (a === "rollback") return ((serving = args[1]!), { code: 0, out: "rolled back" });
      if (a === "versions" && b === "view" && !serving)
        return { code: 1, out: "", err: "This Worker does not exist on your account. [code: 10007]" };
      if (a === "versions" && b === "view")
        return {
          code: 0,
          out: JSON.stringify({
            resources: {
              bindings: [
                { name: "OAUTH_KV", type: "kv_namespace", namespace_id: over.bound ?? "k1" },
                ...Object.entries(held[args[2]!] ?? {}).map(([name, text]) => ({ name, type: "plain_text", text })),
                ...(over.secrets ?? []).map((name) => ({ name, type: "secret_text" })),
              ],
            },
          }),
        };
      if (a === "delete") return ((serving = null), { code: 0, out: "Successfully deleted" });
      if (a === "kv" && args[2] === "list")
        return {
          code: 0,
          out: JSON.stringify([
            { id: "k1", title: "hypha-hub-oauth-kv" },
            { id: "k2", title: "another-oauth-kv" },
          ]),
        };
      if (a === "kv" && args[2] === "delete") return { code: 0, out: "deleted" };
      return { code: 1, out: "not stood in for" };
    },
    async ask(question, hidden = false) {
      asked.push([question, hidden]);
      return answers.length ? answers.shift()! : null;
    },
    say: (line) => void said.push(line),
    bundle: async () => '// hypha-hub {"wrangler":"4.173.1","node":">=22.19.0"}\nexport default {};\n',
    health: async () => (live ? { ok: true, release: live } : null),
    recordFile: join(dir, "home", "hub.json"),
    stage: join(dir, "stage"),
    release: "0.14.0",
    ...over,
  };
  return { w, calls, said, asked, dir, run: (...rest: string[]) => hub(rest, w) };
}

describe("the configuration a hub is deployed from", () => {
  it("is the hub's own, pointed at the built file and at the operator's account", () => {
    const c = config({ account: ONE, name: "team-hub" });
    expect(c).toMatchObject({
      name: "team-hub",
      account_id: ONE,
      main: "worker/index.js",
      no_bundle: true,
      find_additional_modules: false,
    });
    // Everything else is what the hub's own file says: its bindings, its storage classes, its flags.
    for (const key of [
      "compatibility_date",
      "compatibility_flags",
      "durable_objects",
      "kv_namespaces",
      "migrations",
      "observability",
      "triggers",
    ])
      expect(c[key]).toEqual((own as Record<string, unknown>)[key]);
    // Not its settings: the Worker keeps the ones it has, and a file that named the defaults would undo them.
    expect(c.vars).toBeUndefined();
    expect(config({ account: ONE, name: "h" }, { RETAIN_DAYS: "30" }).vars).toEqual({ RETAIN_DAYS: "30" });
    expect(c.routes).toBeUndefined();
    expect(c.$schema).toBeUndefined();
    expect(config({ account: ONE, name: "h", domain: "hypha.example.com" }).routes).toEqual([
      { pattern: "hypha.example.com", custom_domain: true },
    ]);
  });

  it("fills the Slack app's manifest with the hub's address, everywhere it is named", () => {
    const m = slackManifest("https://hypha.example.com");
    expect(m).not.toContain("YOUR-HUB-ADDRESS");
    const parsed = JSON.parse(m) as {
      oauth_config: { redirect_urls: string[] };
      settings: { event_subscriptions: { request_url: string } };
    };
    expect(parsed.oauth_config.redirect_urls).toEqual([
      "https://hypha.example.com/oauth/slack/callback",
      "https://hypha.example.com/pipeline/callback",
    ]);
    expect(parsed.settings.event_subscriptions.request_url).toBe("https://hypha.example.com/slack/events");
    // The first paste has no events: the hub cannot answer Slack's check of their address yet.
    const first = JSON.parse(slackManifest("https://hypha.example.com", true)) as { settings: Record<string, unknown> };
    expect(first.settings.event_subscriptions).toBeUndefined();
    expect(first.settings.interactivity).toEqual(JSON.parse(m).settings.interactivity);
  });

  it("reads what a deploy printed, what built the hub, and whether a Node is new enough", () => {
    expect(deployed(`x\n  https://a-b.c.workers.dev\nCurrent Version ID: ${V1}\n`)).toEqual({
      version: V1,
      url: "https://a-b.c.workers.dev",
    });
    expect(deployed("failed")).toEqual({ version: null, url: null });
    expect(madeBy('// hypha-hub {"release":"0.14.0","wrangler":"4.173.1","node":">=22.19.0"}\ncode')).toEqual({
      release: "0.14.0",
      wrangler: "4.173.1",
      node: ">=22.19.0",
    });
    expect(madeBy('// hypha-hub {"wrangler":"4.173.1"}\ncode')).toBeNull();
    expect(madeBy("code")).toBeNull();
    expect([
      nodeIsEnough("v22.19.0", ">=22.19.0"),
      nodeIsEnough("v26.1.0", ">=22.19.0"),
      nodeIsEnough("v22.18.9", ">=22.19.0"),
      nodeIsEnough("v20.0.0", "^22"),
    ]).toEqual([true, true, false, true]);
  });
});

describe("hypha-host hub install", () => {
  it("asks which account when the sign-in reaches two, says what it will make, and deploys only on a yes", async () => {
    const t = world({ answers: ["2", "y"] });
    expect(await t.run("install")).toBe(0);
    expect(t.asked.map(([q]) => q)).toEqual(["Which one is the hub for? (number) ", "Go on? (y/n) "]);
    expect(t.said.join("\n")).toContain("This creates a Worker named hypha-hub in Work");

    const deploy = t.calls.find((c) => c.args[0] === "deploy")!;
    expect(deploy.args).toEqual([
      "deploy",
      "--config",
      "wrangler.json",
      "--keep-vars",
      "--message",
      "Hypha hub 0.14.0",
    ]);
    expect(deploy.account).toBe(TWO);
    // The folder it deployed from holds the built file alone in its folder, and the configuration: nothing else.
    expect(readdirSync(t.w.stage).sort()).toEqual(["worker", "wrangler.json"]);
    expect(readdirSync(join(t.w.stage, "worker"))).toEqual(["index.js"]);
    expect(JSON.parse(readFileSync(join(t.w.stage, "wrangler.json"), "utf8"))).toMatchObject({
      name: "hypha-hub",
      account_id: TWO,
      no_bundle: true,
    });

    const r = readRecord(t.w.recordFile)!;
    expect(r).toMatchObject({
      account: TWO,
      name: "hypha-hub",
      url: "https://hypha-hub.example.workers.dev",
      release: "0.14.0",
      version: V1,
    });
    expect(r.previous).toBeUndefined();
    if (process.platform !== "win32") expect(statSync(t.w.recordFile).mode & 0o777).toBe(0o600);
    expect(t.said).toContain("https://hypha-hub.example.workers.dev is Hypha 0.14.0.");
    // No Slack values yet: it says what comes next.
    expect(t.said.join("\n")).toContain("hypha-host hub manifest");
  });

  it("does nothing on any other answer, with nobody to ask, or for an account the sign-in does not reach", async () => {
    const no = world({ answers: ["1", "n"] });
    expect(await no.run("install")).toBe(1);
    const nobody = world();
    expect(await nobody.run("install", "--account", ONE)).toBe(1);
    const elsewhere = world({ answers: ["y"] });
    expect(await elsewhere.run("install", "--account", "c".repeat(32))).toBe(2);
    const named = world({ answers: ["y"] });
    expect(await named.run("install", "--account", ONE, "--name", "Not A Name")).toBe(2);
    for (const t of [no, nobody, elsewhere, named]) {
      expect(t.calls.some((c) => c.args[0] === "deploy")).toBe(false);
      expect(existsSync(t.w.recordFile)).toBe(false);
    }
  });

  it("takes over a Worker that is already there, keeping the version it found to go back to", async () => {
    const t = world({
      there: V1,
      secrets: ["SLACK_SIGNING_SECRET", "SLACK_CLIENT_ID", "SLACK_CLIENT_SECRET", "SLACK_BOT_TOKEN"],
    });
    expect(await t.run("install", "--account", ONE, "--yes")).toBe(0);
    expect(t.said.join("\n")).toContain("A Worker named hypha-hub is already in Mine");
    expect(readRecord(t.w.recordFile)).toMatchObject({ version: V2, previous: V1 });
    expect(t.said.join("\n")).not.toContain("hypha-host hub manifest"); // it has its Slack values
  });

  it("says so when Wrangler is signed out, and when the deploy fails", async () => {
    const out = world();
    out.w.wrangler = async () => ({ code: 1, out: "You are not authenticated." });
    expect(await out.run("install", "--yes")).toBe(1);
    expect(out.said.join("\n")).toContain("hypha-host hub login");

    const fails = world();
    const real = fails.w.wrangler;
    fails.w.wrangler = async (args, o) =>
      args[0] === "deploy" ? { code: 1, out: "✘ [ERROR] A request to the Cloudflare API failed." } : real(args, o);
    expect(await fails.run("install", "--account", ONE, "--yes")).toBe(1);
    expect(fails.said.join("\n")).toContain("The deploy did not go through");
    expect(existsSync(fails.w.recordFile)).toBe(false);
  });
});

describe("hypha-host hub update, status and rollback", () => {
  const installed = async (over: Parameters<typeof world>[0] = {}) => {
    const t = world({ ...over });
    expect(await t.run("install", "--account", ONE, "--yes")).toBe(0);
    t.calls.length = t.said.length = 0;
    return t;
  };

  it("has nothing to do without a hub installed from this machine", async () => {
    const t = world();
    for (const what of ["update", "status", "rollback", "secrets", "manifest"]) expect(await t.run(what)).toBe(1);
    expect(t.calls).toEqual([]);
  });

  it("leaves a hub already on this release alone, and moves an older one, keeping what was serving", async () => {
    const t = await installed();
    expect(await t.run("update", "--yes")).toBe(0);
    expect(t.said.join("\n")).toContain("The hub hypha-hub already runs Hypha 0.14.0");
    expect(t.calls.some((c) => c.args[0] === "deploy")).toBe(false);

    t.w.release = "0.14.1";
    expect(await t.run("update", "--yes")).toBe(0);
    expect(t.calls.find((c) => c.args[0] === "deploy")!.args.at(-1)).toBe("Hypha hub 0.14.1");
    expect(readRecord(t.w.recordFile)).toMatchObject({ release: "0.14.1", version: V2, previous: V1 });
  });

  it("says which release the hub runs and whether this program is newer", async () => {
    const t = await installed();
    expect(await t.run("status")).toBe(0);
    expect(t.said.join("\n")).toContain("It runs Hypha 0.14.0.");
    expect(t.said.join("\n")).toContain("That is this program's release.");
    t.said.length = 0;
    t.w.release = "0.15.0";
    expect(await t.run("status")).toBe(0);
    expect(t.said.join("\n")).toContain("To move the hub to it: hypha-host hub update");
  });

  it("goes back to the version serving before the last deploy, once there is one", async () => {
    const t = await installed();
    expect(await t.run("rollback", "--yes")).toBe(1); // deployed once: nothing to go back to
    t.w.release = "0.14.1";
    expect(await t.run("update", "--yes")).toBe(0);
    expect(await t.run("rollback", "--yes")).toBe(0);
    const back = t.calls.find((c) => c.args[0] === "rollback")!;
    expect(back.args.slice(0, 4)).toEqual(["rollback", V1, "--name", "hypha-hub"]);
    // The release written down is the stamp of the version gone back to, not what the hub still answers.
    expect(readRecord(t.w.recordFile)).toMatchObject({ version: V1, previous: V2, release: "0.14.0" });
    expect(t.said.at(-1)).toBe("hypha-hub is back on Hypha 0.14.0.");
  });

  it.each(["Workers Builds", "unreadable"])(
    "refuses a stale rollback after a changed deployment (%s)",
    async (source) => {
      const t = await installed();
      t.w.release = "0.14.1";
      expect(await t.run("update", "--yes")).toBe(0);
      const original = t.w.wrangler;
      t.w.wrangler = async (args, o) =>
        args[0] === "versions"
          ? source === "unreadable"
            ? { code: 1, out: "" }
            : {
                code: 0,
                out: JSON.stringify({
                  resources: { bindings: [{ name: "HYPHA_BUILD", type: "plain_text", text: "a-build" }] },
                }),
              }
          : args[0] === "deployments"
            ? { code: 0, out: JSON.stringify({ versions: [{ version_id: crypto.randomUUID(), percentage: 100 }] }) }
            : original(args, o);
      expect(await t.run("rollback", "--yes")).toBe(1);
      expect(t.calls.some((c) => c.args[0] === "rollback")).toBe(false);
      expect(t.said.at(-1)).toContain("Cloudflare");
    },
  );

  it("asks only for the Slack values the hub lacks, hidden, and hands them over on stdin in one request", async () => {
    const t = await installed({ secrets: ["SLACK_SIGNING_SECRET"], answers: ["id-1", "", "xoxb-1"] });
    expect(await t.run("secrets")).toBe(0);
    expect(t.asked.map(([q, hidden]) => [q.split(" ")[0], hidden])).toEqual([
      ["SLACK_CLIENT_ID", true],
      ["SLACK_CLIENT_SECRET", true],
      ["SLACK_BOT_TOKEN", true],
    ]);
    const bulk = t.calls.find((c) => c.args[1] === "bulk")!;
    expect(bulk.args).toEqual(["secret", "bulk", "--name", "hypha-hub"]);
    expect(JSON.parse(bulk.input!)).toEqual({ SLACK_CLIENT_ID: "id-1", SLACK_BOT_TOKEN: "xoxb-1" }); // the one left blank is not sent
    // No value is in any argument, or in anything said.
    expect(JSON.stringify(t.calls.map((c) => c.args)) + t.said.join("")).not.toContain("xoxb-1");

    // Ctrl-C part-way (the keyboard gives nothing more): what was typed before it is not sent either.
    const stopped = await installed({ answers: ["id-1", null] });
    expect(await stopped.run("secrets")).toBe(1);
    expect(stopped.calls.some((c) => c.args[1] === "bulk")).toBe(false);
    // With nobody at the keyboard nothing is given, and it does not say the hub has them.
    const nobody = await installed();
    expect(await nobody.run("secrets")).toBe(1);
    expect(nobody.said.join("\n")).toContain("Nothing was given");
    expect(nobody.calls.some((c) => c.args[1] === "bulk")).toBe(false);
    // With all four there, it asks nothing.
    const full = await installed({
      secrets: ["SLACK_SIGNING_SECRET", "SLACK_CLIENT_ID", "SLACK_CLIENT_SECRET", "SLACK_BOT_TOKEN"],
    });
    expect(await full.run("secrets")).toBe(0);
    expect(full.asked).toEqual([]);
  });

  it("says what to do when Cloudflare takes no secret because the hub was moved back", async () => {
    const t = await installed({ answers: ["a", "b", "c", "d"] });
    const real = t.w.wrangler;
    t.w.wrangler = async (args, o) =>
      args[1] === "bulk"
        ? {
            code: 1,
            out: "Secret edit failed. You attempted to modify a secret, but the latest version of your Worker isn't currently deployed.",
          }
        : real(args, o);
    expect(await t.run("secrets")).toBe(1);
    expect(t.said.join("\n")).toContain("hypha-host hub update --force");
  });

  it("shows the hub's settings, and changes one: a plain value by a deploy that names it alone, the operators as a secret", async () => {
    const t = await installed();
    expect(await t.run("set")).toBe(0);
    expect(t.said).toEqual([
      "CLOSE_AFTER_HOURS  24 (not set)",
      "RETAIN_DAYS  90 (not set)",
      "SLASH_COMMAND  /hypha (not set)",
      "AUTO_UPDATE  on when configured (not set)",
      "OPERATORS  nobody",
    ]);

    t.calls.length = t.said.length = 0;
    expect(await t.run("set", "RETAIN_DAYS", "30")).toBe(0);
    expect(t.calls.find((c) => c.args[0] === "deploy")!.args).toContain("--keep-vars");
    expect(JSON.parse(readFileSync(join(t.w.stage, "wrangler.json"), "utf8")).vars).toEqual({
      HYPHA_RELEASE: "0.14.0", // every deploy stamps the Worker with its release
      RETAIN_DAYS: "30",
    });
    // The next deploy does not name it, and the Worker keeps it.
    t.w.release = "0.14.1";
    expect(await t.run("update", "--yes")).toBe(0);
    expect(JSON.parse(readFileSync(join(t.w.stage, "wrangler.json"), "utf8")).vars).toEqual({
      HYPHA_RELEASE: "0.14.1",
    });
    t.said.length = 0;
    expect(await t.run("set")).toBe(0);
    expect(t.said[1]).toBe("RETAIN_DAYS  30");

    t.calls.length = 0;
    expect(await t.run("set", "OPERATORS", "U012AB3CD,", "T1.U045EF6GH")).toBe(0);
    expect(t.calls.some((c) => c.args[0] === "deploy")).toBe(false);
    expect(JSON.parse(t.calls.find((c) => c.args[1] === "bulk")!.input!)).toEqual({
      OPERATORS: "U012AB3CD, T1.U045EF6GH",
    });

    // What a setting does not take is refused before anything is asked of Cloudflare.
    t.calls.length = 0;
    for (const bad of [
      ["RETAIN_DAYS", "0"],
      ["RETAIN_DAYS", "721"],
      ["CLOSE_AFTER_HOURS", "soon"],
      ["SLASH_COMMAND", "hypha"],
      ["OPERATORS", "chris"],
      ["NOPE", "1"],
      ["AUTO_UPDATE", "true"],
    ])
      expect(await t.run("set", ...bad)).toBe(2);
    expect(t.calls).toEqual([]);
  });

  it("says so first when setting a value would also move the hub to this program's release", async () => {
    const t = await installed({ answers: ["n"] });
    t.w.release = "0.15.0";
    expect(await t.run("set", "RETAIN_DAYS", "30")).toBe(1);
    expect(t.said.join("\n")).toContain("the hub moves there from 0.14.0 too");
    expect(t.calls.some((c) => c.args[0] === "deploy")).toBe(false);
  });

  it("removes the hub only for its name, typed or given, with the storage named for it and what is kept here", async () => {
    const no = await installed({ answers: ["hypha"] });
    expect(await no.run("remove")).toBe(1);
    // --yes is no word for this: with nobody to type the name, nothing is deleted.
    expect(await no.run("remove", "--yes")).toBe(1);
    expect(await no.run("remove", "another-hub")).toBe(1);
    expect(no.calls.some((c) => c.args[0] === "delete")).toBe(false);
    expect(existsSync(no.w.recordFile)).toBe(true);

    const t = await installed({ answers: ["hypha-hub"] });
    expect(await t.run("remove")).toBe(0);
    expect(t.calls.find((c) => c.args[0] === "delete")!.args).toEqual(["delete", "hypha-hub", "--force"]);
    // No file in the folder Wrangler ran in names a Worker: the name it deletes is the one it was given.
    expect(t.calls.filter((c) => c.args[2] === "delete").map((c) => c.args)).toEqual([
      ["kv", "namespace", "delete", "--namespace-id", "k1", "--skip-confirmation"],
    ]);
    expect(existsSync(t.w.recordFile)).toBe(false);
    expect(existsSync(t.w.stage)).toBe(false);

    // A Worker Cloudflare would not delete is still there: nothing is forgotten on this machine.
    const stays = await installed();
    const real = stays.w.wrangler;
    stays.w.wrangler = async (args, o) => (args[0] === "delete" ? { code: 1, out: "no" } : real(args, o));
    expect(await stays.run("remove", "hypha-hub")).toBe(1);
    expect(existsSync(stays.w.recordFile)).toBe(true);
  });

  it("keeps what it knows of a hub until its storage is gone too, so that removal can be run again", async () => {
    const t = await installed();
    const real = t.w.wrangler;
    let fail = true;
    t.w.wrangler = async (args, o) =>
      args[0] === "kv" && args[2] === (fail ? "list" : "none") ? { code: 1, out: "A request failed" } : real(args, o);
    expect(await t.run("remove", "hypha-hub")).toBe(1);
    expect(t.said.at(-1)).toContain("hypha-hub-oauth-kv, is not yet. Run this again");
    expect(existsSync(t.w.recordFile)).toBe(true);
    // Again: the Worker is gone by now, which is no refusal, and the storage goes this time.
    fail = false;
    expect(await t.run("remove", "hypha-hub")).toBe(0);
    expect(existsSync(t.w.recordFile)).toBe(false);
    // The storage it deletes on the second run is the one it wrote down on the first, the Worker being gone.
    expect(t.calls.filter((c) => c.args[2] === "delete").map((c) => c.args[4])).toEqual(["k1"]);
  });

  it("does not put an older hub over a newer one, by update, install or a setting, unless told to", async () => {
    const t = await installed();
    t.w.release = "0.13.9"; // this program is behind the hub it installed
    for (const run of [
      ["update", "--yes"],
      ["install", "--yes"],
      ["set", "RETAIN_DAYS", "30"],
    ]) {
      t.said.length = 0;
      expect(await t.run(...run)).toBe(1);
      expect(t.said.join("\n")).toContain(
        "newer than this program deploys (0.13.9). Update the program first: hypha-host update",
      );
    }
    expect(t.calls.some((c) => c.args[0] === "deploy")).toBe(false);
    expect(await t.run("update", "--yes", "--force")).toBe(0);
    expect(t.calls.some((c) => c.args[0] === "deploy")).toBe(true);
  });

  it("says so when install is pointed at another hub than the one this machine installed", async () => {
    const t = await installed();
    expect(await t.run("install", "--name", "second-hub", "--yes")).toBe(0);
    expect(t.said.join("\n")).toContain("This machine installed the hub hypha-hub before");
    expect(readRecord(t.w.recordFile)).toMatchObject({ name: "second-hub" });
  });

  it("forgets a hub that was already deleted by hand, and deletes no storage it could not tie to it", async () => {
    const t = await installed();
    const real = t.w.wrangler;
    t.w.wrangler = async (args, o) =>
      args[0] === "delete"
        ? { code: 1, out: "", err: "This Worker does not exist on this account. [code: 10090]" }
        : args[0] === "deployments" || args[0] === "versions"
          ? { code: 1, out: "", err: "This Worker does not exist on your account. [code: 10007]" }
          : real(args, o);
    expect(await t.run("remove", "hypha-hub")).toBe(0);
    expect(existsSync(t.w.recordFile)).toBe(false);
    // A namespace with the name is there, but nothing says it was this Worker's: it is left, and that is said.
    expect(t.calls.some((c) => c.args[0] === "kv")).toBe(false);
    expect(t.said.at(-1)).toContain("could not be read, so none was deleted");
  });

  it("leaves a storage namespace the operator bound by hand, whatever is named like the hub's", async () => {
    const t = await installed({ bound: "k2" }); // bound to "another-oauth-kv"
    expect(await t.run("remove", "hypha-hub")).toBe(0);
    expect(t.calls.some((c) => c.args[2] === "delete")).toBe(false);
    expect(t.said.at(-1)).toContain("Its storage namespace is another-oauth-kv, which is not one this command made");
  });

  it("goes by its own record only for the version it deployed: another machine's deploy since is not that", async () => {
    const t = await installed();
    const real = t.w.wrangler;
    // Another machine deployed by hand since: a third version serves, stamped with nothing, and the hub is silent.
    const V3 = "33333333-3333-4333-8333-333333333333";
    t.w.wrangler = async (args, o) =>
      args[0] === "deployments"
        ? { code: 0, out: JSON.stringify({ versions: [{ version_id: V3, percentage: 100 }] }) }
        : real(args, o);
    // The hub is silent until it is deployed again.
    t.w.health = async () => (t.calls.some((c) => c.args[0] === "deploy") ? { ok: true, release: t.w.release } : null);
    // The record says 0.14.0, which is this program's: but it is not of what is serving, so the hub is not "already there".
    t.calls.length = 0;
    expect(await t.run("update", "--yes")).toBe(0);
    expect(t.said.join("\n")).toContain("of a release it does not say → 0.14.0");
    expect(t.calls.some((c) => c.args[0] === "deploy")).toBe(true);
  });

  it("keeps what was really serving as the version to come back to, not the one it remembers", async () => {
    const t = await installed();
    t.w.release = "0.14.1";
    expect(await t.run("update", "--yes")).toBe(0); // this machine: V2 over V1
    const real = t.w.wrangler;
    const V3 = "33333333-3333-4333-8333-333333333333";
    let back = false; // another machine deployed a third version since
    t.w.wrangler = async (args, o) => {
      if (args[0] === "rollback") back = true;
      return args[0] === "deployments" && !back
        ? { code: 0, out: JSON.stringify({ versions: [{ version_id: V3, percentage: 100 }] }) }
        : real(args, o);
    };
    expect(await t.run("rollback", "--yes")).toBe(0);
    expect(readRecord(t.w.recordFile)).toMatchObject({ version: V1, previous: V3, release: "0.14.0" });
  });

  it("deletes nothing while the Worker is there and what it is bound to cannot be read", async () => {
    const t = await installed();
    const real = t.w.wrangler;
    t.w.wrangler = async (args, o) =>
      args[0] === "versions" ? { code: 1, out: "", err: "A request to the Cloudflare API failed." } : real(args, o);
    expect(await t.run("remove", "hypha-hub")).toBe(1);
    expect(t.calls.some((c) => c.args[0] === "delete" || c.args[0] === "kv")).toBe(false);
    expect(existsSync(t.w.recordFile)).toBe(true);
    expect(t.said.at(-1)).toBe("What hypha-hub is bound to could not be read. Nothing was done.");
  });

  it("goes by the stamp on the serving version before the hub's answer, which can lag a deploy or a rollback", async () => {
    const t = await installed();
    t.w.release = "0.14.1";
    expect(await t.run("update", "--yes")).toBe(0);
    expect(await t.run("rollback", "--yes")).toBe(0); // 0.14.0 serves again
    // The hub still answers for the version it replaced. An update at once is not "already there".
    t.w.health = async () => ({ ok: true, release: "0.14.1" });
    t.calls.length = 0;
    t.said.length = 0;
    expect(await t.run("update", "--yes")).toBe(0);
    expect(t.said.join("\n")).toContain("0.14.0 → 0.14.1");
    expect(t.calls.some((c) => c.args[0] === "deploy")).toBe(true);
  });

  it("says before going back that the earlier version's settings and secrets come back with it", async () => {
    const t = await installed({ answers: ["n"] });
    t.w.release = "0.14.1";
    expect(await t.run("update", "--yes")).toBe(0);
    t.said.length = 0;
    expect(await t.run("rollback")).toBe(1);
    expect(t.said.join("\n")).toContain("its settings, its operators and its Slack secrets as they were then");
    expect(t.calls.some((c) => c.args[0] === "rollback")).toBe(false);
  });

  it("shows what Cloudflare said when it refuses a secret, without the value that was given", async () => {
    const t = await installed();
    const real = t.w.wrangler;
    t.w.wrangler = async (args, o) =>
      args[1] === "bulk"
        ? { code: 1, out: "", err: "Authentication error [code: 10000] while setting U012AB3CD" }
        : real(args, o);
    expect(await t.run("set", "OPERATORS", "U012AB3CD")).toBe(1);
    expect(t.said.at(-1)).toBe(
      "Authentication error [code: 10000] while setting ***\nCloudflare refused it. What the hub holds now: hypha-host hub set",
    );
  });

  it("names nobody an operator when told none, and clears nothing for a value left out", async () => {
    const t = await installed();
    expect(await t.run("set", "OPERATORS")).toBe(2);
    expect(t.calls.some((c) => c.args[1] === "bulk")).toBe(false);
    expect(await t.run("set", "OPERATORS", "none")).toBe(0);
    expect(JSON.parse(t.calls.find((c) => c.args[1] === "bulk")!.input!)).toEqual({ OPERATORS: null });
    expect(t.said.at(-1)).toBe("OPERATORS names nobody now.");
  });

  it("refuses an option given without its value, before anything falls back to a default", async () => {
    const t = await installed();
    for (const run of [
      ["install", "--yes", "--name"],
      ["install", "--account", "--yes"],
      ["install", "--domain", "--name", "x"],
    ])
      expect(await t.run(...run)).toBe(2);
    expect(t.calls).toEqual([]);
  });

  it("says, of a hub newer than the program, to update the program", async () => {
    const t = await installed();
    t.w.release = "0.13.9";
    expect(await t.run("status")).toBe(0);
    expect(t.said.at(-1)).toBe(
      "This program is Hypha 0.13.9, older than the hub. To move the program there: hypha-host update",
    );
    // A hub that does not say its release is not held to be current by what this machine remembers.
    t.w.release = "0.14.0";
    t.w.health = async () => ({ ok: true });
    t.said.length = 0;
    expect(await t.run("status")).toBe(0);
    expect(t.said.at(-1)).toBe("This program is Hypha 0.14.0.");
  });

  it("asks a Worker it did not install which release it runs, and does not put an older hub over it", async () => {
    // Deployed by this command from another machine, at a newer release: this machine has no record of it.
    const newer = world({ there: V1, stamped: "0.15.0" });
    expect(await newer.run("install", "--account", ONE, "--yes")).toBe(1);
    expect(newer.said.join("\n")).toContain("runs Hypha 0.15.0, newer than this program deploys (0.14.0)");
    expect(newer.calls.some((c) => c.args[0] === "deploy")).toBe(false);
    // One that says nothing of its release was deployed by hand, before this command: said, and taken over on a yes.
    const silent = world({ there: V1 });
    expect(await silent.run("install", "--account", ONE, "--yes")).toBe(0);
    expect(silent.said.join("\n")).toContain("and does not say which release it runs");
    // An older one is named.
    const old = world({ there: V1, stamped: "0.13.9" });
    expect(await old.run("install", "--account", ONE, "--yes")).toBe(0);
    expect(old.said.join("\n")).toContain("running Hypha 0.13.9");
  });

  it("goes by the stamp or its own record when the hub does not answer, so a newer hub is still not deployed over", async () => {
    const t = await installed();
    t.w.health = async () => null; // the hub's address times out
    t.w.release = "0.13.9";
    expect(await t.run("update", "--yes")).toBe(1);
    expect(t.said.join("\n")).toContain("runs Hypha 0.14.0, newer than this program deploys (0.13.9)");
    expect(t.calls.some((c) => c.args[0] === "deploy")).toBe(false);
  });

  it("does nothing to a Worker it cannot say one thing about: a status that failed, or traffic split between versions", async () => {
    for (const out of [
      { code: 1, out: "A request to the Cloudflare API failed." },
      {
        code: 0,
        out: JSON.stringify({
          versions: [
            { version_id: V1, percentage: 90 },
            { version_id: V2, percentage: 10 },
          ],
        }),
      },
    ]) {
      const t = await installed();
      const real = t.w.wrangler;
      t.w.wrangler = async (args, o) => (args[0] === "deployments" ? out : real(args, o));
      for (const run of [
        ["install", "--yes"],
        ["update", "--yes", "--force"],
        ["set", "RETAIN_DAYS", "30"],
      ])
        expect(await t.run(...run)).toBe(1);
      expect(t.said.join("\n")).toContain(
        out.code ? "Cloudflare did not say what the Worker hypha-hub is serving" : "more than one version at once",
      );
      expect(t.calls.some((c) => c.args[0] === "deploy")).toBe(false);
    }
  });

  it("tells a release from its own pre-release", async () => {
    const t = await installed();
    t.w.release = "0.14.0-rc.1"; // older than the 0.14.0 that is serving
    expect(await t.run("update", "--yes")).toBe(1);
    expect(t.said.join("\n")).toContain("newer than this program deploys (0.14.0-rc.1)");
    // And the other way: a hub on the pre-release is moved to the release, not held to be there already.
    const rc = world();
    rc.w.release = "0.14.0-rc.1";
    expect(await rc.run("install", "--account", ONE, "--yes")).toBe(0);
    rc.w.release = "0.14.0";
    rc.calls.length = 0;
    expect(await rc.run("update", "--yes")).toBe(0);
    expect(rc.calls.some((c) => c.args[0] === "deploy")).toBe(true);
    // A checkout of a release is that release.
    rc.w.release = "0.14.0+checkout";
    rc.calls.length = 0;
    expect(await rc.run("update", "--yes")).toBe(0);
    expect(rc.calls.some((c) => c.args[0] === "deploy")).toBe(false);
  });

  it("gives a second hub neither the address nor the domain of the first", async () => {
    const t = world();
    expect(await t.run("install", "--account", ONE, "--domain", "hypha.example.com", "--yes")).toBe(0);
    expect(readRecord(t.w.recordFile)).toMatchObject({ url: "https://hypha.example.com", domain: "hypha.example.com" });
    expect(await t.run("install", "--name", "second-hub", "--yes")).toBe(0);
    expect(JSON.parse(readFileSync(join(t.w.stage, "wrangler.json"), "utf8")).routes).toBeUndefined();
    const r = readRecord(t.w.recordFile)!;
    expect([r.name, r.domain, r.url]).toEqual(["second-hub", undefined, "https://hypha-hub.example.workers.dev"]);
  });

  it("asks before a setting's deploy when it cannot tell that the hub stays on its release", async () => {
    const t = await installed({ answers: ["n"] });
    t.w.health = async () => ({ ok: true }); // a hub from before it said its release
    const real = t.w.wrangler;
    t.w.wrangler = async (args, o) => (args[0] === "versions" ? { code: 1, out: "" } : real(args, o));
    const file = t.w.recordFile;
    const { writeFileSync } = await import("node:fs");
    writeFileSync(file, JSON.stringify({ ...readRecord(file), release: undefined }));
    expect(await t.run("set", "RETAIN_DAYS", "30")).toBe(1);
    expect(t.said.join("\n")).toContain("the hub moves there from a release it does not say too");
    expect(t.calls.some((c) => c.args[0] === "deploy")).toBe(false);
  });
});
