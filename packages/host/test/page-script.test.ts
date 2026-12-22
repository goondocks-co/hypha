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

const cfg = { ...defaults(), name: "mac", hub: "https://hub.example.test" };
const savedFile = join(mkdtempSync(join(tmpdir(), "host-settings-")), "host.json");
const write = () => writeFileSync(savedFile, JSON.stringify(cfg, null, 2));
const read = () => readFileSync(savedFile, "utf8");
let sent: unknown;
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
const server = serve(
  {
    cfg,
    models: models({}),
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
// A test can hold one answer back on its way to the page: it is read from the host at once, and handed over later.
let reply: object = {};
const asked: string[] = [];
const first = (selector: string) => window.document.querySelector(selector) as unknown as Field;
let stall: Promise<void> | null = null;
const reach = async (to: unknown, o?: RequestInit) => {
  if (String(to).startsWith("/api/models?")) {
    asked.push(String(to));
    return Response.json(reply);
  }
  if (String(to) === "/api/config") sent = JSON.parse(String(o?.body));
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
    type("tasks", "4");
    $("save").click();
    await until(() => $("said").textContent === "Saved.", "the save answered");
    expect([cfg.limits.tasks, $("discard").hidden]).toEqual([4, true]);
    cfg.limits.tasks = 6;
    await look();
    expect($("tasks").value).toBe("6");
  });

  it("says how the Claude Code plugin stands beside the program, and raises one that was not updated", async () => {
    const fact = () => $("facts").textContent ?? "",
      raised = () => $("issues").textContent ?? "";
    await look();
    expect(fact()).not.toContain("Claude Code plugin");
    facts.plugin = { state: "current", line: "Claude Code plugin: 0.18.0, current.", folder: null };
    await look();
    expect(fact()).toContain("Claude Code pluginCurrent0.18.0, current.");
    expect(raised()).not.toContain("Claude Code plugin");
    const line = "Claude Code plugin: still 0.17.1: type claude plugin update hypha@hypha --scope user";
    facts.plugin = { state: "failed", line, folder: null };
    await look();
    expect(fact()).toContain("Not updated");
    expect(raised()).toContain("Claude Code plugin was not updated");
    expect(raised()).toContain(line);
    // Another folder than Claude Code's own is named, beside the program and where it is raised.
    facts.plugin = { state: "ahead", line: "Claude Code plugin: updated from 0.17.1 to 0.19.0.", folder: "/work" };
    await look();
    expect(fact()).toContain("Claude Code pluginAhead/work: updated from 0.17.1 to 0.19.0.");
    expect(raised()).toContain("Claude Code plugin is ahead of this program");
    expect(raised()).toContain("updated from 0.17.1 to 0.19.0. (/work)");
    facts.plugin = null;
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
    $("folder").focus();
    cfg.folders = ["/somewhere/else"];
    await look();
    expect($("folder-rows").textContent).not.toContain("/somewhere/else");
    $("folder").blur();
    await look();
    expect($("folder-rows").textContent).toContain("/somewhere/else");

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
  it("follows the hash through all five pages", async () => {
    for (const id of ["general", "projects", "sandbox", "harnesses", "overview"]) {
      window.location.hash = "#" + id;
      await until(() => !$(id).hidden, "opened " + id);
      expect(window.document.querySelectorAll("section:not([hidden])")).toHaveLength(1);
      expect(first("nav [aria-current]").getAttribute("href")).toBe("#" + id);
    }
  });
  const save = async () => {
    $("save").click();
    await until(() => $("said").textContent === "Saved.", "save answered");
    await look();
  };
  it("finds among 1,240 projects in eight rows and saves either selection mode", async () => {
    facts.projects = Array.from({ length: 1240 }, (_, i) => "org/project-" + i);
    await look();
    $("only").click();
    type("find", "ORG/");
    expect($("matches").children.length).toBe(8);
    expect($("more").textContent).toContain("1,232 more match");
    type("find", "1239");
    first("#matches button").click();
    expect($("picked").textContent).toContain("org/project-1239");
    await save();
    expect(cfg.projects).toEqual(["org/project-1239"]);
    first("#picked button").click();
    await save();
    expect(cfg.projects).toEqual([]);
    $("every").click();
    await save();
    expect(cfg.projects).toBeNull();
    cfg.projects = facts.projects.slice(0, 12);
    $("find").blur();
    await look();
    expect($("picked").children.length).toBe(10);
    $("expand").click();
    expect($("picked").children.length).toBe(12);
    cfg.projects = null;
    await look();
  });
  async function open(id: string, answer: object) {
    reply = answer;
    const change = $("mchange-" + id);
    if (change.getAttribute("aria-expanded") === "true") change.click();
    change.click();
    await until(
      () => !!$("mfind-" + id) || !!first("#panel-" + id + " .models").textContent?.includes("try again."),
      "model answer",
    );
    expect(asked.at(-1)).toBe("/api/models?harness=" + id);
  }
  it("offers one Kiro default, explains what Kiro keeps and distinguishes failed help", async () => {
    await look();
    const levels = () => first("#panel-kiro .efforts");
    expect($("panel-kiro").textContent).toContain("default for this model outside Hypha");
    reply = { ok: true, ids: ["first"], efforts: ["low", "high"] };
    $("echange-kiro").click();
    await until(() => !!levels().textContent?.includes("high"), "Kiro levels");
    expect(levels().textContent).toBe("Its own defaultIn uselowUsehighUse");
    $("echange-kiro").click();
    reply = { ok: true, ids: ["first"] };
    $("echange-kiro").click();
    await until(() => !!levels().textContent?.includes("Could not read the effort levels from Kiro."), "failed help");
    expect($("etype-kiro")).toBeNull();
    $("echange-kiro").click();
  });
  it("takes a typed Grok effort and lets the owner return to the default", async () => {
    await look();
    reply = { ok: true, ids: ["example"], open: true };
    const openEffort = async () => {
      $("echange-grok").click();
      await until(() => !!$("etype-grok"), "typed effort");
    };
    await openEffort();
    expect($("panel-grok").textContent).toContain("Grok Build lists no effort levels");
    expect(first("#panel-grok .efforts").textContent).toStartWith("Its own defaultIn use");
    const apply = first("#panel-grok .efforts button");
    type("etype-grok", "  ");
    expect(apply.disabled).toBeTrue();
    type("etype-grok", " high ");
    apply.click();
    await save();
    expect(sent).toEqual({ efforts: { grok: "high" } });
    expect(JSON.parse(read()).efforts.grok).toBe("high");
    await openEffort();
    expect($("etype-grok").value).toBe("high");
    first("#panel-grok .efforts .row button").click();
    await save();
    expect(sent).toEqual({ efforts: { grok: "" } });
  });
  it("offers the union then follows the unsaved model and explains a reset", async () => {
    await look();
    expect($("echange-pi")).toBeNull();
    const panel = "#panel-codex ";
    const answer = { ok: true, ids: ["small", "large"], efforts: { small: ["low"], large: ["low", "xhigh"] } };
    reply = answer;
    $("echange-codex").click();
    const levels = () => first(panel + ".efforts");
    await until(() => !!levels().textContent?.includes("xhigh"), "union");
    expect(levels().children).toHaveLength(3);
    expect(levels().textContent).toStartWith("Its own defaultIn use");
    expect($("panel-codex").textContent).toContain(
      "Codex picks the model, so this list includes levels from every model it lists.",
    );
    first(panel + ".efforts .row:last-child button").click();
    expect($("changed").textContent).toBe("1 setting");
    expect(first(panel + "summary").textContent).toContain(" · xhigh");
    await save();
    expect(sent).toEqual({ efforts: { codex: "xhigh" } });
    await open("codex", answer);
    first(panel + ".models .rows button").click();
    expect($("panel-codex").textContent).toContain("small does not take xhigh");
    $("echange-codex").click();
    await until(() => !!levels().textContent?.includes("low"), "small levels");
    expect(levels().textContent).toBe("Its own defaultIn uselowUse");
    await save();
    expect(sent).toEqual({ models: { codex: "small" }, efforts: { codex: "" } });
    delete cfg.models.codex;
    await look();
  });
  it("asks for models on opening and narrows a closed list without accepting unknown names", async () => {
    const n = asked.length;
    await look();
    expect(asked.length).toBe(n);
    await open("codex", {
      ok: true,
      ids: Array.from({ length: 48 }, (_, i) => "choice-" + i),
      open: false,
      asked: "example",
    });
    const children = Array.from(first("#panel-codex .models").children);
    expect(children.map((x) => x.tagName)).toEqual(["INPUT", "DIV", "SMALL"]);
    expect(children[1]?.textContent).toStartWith("Its own default");
    expect(children[1]?.children[1]?.textContent).toContain("choice-0");
    expect(children[2]?.textContent).toContain("Read with example");
    expect(first("#panel-codex .models .rows").textContent).toContain("40 more");
    type("mfind-codex", "absent");
    expect(window.document.querySelectorAll("#panel-codex .models .rows button")).toHaveLength(0);
    type("mfind-codex", "choice-47");
    first("#panel-codex .models .rows button").click();
    await save();
    expect(cfg.models.codex).toBe("choice-47");
  });
  it("takes a typed name on an open list and shows failures and sign-in advice", async () => {
    await open("claude", { ok: true, ids: ["example"], open: true, asked: "example" });
    expect(first("#panel-claude .models").textContent).toContain("example");
    type("mfind-claude", '<name "typed">');
    first("#panel-claude .models .rows button").click();
    await save();
    expect(cfg.models.claude).toBe('<name "typed">');
    for (const message of [
      "The command failed. Please try again.",
      "Sign in to Codex's default account and try again.",
    ]) {
      await open("codex", { ok: false, message });
      expect(first("#panel-codex .models").textContent).toContain(message);
      expect($("mfind-codex")).toBeNull();
    }
    $("mchange-codex").click();
  });
  it("turns off a harness and keeps it available to turn back on", async () => {
    $("on-codex").click();
    await save();
    expect(cfg.harnesses).toEqual(Object.keys(facts.harnessDetails).filter((h) => h !== "codex"));
    expect($("on-codex").checked).toBe(false);
    $("on-codex").click();
    await save();
    expect(cfg.harnesses).toBeNull();
  });
  it("adds and removes a folder as text", async () => {
    const path = '/code/<b>"';
    type("folder", path);
    $("folder-add").click();
    await save();
    expect(cfg.folders).toContain(path);
    expect(first("#folder-rows b")).toBeNull();
    while ($("folder-rows").children.length) first("#folder-rows button").click();
    await save();
    expect(cfg.folders).toEqual([]);
  });
  it("saves the sandbox switch and each filesystem and network list", async () => {
    $("confine").click();
    for (const id of ["read", "write", "reach"]) {
      type(id, id);
      $(id + "-add").click();
    }
    await save();
    expect(cfg.confine).toMatchObject({ on: true, read: ["read"], write: ["write"], reach: ["reach"] });
  });
  it("counts settings once and discards edits on every page after a late answer", async () => {
    $("folder").blur();
    await look();
    let resume = () => {};
    stall = new Promise<void>((r) => (resume = r));
    const pending = look();
    await Bun.sleep(40);
    stall = null;
    const old = $("tasks").value,
      on = $("confine").checked;
    type("tasks", "9");
    type("tasks", "10");
    $("confine").click();
    $("on-codex").click();
    type("folder", "/other");
    $("folder-add").click();
    resume();
    await pending;
    expect($("changed").textContent).toBe("4 settings");
    expect($("tasks").value).toBe("10");
    expect($("confine").checked).toBe(!on);
    expect($("on-codex").checked).toBe(false);
    expect($("folder-rows").textContent).toContain("/other");
    $("discard").click();
    expect($("tasks").value).toBe(old);
    expect($("confine").checked).toBe(on);
    expect($("on-codex").checked).toBe(true);
    expect($("folder-rows").textContent).not.toContain("/other");
    expect($("savebar").hidden).toBe(true);
  });
  it("keeps channel and retention choices and leaves an unrelated change on disk alone", async () => {
    type("channel", "beta");
    type("days", "0");
    await save();
    expect([cfg.channel, cfg.limits.keepDays]).toEqual(["beta", 0]);
    type("days", "7");
    cfg.channel = "stable";
    await save();
    expect([cfg.channel, cfg.limits.keepDays]).toEqual(["stable", 7]);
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

  it("uses product names and plain menu counts while keeping ids as values", async () => {
    await look();
    expect(first('nav a[href="#harnesses"] b').outerHTML).toBe("<b>7</b>");
    expect(window.document.querySelectorAll("nav svg")).toHaveLength(5);
    expect($("lead").value).toBe("claude");
    for (const product of ["Claude Code", "Codex", "OpenCode", "Antigravity", "Kiro", "Grok Build", "Pi"]) {
      expect($("lead").textContent).toContain(product);
      expect($("panels").textContent).toContain("Lead tasks with " + product);
    }
  });
  it("shows a display name when supplied and otherwise only the hub address", async () => {
    facts.displayName = "Pat Example";
    await look();
    expect($("facts").textContent).toContain("Signed in asPat Example");
    facts.displayName = null;
    await look();
    expect($("facts").textContent).toContain("Signed in to the hub" + cfg.hub);
    expect($("facts").textContent).not.toContain("Signed in as");
  });

  it("writes only each edited key and restores the original bytes from every page", async () => {
    Object.assign(cfg, defaults(), { name: "mac", hub: "https://hub.example.test" });
    write();
    const original = read();
    const roundTrip = async (
      page: string,
      change: () => void | Promise<void>,
      undo: () => void | Promise<void>,
      patch: object,
      back: object,
      expected: object = patch,
    ) => {
      window.location.hash = "#" + page;
      await until(() => !$(page).hidden, "open " + page);
      window.document.activeElement?.blur();
      await look();
      await change();
      expect($("changed").textContent).toBe("1 setting");
      await save();
      expect(sent).toEqual(patch);
      expect(read()).toBe(JSON.stringify({ ...JSON.parse(original), ...expected }, null, 2));
      await undo();
      await save();
      expect(sent).toEqual(back);
      expect(read()).toBe(original);
    };
    const click = (id: string) => () => $(id).click();
    await roundTrip(
      "general",
      () => type("days", "8"),
      () => type("days", "7"),
      { limits: { keepDays: 8 } },
      { limits: { keepDays: 7 } },
      { limits: { tasks: 2, keepDays: 8 } },
    );
    await roundTrip(
      "overview",
      click("overviewWork"),
      click("overviewWork"),
      { available: true },
      { available: false },
    );
    const model = async (selector: string) => {
      await open("claude", { ok: true, open: true, asked: "example", ids: ["example"] });
      first("#panel-claude .models " + selector).click();
    };
    await roundTrip(
      "harnesses",
      () => model(".rows button"),
      () => model(".row button"),
      { models: { claude: "example" } },
      { models: { claude: "" } },
    );
    const work = () => first('#panel-claude input[data-harness][value="/work"]').click();
    await roundTrip(
      "harnesses",
      work,
      work,
      { accounts: { claude: ["default", "/work"] } },
      { accounts: { claude: null } },
    );
    await roundTrip(
      "harnesses",
      click("on-codex"),
      click("on-codex"),
      { harnesses: Object.keys(facts.harnessDetails).filter((h) => h !== "codex") },
      { harnesses: null },
    );
    await roundTrip("projects", click("only"), click("every"), { projects: [] }, { projects: null });
    await roundTrip(
      "projects",
      () => {
        type("folder", "/code");
        $("folder-add").click();
      },
      () => first("#folder-rows button").click(),
      { folders: ["/code"] },
      { folders: [] },
    );
    await roundTrip(
      "sandbox",
      () => {
        type("reach", "example.test");
        $("reach-add").click();
      },
      () => first("#reach-rows button").click(),
      { confine: { reach: ["example.test"] } },
      { confine: { reach: [] } },
      { confine: { ...cfg.confine, reach: ["example.test"] } },
    );
    await roundTrip(
      "sandbox",
      click("confine"),
      click("confine"),
      { confine: { on: true } },
      { confine: { on: false } },
      { confine: { ...cfg.confine, on: true } },
    );
  });
});
