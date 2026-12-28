// The host's page as a browser runs it: its own script, against the host's own answers.
// What the other page test holds about the script it holds by reading its text; this one presses the keys.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { Window, type HTMLInputElement as Field } from "happy-dom";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ticked } from "../src/accounts";
import type { Plugin } from "../src/claude-plugin";
import { driverFor } from "../src/drivers";
import { defaults } from "../src/config";
import { models } from "../src/models";
import { serve } from "../src/page";
import { desk } from "../src/cloudpage";
import { CLAUDE, GITHUB, standin } from "./cloud-standin";

const cfg = { ...defaults(), name: "mac", hub: "https://hub.example.test" };
const savedFile = join(mkdtempSync(join(tmpdir(), "host-settings-")), "host.json");
const write = () => writeFileSync(savedFile, JSON.stringify(cfg, null, 2));
const facts = {
  displayName: null as string | null,
  projects: ["acme/app", "acme/site"],
  folders: [],
  harnessDetails: Object.fromEntries(
    ["claude", "codex", "opencode", "antigravity", "kiro", "grok", "pi"].map((id) => [
      id,
      { product: driverFor(id)!.product, path: "/example/" + id, canConfine: true, reportsCost: true },
    ]),
  ),
  harnessVersions: {},
  waitingTasks: [],
  unread: [],
  harnesses: ["claude", "codex"],
  accounts: [{ harness: "claude", name: "default", key: "default", folder: null, ticked: true, signedIn: true }],
  unfit: [],
  wide: [],
  noGit: null,
  unreached: [],
  unpushed: [],
  noPullRequest: null,
  cannotConfine: null,
  unlisted: null,
  version: "0.1.0",
  updates: "Updates: automatic.",
  updateFailed: null,
  plugin: null as Plugin | null,
  newer: null,
  hub: "0.5.0",
  hubOld: null,
  running: [] as string[],
  waiting: [],
  parked: [],
  tasks: [],
};
const cloud = standin();
const server = serve(
  {
    cfg,
    models: models({}),
    cloud: desk({
      world: (tell, signal) => ({ ...cloud.world, tell, ...(signal && { signal }), close: () => {} }),
      missing: async () => null,
      install: async () => {},
      recordFile: cloud.world.recordFile,
    }),
    save: write,
    secretsDir: join(mkdtempSync(join(tmpdir(), "hypha-page-script-")), "secrets"),
    changed: () => {},
    facts: async () => ({
      ...facts,
      accounts: [
        ...facts.accounts,
        { harness: "claude", name: "work", key: "/work", folder: "/work", signedIn: true },
        { harness: "codex", name: "default", key: "default", folder: null, signedIn: true },
      ].map((a) => ({ ...a, ticked: ticked(cfg, { harness: a.harness, dir: a.folder }) })),
    }),
  },
  0,
);
const at = `http://127.0.0.1:${server.port}`;
const browser = () =>
  new Window({
    url: at + "/",
    settings: { enableJavaScriptEvaluation: true, suppressInsecureJavaScriptEnvironmentWarning: true },
  });
const window = browser();
// A browser names the page's own origin on what the page sends that is not a GET, and the host takes nothing
// without it (held by the other page test). This stand-in for a browser leaves it out, so it is put on here.
const first = (selector: string) => window.document.querySelector(selector) as unknown as Field;
// A page whose window closed hears no answer any more, which this stand-in would still give it.
let closed = false;
const reach = async (to: unknown, o?: RequestInit): Promise<Response> => {
  const asked = fetch(new URL(String(to), at), {
    ...o,
    headers: { ...(o?.headers as Record<string, string>), ...(o?.method && o.method !== "GET" && { origin: at }) },
  }).then(async (r) => new Response(await r.arrayBuffer(), r));
  return asked.finally(() => (closed ? new Promise(() => {}) : undefined));
};
(window as unknown as { fetch: typeof reach }).fetch = reach;
afterAll(async () => {
  closed = true;
  await Bun.sleep(0); // what had its answer is done with it
  await window.happyDOM.close();
  server.stop(true);
  cloud.gone();
});

const $ = (id: string) => window.document.getElementById(id) as unknown as Field;
const until = async (what: () => boolean, say: string) => {
  for (let i = 0; i < 200 && !what(); i++) await new Promise((r) => setTimeout(r, 10));
  if (!what()) throw new Error(`never happened: ${say}`);
};
/**
 * The page's own look at the host: the one it takes every 15 seconds, and when its window is come back to, which is
 * how it is asked for here. Over when the page shows the task that began running in the meantime.
 */
let looks = 0;
const look = async () => {
  facts.running = [`T-${++looks}`];
  window.dispatchEvent(new window.Event("focus"));
  await until(() => !!$("begun").textContent?.includes(`T-${looks}`), "the page's look at the host");
};
/** What a person does to a field: its value changes and the page is told. */
const type = (id: string, value: string) => {
  $(id).value = value;
  $(id).dispatchEvent(new window.Event("input", { bubbles: true }));
};

describe("the host's own page, as a browser runs it", () => {
  // Each case sets what it needs and reads nothing another left behind, so any one of them runs alone.
  beforeAll(async () => {
    window.document.write(await (await fetch(at + "/")).text());
    await until(() => !$("save").disabled, "the form filled from the host's settings");
  });

  it("keeps what a person changed and has not saved through every look at the host, until they save or discard it", async () => {
    expect([$("tasks").value, $("auto").checked, $("discard").hidden]).toEqual(["2", true, true]);

    // A change, then the field left, then the page's next look: the host has news, and the change is still there.
    type("tasks", "5");
    $("auto").checked = false;
    $("auto").dispatchEvent(new window.Event("input", { bubbles: true }));
    await look(); // which shows the host's news, as the helper waits to see
    expect([$("tasks").value, $("auto").checked]).toEqual(["5", false]);
    expect([$("discard").hidden, $("said").textContent]).toEqual([false, "Changes not saved yet."]);
    expect([cfg.limits.tasks, cfg.autoUpdate]).toEqual([2, true]); // nothing was sent

    // Discarded: the form is the host's again, at once, without waiting for the host's next answer.
    $("discard").click();
    expect($("tasks").value).toBe("2");
    expect([$("auto").checked, $("discard").hidden, $("said").textContent]).toEqual([true, true, ""]);

    // Nothing changed here, something changed there (another window saved): the next look shows it.
    cfg.limits.tasks = 3;
    await look();
    expect($("tasks").value).toBe("3");

    // Changed and saved: the host has it, the page says so, and the form follows the host again.
    expect($("askInSlack").checked).toBe(true);
    $("askInSlack").click();
    expect($("discard").hidden).toBe(false);
    type("tasks", "4");
    $("save").click();
    await until(() => $("said").textContent === "Saved.", "the save answered");
    expect([cfg.limits.tasks, cfg.askInSlack, $("discard").hidden]).toEqual([4, false, true]);
    cfg.limits.tasks = 6;
    await look();
    expect($("tasks").value).toBe("6");
  });

  it("adds a scoped secret without displaying its value and asks before removal", async () => {
    type("sname", "EXAMPLE_KEY");
    type("svalue", "fake-example-value");
    type("shost", "api.example.test");
    type("sprojects", "org/app");
    type("sonly", "pr");
    $("add").click();
    await until(() => !!first("#secrets button"), "secret listed");
    expect($("svalue").value).toBe("");
    expect($("secrets").textContent).not.toContain("fake-example-value");
    expect($("secrets").textContent).toContain("org/app");
    first("#secrets button").click();
    first("#secrets button:last-child").click();
    expect($("secrets").textContent).toContain("EXAMPLE_KEY");
    first("#secrets button").click();
    first("#secrets button").click();
    await until(() => $("secrets").textContent === "None yet.", "secret removed");
  });

  it("sets a cloud machine up from its form, goes on after a failure and a closed page, and takes it away", async () => {
    const view = () => $("cloud").textContent!;
    const press = async (label: string) => {
      const button = () =>
        [...window.document.querySelectorAll("#cloudView button")].find(
          (b) => b.textContent === label && !(b as unknown as Field).disabled,
        ) as unknown as Field | undefined;
      await until(() => !!button(), `a button "${label}" in: ${view()}`);
      button()!.click();
    };
    // The page's own next look, asked for here at once.
    const shows = async (text: string) => {
      for (let i = 0; i < 100 && !view().includes(text); i++) {
        window.dispatchEvent(new window.Event("focus"));
        await new Promise((r) => setTimeout(r, 10));
      }
      expect(view()).toContain(text);
    };
    cloud.is.signedIn = cloud.is.typed = false;
    cloud.is.refuses = "not now";

    // Being on the page asks nothing of Cloudflare: that begins with the person.
    window.location.hash = "#cloud";
    await shows("$5 a month");
    expect(cloud.is.commands).toEqual([]);
    await press("Set up a cloud machine");
    await press("Sign in to Cloudflare");
    await until(() => !!$("cloudClaude"), "the form");
    type("cloudFind", "acme/shop");
    await press("Add by name");
    type("cloudClaude", CLAUDE);
    await press("Set it up");

    // Cloudflare did not take the sign-ins, and said them back. They are asked for again, and nothing else is.
    await shows("Cloudflare did not take the sign-ins");
    await until(() => !!$("cloudClaude"), "the sign-ins asked for again");
    expect($("cloudClaude").value).toBe("");
    const told = await (await fetch(at + "/api/cloud")).text();
    for (const text of [told, window.document.documentElement.outerHTML, readFileSync(cloud.world.recordFile, "utf8")])
      for (const secret of [CLAUDE, GITHUB]) expect(text).not.toContain(secret);
    cloud.is.refuses = "";
    type("cloudClaude", CLAUDE);
    await press("Go on");
    await shows("/hypha link ABCD-EFGH");

    // Typed in Slack: the rest goes by itself.
    cloud.is.typed = true;
    await shows("Up to date as of");
    expect(cloud.is.secrets).toEqual({
      KEY: expect.any(String),
      CLAUDE_TOKEN: CLAUDE,
      CLAUDE_ENDS: expect.any(String),
      GITHUB_TOKEN: GITHUB,
    });
    expect([cloud.is.projects, cloud.is.called]).toEqual([["acme/shop"], true]);

    await press("Remove…");
    await until(() => !!$("cloudTyped"), "its name asked for");
    type("cloudTyped", "cloud");
    await press("Remove cloud");
    await shows("Set up a cloud machine");
    expect(cloud.is.there).toBe(false);
  });
});
