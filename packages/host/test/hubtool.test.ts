// `hypha-host hub`: what it tells Wrangler, what it writes down, and what it refuses. Cloudflare, the keyboard
// and the hub's answer are stood in for; the folder it deploys from and the record it keeps are real files.
import { describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hub, readRecord, type World } from "../src/hubtool";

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

describe("hypha-host hub install", () => {
  it("asks which account when the sign-in reaches two, says what it will make, and deploys only on a yes", async () => {
    const t = world({ answers: ["2", "y"] });
    expect(await t.run("install")).toBe(0);
    expect(t.asked.map(([q]) => q)).toEqual(["Which one is the hub for? (number) ", "Go on? (y/n) "]);
    expect(t.said.join("\n")).toContain("This creates a Worker named hypha-hub in Work");

    const deploy = t.calls.find((c) => c.args[0] === "deploy")!;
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
    expect(await t.run("install", "--account", ONE, "--domain", "hub.example.com", "--yes")).toBe(0);
    expect(t.said.join("\n")).toContain("A Worker named hypha-hub is already in Mine");
    expect(readRecord(t.w.recordFile)).toMatchObject({ version: V2, previous: V1, url: "https://hub.example.com" });
    // A domain comes beside the address that machines are signed in at, and does not replace it.
    expect(JSON.parse(readFileSync(join(t.w.stage, "wrangler.json"), "utf8"))).toMatchObject({
      routes: [{ pattern: "hub.example.com", custom_domain: true }],
      workers_dev: true,
    });
    expect(t.said.join("\n")).not.toContain("hypha-host hub manifest"); // it has its Slack values
  });
});

describe("hypha-host hub update, status and rollback", () => {
  const installed = async (over: Parameters<typeof world>[0] = {}) => {
    const t = world({ ...over });
    expect(await t.run("install", "--account", ONE, "--yes")).toBe(0);
    t.calls.length = t.said.length = 0;
    return t;
  };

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

  it("refuses to go back when a build outside this command made the version now serving", async () => {
    const t = await installed();
    t.w.release = "0.14.1";
    expect(await t.run("update", "--yes")).toBe(0);
    const real = t.w.wrangler,
      built = { resources: { bindings: [{ name: "HYPHA_BUILD", type: "plain_text", text: "a-build" }] } };
    t.w.wrangler = async (args, o) => {
      if (args[0] === "versions") return { code: 0, out: JSON.stringify(built) };
      if (args[0] !== "deployments") return real(args, o);
      return { code: 0, out: JSON.stringify({ versions: [{ version_id: crypto.randomUUID(), percentage: 100 }] }) };
    };
    expect(await t.run("rollback", "--yes")).toBe(1);
    expect(t.calls.some((c) => c.args[0] === "rollback")).toBe(false);
  });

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
});
