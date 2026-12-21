// The host's page as a browser runs it: its own script, against the host's own answers.
// What the other page test holds about the script it holds by reading its text; this one presses the keys.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { Window, type HTMLInputElement as Field } from "happy-dom";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaults } from "../src/config";
import { models } from "../src/models";
import { serve } from "../src/page";

const cfg = { ...defaults(), name: "mac", hub: "https://hub.example.test" };
const facts = {
  signedInAs: "U1",
  projects: ["acme/app", "acme/site"],
  folders: [],
  harnessDetails: {},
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
  newer: null,
  hub: "0.5.0",
  hubOld: null,
  running: [] as string[],
  waiting: [],
  parked: [],
  tasks: [],
};
const server = serve(
  {
    cfg,
    models: models({}),
    save: () => {},
    secretsDir: join(mkdtempSync(join(tmpdir(), "hypha-page-script-")), "secrets"),
    changed: () => {},
    facts: async () => facts,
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
// A test can hold one answer back on its way to the page: it is read from the host at once, and handed over later.
let stall: Promise<void> | null = null;
const reach = async (to: unknown, o?: RequestInit) => {
  const held = stall;
  const r = await fetch(new URL(String(to), at), {
    ...o,
    headers: { ...(o?.headers as Record<string, string>), ...(o?.method && o.method !== "GET" && { origin: at }) },
  });
  if (!held) return r;
  const body = await r.text();
  await held;
  return new Response(body, { status: r.status, headers: r.headers });
};
(window as unknown as { fetch: typeof reach }).fetch = reach;
afterAll(async () => {
  await window.happyDOM.close();
  server.stop(true);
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
  await until(() => !!$("status").textContent?.includes(`Running: T-${looks}.`), "the page's look at the host");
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
    type("tasks", "4");
    $("save").click();
    await until(() => $("said").textContent === "Saved.", "the save answered");
    expect([cfg.limits.tasks, $("discard").hidden]).toEqual([4, true]);
    cfg.limits.tasks = 6;
    await look();
    expect($("tasks").value).toBe("6");
  });

  it("keeps a change made while a save is on its way, and says that it is not saved", async () => {
    type("tasks", "4");
    $("save").click(); // sent with 4
    type("tasks", "5"); // before the host has answered
    await until(() => !!$("said").textContent?.startsWith("Saved."), "the save answered");
    expect($("said").textContent).toBe("Saved. What you changed since is not saved yet.");
    expect([cfg.limits.tasks, $("tasks").value, $("discard").hidden]).toEqual([4, "5", false]);
    await look();
    expect($("tasks").value).toBe("5");
    $("discard").click();
    expect([$("tasks").value, $("discard").hidden]).toEqual(["4", true]);
  });

  it("takes no notice of an answer from the host that a later one has overtaken", async () => {
    const was = cfg.limits.tasks,
      next = String(was + 1);
    let go = () => {};
    stall = new Promise<void>((r) => (go = r));
    window.dispatchEvent(new window.Event("focus")); // a look whose answer, with the settings as they are now, is held up
    await new Promise((r) => setTimeout(r, 50));
    stall = null;
    type("tasks", next);
    $("save").click();
    await until(() => $("said").textContent === "Saved.", "the save answered");
    await new Promise((r) => setTimeout(r, 50)); // and the look after it
    go(); // the old answer arrives last
    await new Promise((r) => setTimeout(r, 50));
    expect([cfg.limits.tasks, $("tasks").value, $("said").textContent]).toEqual([was + 1, next, "Saved."]);
    await look();
    expect($("tasks").value).toBe(next);
  });

  it("offers Save only once an answer from the host has filled the form", async () => {
    // A window come back to while its first look is still on its way: two looks, and the first answer overtaken.
    const other = browser();
    (other as unknown as { fetch: typeof reach }).fetch = reach;
    const field = (id: string) => other.document.getElementById(id) as unknown as Field;
    let first = () => {};
    let second = () => {};
    stall = new Promise<void>((r) => (first = r));
    other.document.write(await (await fetch(at + "/")).text());
    await new Promise((r) => setTimeout(r, 50));
    stall = new Promise<void>((r) => (second = r));
    other.dispatchEvent(new other.Event("focus"));
    await new Promise((r) => setTimeout(r, 50));
    stall = null;
    first(); // the overtaken answer arrives; nothing has filled the form yet
    await new Promise((r) => setTimeout(r, 50));
    expect([field("save").disabled, field("tasks").value]).toEqual([true, ""]);
    second();
    for (let i = 0; i < 200 && field("save").disabled; i++) await new Promise((r) => setTimeout(r, 10));
    expect([field("save").disabled, field("tasks").value]).toEqual([false, String(cfg.limits.tasks)]);
    await other.happyDOM.close();
  });

  it("leaves a field or a box alone while a person is in it, and the limit chosen for a secret being typed", async () => {
    $("folders").focus();
    cfg.folders = ["/somewhere/else"];
    await look();
    expect($("folders").value).not.toContain("/somewhere/else");
    $("folders").blur();
    await look();
    expect($("folders").value).toBe("/somewhere/else");

    $("sonly").value = "pr";
    await look();
    expect($("sonly").value).toBe("pr");

    // A box with the keyboard's place keeps it: the lists are not built again under it.
    const box = window.document.querySelector("#projects input") as unknown as Field;
    box.focus();
    cfg.limits.tasks = 7;
    await look();
    expect(window.document.activeElement as unknown).toBe(box);
    expect($("tasks").value).not.toBe("7");
    box.blur();
    await look();
    expect($("tasks").value).toBe("7");

    // The list of secrets is drawn again only when it changed, so a Remove button in it keeps the keyboard's place.
    const row = $("secrets").firstChild;
    await look();
    expect($("secrets").firstChild).toBe(row);
  });
});
