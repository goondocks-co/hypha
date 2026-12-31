// The host's own page, on this machine only: what it is doing, what it takes, and the secrets it lends.
// Secrets are typed here and nowhere else, and no value is ever sent back to the page.
import { STYLE, header, menu, frame } from "@hypha/ui";
import { ICON } from "@hypha/protocol";
import { DEFAULT } from "./accounts";
import { CLOUD, CLOUD_SCRIPT, CLOUD_STYLE } from "./cloudview";
import type { Desk } from "./cloudpage";
import { underHome, type Config } from "./config";
import { driverFor, type harnessFacts } from "./drivers";
import type { Folder } from "./git";
import type { TaskPreview } from "./host";
import type { models } from "./models";
import { PRESETS, problem, put, remove, shown, type Secret } from "./secrets";
import type { Plugin } from "./claude-plugin";
import { isChannel } from "./update";

export interface PageDeps {
  /** The update command can change preferences while the page is open. */
  follow?(): void;
  cfg: Config;
  /** Keep a change the owner made. */
  save(c: Config): void;
  secretsDir: string;
  models: ReturnType<typeof models>;
  /** The person's machine in their own Cloudflare account, and setting one up. */
  cloud: Desk;
  /** What only the running host knows. */
  facts(): Promise<{
    displayName: string | null;
    projects: string[];
    folders: Folder[];
    /** Folders it was told to look in for projects and could not, and why. */
    unread: { folder: string; why: string }[];
    harnesses: string[];
    harnessDetails: ReturnType<typeof harnessFacts>["harnessDetails"];
    harnessVersions: ReturnType<typeof harnessFacts>["harnessVersions"];
    /**
     * Each harness's accounts found on this machine (accounts.ts): `key` is how one is kept in the settings,
     * `folder` where it is signed in from (null: the harness's own default folder), `signedIn` what the
     * harness last said of it (null: not asked, or it could not say).
     */
    accounts: {
      harness: string;
      name: string;
      key: string;
      folder: string | null;
      ticked: boolean;
      signedIn: boolean | null;
    }[];
    /** Harnesses installed here that could not start inside this machine's sandbox, and what was said. */
    unfit: { harness: string; why: string }[];
    /** Harnesses whose tasks could be held to their own sessions and are given all of the harness's folders here, and why. */
    wide: { harness: string; why: string }[];
    /** Why this machine cannot run git, and so takes no work (remotes.ts). Null when it can. */
    noGit: string | null;
    /** Projects whose remote this machine could not read with nobody present, and what git said. */
    unreached: { project: string; why: string }[];
    /** Projects whose remote would not take a push when tried, or refused the last one a task made, and what git said. */
    unpushed: { project: string; why: string }[];
    /** Why a task of the owner's that runs outside the sandbox opens no pull request on GitHub from here. Null when it can. */
    noPullRequest: string | null;
    cannotConfine: string | null;
    unlisted: string | null;
    /** The version this host is. */
    version: string;
    /** Whether the program keeps itself current and what its updater last did, in one line (auto.ts). */
    updates: string;
    /** What the last update said, when it could not be made. */
    updateFailed: string | null;
    /** Hypha's plugin in Claude Code as the updater last found it (claude-plugin.ts). Null: nothing to say. */
    plugin: Plugin | null;
    /** What to say while a newer program is in place and this host is still the old one. */
    newer: string | null;
    /** The release the hub said it is, and what to say when that is older than this program works with. */
    hub: string | null;
    hubOld: string | null;
    /** The tasks with a place here, those held until there is room, and those begun here that wait for an answer or for other tasks. */
    running: string[];
    waiting: string[];
    parked: string[];
    waitingTasks: ({ task: string } & TaskPreview)[];
    /**
     * Each task begun here: what leads it and on which account, the harness's own id for its session, the folder it works in, and
     * what to type there to take the session up by hand. Enough to find the work whatever has stopped.
     */
    tasks: (TaskPreview & {
      task: string;
      parked: boolean;
      harness: string;
      account?: string;
      session?: string;
      dir?: string;
      byHand?: string;
    })[];
  }>;
  /** Tell the hub at once when what this machine takes has changed. */
  changed(): void;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
const list = (v: unknown): string[] =>
  (Array.isArray(v) ? v : String(v ?? "").split(/[\n,]/)).map((x) => String(x).trim()).filter(Boolean);
const count = (v: unknown, least: number, most: number, otherwise: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(most, Math.max(least, n)) : otherwise;
};

/** The settings the page may change, taken from what it sent. Everything else in the configuration stays. */
function changes(cfg: Config, b: Record<string, any>): Config {
  const next: Config = structuredClone(cfg);
  if ("available" in b) next.available = b.available === true;
  // A folder is kept as the person meant it, so the running host looks where a restarted one would.
  if ("folders" in b) next.folders = list(b.folders).map(underHome);
  if ("projects" in b) next.projects = b.projects === null ? null : list(b.projects);
  if ("harnesses" in b) next.harnesses = b.harnesses === null ? null : list(b.harnesses);
  if (typeof b.lead === "string" && b.lead) next.lead = b.lead;
  // Per harness, the accounts ticked. A harness the page did not send stays as it was.
  if (b.accounts && typeof b.accounts === "object" && !Array.isArray(b.accounts))
    for (const [h, l] of Object.entries(b.accounts)) {
      // An empty list allows no account. Null restores the implicit default.
      if (l === null) delete next.accounts[h];
      else next.accounts[h] = [...new Set(list(l).map(underHome))];
    }
  if ("pool" in b) next.pool = b.pool === true;
  if ("browser" in b) next.browser = b.browser === true;
  if (b.agent) {
    if ("on" in b.agent) next.agent.on = b.agent.on === true;
    if (typeof b.agent.model === "string") next.agent.model = b.agent.model.trim().slice(0, 100);
  }
  if ("askInSlack" in b) next.askInSlack = b.askInSlack === true;
  if ("autoUpdate" in b) next.autoUpdate = b.autoUpdate === true;
  if (isChannel(b.channel)) next.channel = b.channel;
  if (b.limits && Object.hasOwn(b.limits, "tasks")) {
    // A page from before may still send a sum of dollars and a number of minutes without the hub: neither is kept.
    next.limits = { ...cfg.limits, tasks: Math.round(count(b.limits.tasks, 1, 16, cfg.limits.tasks)) };
  }
  if (Number.isInteger(b.limits?.keepDays) && b.limits.keepDays >= 0 && b.limits.keepDays <= 90)
    next.limits.keepDays = b.limits.keepDays;
  if (b.confine) {
    next.confine = { ...cfg.confine, ...("on" in b.confine && { on: b.confine.on === true }) };
    if ("reach" in b.confine) next.confine.reach = list(b.confine.reach);
    for (const k of ["read", "write", "sockets"] as const)
      if (k in b.confine) next.confine[k] = list(b.confine[k]).map(underHome);
  }
  return next;
}

export function serve(d: PageDeps, port: number): ReturnType<typeof Bun.serve> {
  const server = Bun.serve({
    port,
    hostname: "127.0.0.1",
    async fetch(req) {
      const u = new URL(req.url),
        here = [`127.0.0.1:${server.port}`, `localhost:${server.port}`];
      // Only this machine's own browser, on this page. A name that merely points here, or another site's script, is refused.
      if (!here.includes(req.headers.get("host") ?? "")) return new Response("Not this page", { status: 403 });
      if (req.method !== "GET") {
        const origin = req.headers.get("origin") ?? "";
        if (
          !here.some((h) => origin === `http://${h}`) ||
          !(req.headers.get("content-type") ?? "").startsWith("application/json")
        )
          return new Response("Not from this page", { status: 403 });
      }

      if (u.pathname === "/" && req.method === "GET")
        return new Response(HTML, {
          headers: {
            "content-type": "text/html; charset=utf-8",
            "cache-control": "no-store",
            "content-security-policy":
              "default-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
          },
        });
      if (u.pathname === "/api/state" && req.method === "GET") {
        // Said in words when it cannot be put together: the page shows them, and keeps Save shut until it can.
        try {
          const facts = await d.facts();
          // A saved default or a running task may outlast the installed command.
          const other = [
            d.cfg.lead,
            ...facts.harnesses,
            ...[...facts.accounts, ...facts.tasks, ...facts.unfit, ...facts.wide].map((x) => x.harness),
          ];
          return json({
            config: d.cfg,
            ...facts,
            effortOptions: Object.fromEntries(
              [...Object.keys(facts.harnessDetails), ...other].flatMap((id) => {
                const effort = driverFor(id)?.models?.effort;
                if (!effort) return [];
                const { perModel, inId, read, note } = effort;
                return [[id, { perModel, inId: inId?.source, typed: !read, note }]];
              }),
            ),
            otherProducts: Object.fromEntries(
              other.filter((id) => !facts.harnessDetails[id]).map((id) => [id, driverFor(id)?.product ?? id]),
            ),
            secrets: shown(d.secretsDir),
            presets: Object.keys(PRESETS),
            cloud: d.cloud.now(),
          });
        } catch (e) {
          return json({ ok: false, message: String((e as Error)?.message ?? e).slice(0, 300) }, 500);
        }
      }

      if (u.pathname === "/api/models" && req.method === "GET")
        return json(await d.models.forHarness(u.searchParams.get("harness") ?? ""));

      if (u.pathname === "/api/cloud" && req.method === "GET") return json(d.cloud.now());

      const body = req.method === "GET" ? {} : ((await req.json().catch(() => null)) as Record<string, any> | null);
      if (!body) return json({ ok: false, message: "That was not readable." }, 400);
      if (u.pathname === "/api/config" && req.method === "POST") {
        d.follow?.();
        const next = changes(d.cfg, body);
        const touched = new Set<string>();
        if (body.models && typeof body.models === "object" && !Array.isArray(body.models)) {
          for (const [harness, value] of Object.entries(body.models)) {
            const driver = driverFor(harness);
            if (!driver)
              return json({ ok: false, message: "Choose a harness this host supports before saving its model." }, 400);
            if (typeof value !== "string") continue;
            touched.add(harness);
            const model = value.trim();
            if (!model) {
              delete next.models[harness];
              continue;
            }
            const list = d.models.known(harness);
            if (list && !list.open && !list.ids.includes(model)) {
              const name = driver.product;
              return json({ ok: false, message: `${name} lists no model named ${model}.` }, 400);
            }
            next.models[harness] = model;
          }
        }
        if (body.efforts && typeof body.efforts === "object" && !Array.isArray(body.efforts)) {
          for (const [id, value] of Object.entries(body.efforts)) {
            if (!driverFor(id))
              return json({ ok: false, message: "Choose a harness this host supports before saving its effort." }, 400);
            if (typeof value !== "string") return json({ ok: false, message: "Choose an effort from the list." }, 400);
            const level = value.trim();
            if (level) next.efforts[id] = level;
            else delete next.efforts[id];
            touched.add(id);
          }
        }
        // A model change alone can leave a saved level that the new model cannot use.
        for (const id of touched) {
          const level = next.efforts[id];
          if (!level) continue;
          const model = next.models[id],
            driver = driverFor(id)!;
          const answer = d.models.known(id)?.efforts;
          let levels;
          if (Array.isArray(answer)) levels = answer;
          else if (answer && !model) levels = Object.values(answer).flat();
          else if (answer && model && Object.hasOwn(answer, model)) levels = answer[model];
          if ((model && driver.models?.effort?.inId?.test(model)) || (levels && !levels.includes(level))) {
            return json(
              {
                ok: false,
                message: `${model || driver.product} does not take ${level}. Choose another effort or use its own default.`,
              },
              400,
            );
          }
        }
        Object.assign(d.cfg, next); // the running host reads these same settings
        d.save(d.cfg);
        d.changed();
        return json({ ok: true });
      }
      if (u.pathname === "/api/cloud" && req.method === "POST") {
        // Cloudflare and the machine there may take longer to answer than a connection may otherwise be quiet.
        server.timeout(req, 130);
        return json(await d.cloud.act(body));
      }
      if (u.pathname === "/api/secrets" && req.method === "POST") {
        const only = typeof body.only === "string" && PRESETS[body.only] ? PRESETS[body.only]! : list(body.only);
        const projects = list(body.projects);
        const s: Secret = {
          name: String(body.name ?? "").trim(),
          host: String(body.host ?? "")
            .trim()
            .toLowerCase(),
          value: String(body.value ?? ""),
          projects: projects.length ? projects : null,
          ...(only.length && { only }),
        };
        const why = problem(s);
        if (why) return json({ ok: false, message: why }, 400);
        put(d.secretsDir, s);
        d.changed();
        return json({ ok: true });
      }
      if (u.pathname === "/api/secrets" && req.method === "DELETE") {
        const projects = list(body.projects);
        const ok = remove(d.secretsDir, String(body.name ?? ""), projects.length ? projects : null);
        d.changed();
        return json({ ok });
      }
      return new Response("Not found", { status: 404 });
    },
  });
  return server;
}

const top = header("This host", "", '<span class="end" id="pill"></span>');
const nav = menu(
  [
    { label: "Overview", href: "#overview", path: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z", count: 0 },
    { label: "Harnesses", href: "#harnesses", path: "M3 4h18v16H3zM6 8l4 4-4 4M12 16h6", count: 0 },
    { label: "Projects", href: "#projects", path: "M2 5h8l2 3h10v12H2z", count: 0 },
    { label: "Sandbox", href: "#sandbox", path: "M12 2l9 4v6q0 6-9 10-9-4-9-10V6zM8 12l3 3 5-6" },
    { label: "Cloud host", href: "#cloud", path: "M6 18h11a4 4 0 0 0 1-7.9 6 6 0 0 0-11.6-1.6A4.8 4.8 0 0 0 6 18z" },
    { label: "General", href: "#general", path: "M3 7h4m4 0h10M3 17h10m4 0h4M7 4h4v6H7zM13 14h4v6h-4z" },
  ],
  "Settings",
);
const toggle = (id: string, title: string, hint: string) =>
  `<label class="switch"><input type="checkbox" id="${id}"><b>${title}</b><span class="hint">${hint}</span></label>`;
const listField = (
  id: string,
  label: string,
  example: string,
) => `<div class="field"><div class="rows" id="${id}-rows"></div>
<div class="row"><input class="grow" type="text" id="${id}" placeholder="${example}" aria-label="${label}" autocomplete="off"><button id="${id}-add" aria-label="${label}">Add</button></div></div>`;

const content = `
<p class="bad" role="alert" id="warn"></p>
<div id="settings" hidden>
<section id="overview">
<div><h1>Overview</h1><p class="dim">What this host is doing now, and what needs you.</p></div>
<div class="card box lift"><div class="facts" id="facts"></div><div id="begun"></div>
${toggle("overviewWork", "Take work", "You can also change this in General.")}</div>
<div class="row" id="attention"><h2>Needs attention</h2><button class="end" id="again">Look again</button><small role="status" id="checking"></small></div><div id="issues"></div>
</section>
<section id="harnesses" hidden>
<div><h1>Harnesses</h1><p class="dim">Choose which coding agents can lead tasks on this host.</p></div>
<div class="card box"><div class="field"><label for="lead">Default harness</label><select id="lead"></select>
<span class="hint">Leads a task that names no harness. Choose another default before turning this one off.</span></div></div>
<div id="panels"></div>
</section>
<section id="projects" hidden>
<div><h1>Projects</h1><p class="dim">Where this host finds your checkouts, and which of them it takes work on.</p></div>
<div class="card box"><div class="row"><h2>Folders</h2><span class="end dim" id="found"></span></div>
${listField("folder", "Add a folder", "/Users/you/code")}
<p class="hint">A project is a checkout with a remote, in the folder or one level down. Save changes to look again.</p></div>
<div class="card box"><h2>Take work on</h2>
<div class="row" role="group" aria-label="Take work on"><button id="every">Every project found</button><button id="only">Only the ones I pick</button></div>
<p id="mode" class="hint"></p>
<div class="field"><input type="search" id="find" aria-label="Find a project" placeholder="Find a project by name">
<div id="matches" class="rows"></div><small role="status" id="more"></small></div>
<div class="field" id="selection"><b id="total"></b><div class="rows" id="picked"></div><button id="expand"></button></div></div>
</section>
<section id="sandbox" hidden>
<div><h1>Sandbox</h1><p class="dim">Limit filesystem and network access for sandboxed tasks.</p></div>
<div class="card box"><h2>Which tasks run in the sandbox</h2>
<p>Tasks from other people and every task on a pool's host always run in the sandbox.</p>
${toggle("confine", "Sandbox my own tasks too", "Off, your tasks run as you do, with full access to your files, sign-ins and network.")}</div>
<div class="card box"><h2>Filesystem access</h2>
<h3>Read and write</h3><p class="hint">Each task has its own working directory and temporary folder. Add other folders it can change here.</p>
${listField("write", "Add a folder to read and write", "/Users/you/shared-cache")}
<h3>Read only</h3><p class="hint">The task can already read system files and installed programs.</p>
${listField("read", "Add a folder to read", "/Users/you/reference")}</div>
<div class="card box"><h2>Network access</h2><h3>Allowed domains</h3>
<p class="hint">A task can already reach its harness's service, this hub and the domain of each secret it is lent.</p>
${listField("reach", "Add an allowed domain", "registry.npmjs.org or *.example.com")}</div>
<div class="card box"><div class="row"><h2>Secrets</h2><small class="end">Saved as you add or remove them</small></div>
<p class="hint">A sandboxed task holds a placeholder. This host puts the value on requests to the one domain it is for. Other people's tasks run on keys you add here and are billed to those keys.</p>
<div id="secrets" class="rows"></div>
<details id="newSecret"><summary>Add a secret</summary>
<div class="box">
<div class="two"><label>Name<input type="text" id="sname" placeholder="GITHUB_TOKEN" autocomplete="off"></label>
<label>Domain it is sent to<input type="text" id="shost" placeholder="api.github.com" autocomplete="off"></label></div>
<label>Value<input type="password" id="svalue" autocomplete="off"></label>
<small>Kept in a file only you can read. Never shown again or sent to the hub.</small>
<div class="two"><label>Projects<input type="text" id="sprojects" placeholder="All projects"><small>Leave blank for all, or separate owner/name pairs with commas.</small></label>
<label>Scope<select id="sonly"></select></label></div>
<small>For pull requests, lend a key for api.github.com limited to reading the project and opening pull requests.</small>
<div><button class="go" id="add">Add secret</button></div></div></details>
<span role="status" id="ssaid"></span></div>
</section>
${CLOUD}
<section id="general" hidden>
<div><h1>General</h1><p class="dim">Whether this host takes work, how much, and how it keeps itself current.</p></div>
<div class="card box"><h2>Work</h2>
${toggle("available", "Take work", "Off, this host stays listed and is given nothing.")}
<div class="two"><div class="field"><label for="tasks">Tasks at once</label><input type="number" id="tasks" min="1" max="16">
<small>A task waiting for an answer gives up its place so another can run.</small></div>
<div class="field"><label for="days">Days a failed task's branch is kept</label><input type="number" id="days" min="0" max="90">
<small>A failed or stopped task's branch stays on the remote this long.</small></div></div></div>
<div class="card box"><h2>Questions for you</h2>
${toggle("askInSlack", "Ask me in Slack when a session needs me", "Send me a direct message when a session ends a turn with a question or waits 20 seconds for an answer or approval. Include the command, file changes or other tool input I need to review.")}</div>
<div class="card box"><h2>Browser</h2>
${toggle("browser", "Let agents here use your browser", "For your own work only, through the extension Claude Code or Codex has for Chrome, Brave and Edge, signed in as you are. Your agents on other hosts see it and can pass a step here that they cannot do.")}</div>
<div class="card box"><h2>Messages to this host</h2>
${toggle("agent", "Answer them", "One agent on your default harness answers you and your other agents: what this host can do, what is going on here, and work you want started. It runs only when something arrives. Off when this host takes no work, is a pool's, or sandboxes your own tasks.")}
<div class="field"><label for="agentModel">Its model</label><input type="text" id="agentModel" placeholder="The one your default harness uses" autocomplete="off">
<small>Its turns are short, so a smaller model does.</small></div></div>
<div class="card box"><h2>Updates</h2>
${toggle("auto", "Keep hypha-host current by itself", "It looks at most once a day and updates when no task is running or waiting. Off, it changes only when you run hypha-host update.")}
<div class="field"><label for="channel">Releases to follow</label><select id="channel"><option value="stable">Stable</option><option value="beta">Stable, betas and release candidates</option></select></div></div>
<div class="card box"><h2>Shared host</h2>
${toggle("pool", "This is a pool's host", "Every task, yours included, runs in the sandbox on a key kept here. None uses your sign-in.")}</div>
</section></div>
<div id="savebar" class="card row" role="status" hidden><span><b id="said"></b> <span id="changed" class="dim"></span></span>
<button id="discard" hidden>Discard</button><button class="go" id="save" disabled>Save changes</button></div>`;

const HTML = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Hypha host</title>${ICON}
<style>${STYLE}
body{padding-bottom:10rem}
#settings{max-width:57rem}
html{scroll-padding-bottom:10rem}
nav a:focus-visible{outline-offset:-3px}
nav a[aria-current]:focus-visible{outline-color:var(--primary)}
input::placeholder{color:var(--muted);opacity:1}
.reasons{white-space:pre-wrap;max-height:18rem;overflow:auto}
#savebar:has(#discard[hidden]) button{display:none}
#pill{font-weight:600;border:1px solid currentColor;border-radius:2rem;padding:.3rem .8rem}
section,.box,#panels,#issues,.picks{display:grid;gap:1.1rem;grid-template-columns:minmax(0,1fr)}
.box,summary{padding:1.15rem 1.25rem}
.lift{box-shadow:6px 7px var(--shadow)}
.facts,.kv{display:grid;grid-template-columns:repeat(auto-fit,minmax(12rem,1fr));gap:1rem}
.kv{padding:1rem;border-radius:8px;background:var(--well)}
summary{font-size:1rem}
summary small,.facts small{display:block}
summary small{margin-left:1.2rem}
details[open]>summary{border-bottom:1px solid var(--line)}
#newSecret summary,#begun summary{padding:.6rem 0}
#newSecret .box{padding:1rem 0 0}
#begun>.row{border-top:1px solid var(--line);padding:.7rem 0}
button[aria-pressed=true]{background:var(--go);color:var(--primary)}
.row input[type=text]{flex:1 1 12rem;width:auto}
input[type=number]{max-width:7rem}
#channel,#lead{max-width:23rem}
.rows button{padding:.3rem .7rem}
.row code,.row .grow{flex:1 1 10rem}
#savebar{position:fixed;z-index:1;bottom:1rem;left:50%;transform:translateX(-50%);padding:.8rem 1rem;width:max-content;max-width:95vw;box-shadow:0 8px 24px #140e1944;border-color:var(--amber);justify-content:center}
@media(max-width:800px){.box,summary{padding:1rem}button{min-height:2.6rem}}
${CLOUD_STYLE}
</style>
${frame(top, nav, content)}
<script>
const $ = (id) => document.getElementById(id);
const send = async (method, path, body) =>
  (await fetch(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json();
function el(tag, cls, ...children) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  e.append(...children);
  return e;
}
function button(label, action, name = label) {
  const b = el("button", "", label);
  b.setAttribute("aria-label", name);
  b.onclick = action;
  return b;
}
function copier(text, name) {
  return button(
    "Copy",
    async (e) => {
      const b = e.currentTarget;
      try {
        await navigator.clipboard.writeText(text);
        b.textContent = "Copied";
      } catch {
        b.textContent = "Copy manually";
      }
    },
    name,
  );
}
function option(label, value) {
  const o = el("option", "", label);
  o.value = value;
  return o;
}
const links = [...document.querySelectorAll("nav a")];
function route() {
  const current = links.find((a) => a.hash === location.hash) || links[0];
  for (const a of links) {
    if (a === current) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
    $(a.hash.slice(1)).hidden = a !== current;
  }
  current.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  window.scrollTo(0, 0);
}
addEventListener("hashchange", route);
route();
function badge(page, n) {
  const count = links.find((a) => a.hash === "#" + page).querySelector("b");
  count.hidden = n == null;
  count.textContent = n == null ? "" : String(n);
}
const product = (id) => state.harnessDetails[id]?.product ?? state.otherProducts[id] ?? id;
let state,
  loaded = false,
  dirty = false,
  rev = 0,
  asked = 0,
  listed = "",
  saving = false;
let folders,
  picked,
  every,
  expanded = false,
  installed,
  enabled,
  models,
  efforts,
  baseline,
  timer;
const access = {};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
// Compare individual settings with the form we filled, even when a poll has since reported other settings.
function values() {
  const accounts = {};
  for (const b of document.querySelectorAll("#panels input[data-harness]")) {
    const list = (accounts[b.dataset.harness] ??= []);
    if (b.checked) list.push(b.value);
  }
  return {
    available: $("available").checked,
    pool: $("pool").checked,
    browser: $("browser").checked,
    agent: { on: $("agent").checked, model: $("agentModel").value.trim() },
    askInSlack: $("askInSlack").checked,
    autoUpdate: $("auto").checked,
    channel: $("channel").value,
    limits: { tasks: $("tasks").value, keepDays: $("days").value },
    confine: { on: $("confine").checked, ...access },
    folders,
    projects: every ? null : picked,
    lead: $("lead").value,
    enabled,
    models,
    efforts,
    accounts,
  };
}
// The same patch drives the count and the save. A displayed default need never become an explicit choice.
function patch(now) {
  const body = {};
  for (const [key, value] of Object.entries(now)) {
    if (same(value, baseline[key])) continue;
    if (key === "enabled") {
      const absent = (state.config.harnesses || []).filter((h) => !installed.includes(h));
      body.harnesses = installed.every((h) => value[h]) ? null : [...absent, ...installed.filter((h) => value[h])];
    } else if (["limits", "confine", "agent", "accounts", "models", "efforts"].includes(key)) {
      const changed = {};
      for (const [field, v] of Object.entries(value)) {
        if (same(v, baseline[key][field])) continue;
        if (key === "limits") changed[field] = Number(v);
        else if (key === "accounts" && same(v, [${JSON.stringify(DEFAULT)}])) changed[field] = null;
        else changed[field] = v;
      }
      if (Object.keys(changed).length) body[key] = changed;
    } else body[key] = value;
  }
  return body;
}
function edited() {
  rev++;
  const n = Object.keys(patch(values())).length;
  dirty = n > 0;
  clearTimeout(timer);
  $("savebar").hidden = $("discard").hidden = !dirty;
  $("changed").textContent = n ? n + (n === 1 ? " setting" : " settings") : "";
  $("said").textContent = n ? "Changes not saved yet." : "";
}
const typing = () =>
  document.activeElement?.matches("#settings :is(input,select,button,summary)") ||
  !!document.querySelector(".models:not([hidden]), .efforts:not([hidden])");
async function load(all = false) {
  // A later request wins even if this answer gets here first.
  const at = rev,
    mine = ++asked,
    turn = ++cloudAsked;
  try {
    const r = await fetch("/api/state"),
      got = await r.json().catch(() => null);
    if (mine !== asked) return;
    if (!r.ok || !got?.config) throw new Error(got?.message || "The host answered " + r.status);
    state = got;
    $("warn").textContent = "";
    overview();
    secrets();
    cloudNow(got.cloud, turn);
    if (!loaded || (all && at === rev) || (!dirty && !typing() && !saving)) fill();
    loaded = true;
    $("settings").hidden = false;
    if (!saving) $("save").disabled = false;
  } catch (e) {
    if (mine === asked)
      $("warn").textContent =
        "This page could not read the host's settings. " + e.message + ". It tries again every 15 seconds.";
  }
}
function fact(label, value, detail = "") {
  return el("div", "", el("span", "cap", label), el("strong", "", value), el("small", "", detail));
}
function hubLink(address) {
  const a = el("a", "", address.split("://").pop());
  a.href = address;
  return a;
}
// Saving an empty change asks the running host to repeat its checks without sending the draft.
$("again").onclick = async () => {
  try {
    const r = await send("POST", "/api/config", {});
    $("checking").textContent = r.ok ? "Checks requested. Results refresh every 15 seconds." : r.message;
    load();
  } catch {
    $("checking").textContent = "Could not request checks.";
  }
};
function overview() {
  const c = state.config;
  const context = document.querySelector(".context");
  context.replaceChildren(context.firstElementChild, c.name);
  const blocked = state.noGit || state.unlisted || (state.cannotConfine && (c.pool || c.confine.on));
  $("pill").textContent = blocked ? "Cannot take work" : c.available ? "Taking work" : "Not taking work";
  $("pill").className = "end " + (blocked ? "bad" : c.available ? "ok" : "dim");
  $("facts").replaceChildren(
    ...(state.displayName ? [fact("Signed in as", state.displayName)] : []),
    fact(state.displayName ? "Hub" : "Signed in to the hub", c.hub ? hubLink(c.hub) : "", state.hub ? "Hypha " + state.hub : ""),
    fact("This program", "hypha-host " + state.version, state.updates),
    ...(state.plugin
      ? [
          fact(
            "Claude Code plugin",
            { current: "Current", updated: "Updated", left: "Left as it is", failed: "Not updated", ahead: "Ahead" }[
              state.plugin.state
            ],
            state.plugin.line.replace("Claude Code plugin: ", ""),
          ),
        ]
      : []),
  );
  const tasks = new Map([...state.tasks, ...state.waitingTasks].map((t) => [t.task, t]));
  const rows = [];
  for (const [label, ids] of [
    ["Working", state.running],
    ["Parked", state.parked],
    ["Waiting", state.waiting],
  ]) {
    for (const id of ids) {
      const t = tasks.get(id) || {};
      const info = el(
        "div",
        "grow",
        el("div", "", t.ask || ""),
        el("span", "tag", label),
        " " + [t.project, t.harness && product(t.harness), t.account].filter(Boolean).join(" · "),
      );
      if (t.harness) {
        const hand = el(
          "details",
          "",
          el("summary", "", "Take it up yourself"),
          el("p", "dim", t.session ? "Session " + t.session : "No session yet"),
        );
        if (t.dir) hand.append(el("p", "", t.dir));
        if (t.dir && t.byHand)
          hand.append(
            el("code", "", t.byHand),
            " ",
            copier(t.byHand, "Copy command for " + id),
          );
        info.append(hand);
      }
      rows.push(el("div", "row", el("span", "id", id), info));
    }
  }
  if (!rows.length)
    rows.push(el("p", "dim", c.available ? "Nothing is running." : "Turn on Take work when this host is ready."));
  refresh("begun", rows);
  const issues = [];
  function issue(title, reason, hint = "", page) {
    if (!reason || !reason.length) return;
    const list = Array.isArray(reason);
    const body = el("div", "box");
    if (hint) body.append(el("p", "", hint));
    if (list) {
      const reasons = el(
        "code",
        "reasons",
        reason.map((x) => (x.folder || x.project || product(x.harness)) + " — " + x.why).join("\\n"),
      );
      if (reason.length > 6) {
        reasons.tabIndex = 0;
        reasons.setAttribute("aria-label", title);
      }
      body.append(reasons);
    } else body.append(el("p", "", reason));
    if (page) {
      const a = el("a", "", "Open " + page);
      a.href = "#" + page.toLowerCase();
      body.append(a);
    }
    issues.push(
      el(
        "details",
        "card",
        el("summary", "", el("span", "count warn", list ? String(reason.length) : "!"), " " + title),
        body,
      ),
    );
  }
  issue(
    "This host cannot run git",
    state.noGit,
    "It takes no work. Install git or put it on the host's PATH. It checks every minute.",
  );
  issue("Host not listed", state.unlisted);
  issue("Hub needs an update", state.hubOld);
  issue("Update failed", state.updateFailed);
  issue("Claude Code plugin was not updated", state.plugin?.state === "failed" ? state.plugin.line : null);
  issue("Claude Code plugin is ahead of this program", state.plugin?.state === "ahead" ? state.plugin.line : null);
  issue("A newer program is waiting", state.newer);
  issue(
    "This host cannot sandbox tasks",
    state.cannotConfine,
    "Only your own tasks outside the sandbox can run here.",
    "Sandbox",
  );
  issue("Folders could not be read", state.unread, "Check the paths or remove them.", "Projects");
  issue(
    "Project remotes cannot be read",
    state.unreached,
    "Tasks for these projects would fail. Give git a sign-in that works unattended.",
    "Projects",
  );
  issue(
    "Projects cannot be pushed",
    state.unpushed,
    "Tasks run but their commits stay here. For GitHub run gh auth login and gh auth setup-git, then look again.",
    "Projects",
  );
  issue(
    "No pull requests outside the sandbox",
    state.noPullRequest,
    "Branches still go to the remote. Install gh and run gh auth login.",
  );
  issue("Harnesses cannot start in the sandbox", state.unfit, "They lead no sandboxed tasks.", "Harnesses");
  issue(
    "Tasks have wider filesystem access",
    state.wide,
    "These tasks can read and write all their harness's folders.",
    "Harnesses",
  );
  issue(
    "Accounts signed out",
    state.accounts
      .filter((a) => a.signedIn === false)
      .map((a) => ({ harness: a.harness, why: a.name + " is signed out. No task runs on it." })),
    "",
    "Harnesses",
  );
  const cloud = state.cloud.machine;
  issue(
    "The cloud host is not set up to the end",
    cloud?.pending && !state.cloud.job && !state.cloud.elsewhere ? "It stopped part-way. Go on with it or take it away." : null,
    "",
    "Cloud",
  );
  issue("The cloud host could not be updated", cloud?.behind ? cloud.behind + " It goes on as it was." : null, "", "Cloud");
  issue(
    "The cloud host's sign-in is ending",
    cloud?.claudeEnds && cloudDays(cloud.claudeEnds) <= 30 ? "Its Claude Code token is good until " + cloud.claudeEnds + "." : null,
    "",
    "Cloud",
  );
  $("attention").hidden = !issues.length;
  refresh("issues", issues);
  badge("overview", issues.length || null);
}
// A look at the host should leave open explanations and the keyboard's place alone.
function refresh(id, rows) {
  const root = $(id);
  if (root.textContent === rows.map((r) => r.textContent).join("")) return;
  const key = (d) => d.closest(".row")?.querySelector(".id")?.textContent || d.querySelector("summary").textContent;
  const open = [...root.querySelectorAll("details[open]")].map(key);
  root.replaceChildren(...rows);
  for (const d of root.querySelectorAll("details")) d.open = open.includes(key(d));
}
function list(id, items, note = () => "") {
  const input = $(id);
  function draw() {
    $(id + "-rows").replaceChildren(
      ...items.map((x, i) =>
        el(
          "div",
          "row",
          el("code", "grow", x),
          el("small", "", note(x)),
          button(
            "Remove",
            () => {
              items.splice(i, 1);
              draw();
              edited();
              input.focus();
            },
            "Remove " + x,
          ),
        ),
      ),
    );
  }
  const add = () => {
    const v = input.value.trim();
    if (!v) return;
    if (!items.includes(v)) {
      items.push(v);
      draw();
      edited();
    }
    input.value = "";
    input.focus();
  };
  $(id + "-add").onclick = add;
  input.onkeydown = (e) => {
    if (e.key === "Enter") add();
  };
  draw();
}
// The first few projects of this machine that a few letters find, one named exactly so first of all.
function matching(text) {
  const q = text.trim().toLowerCase();
  const hits = q ? state.projects.filter((p) => p.toLowerCase().includes(q)) : [];
  const exact = hits.findIndex((p) => p.toLowerCase() === q);
  if (exact >= 8) hits.unshift(...hits.splice(exact, 1));
  const more = hits.length - 8;
  return {
    hits: hits.slice(0, 8),
    note:
      more > 0
        ? more.toLocaleString("en-US") + " more match. Keep typing to narrow it."
        : q && !hits.length
          ? "No project found."
          : "",
  };
}
function projects() {
  const names = new Set(picked.map((p) => p.toLowerCase()));
  const flags = new Map([
    ...state.unpushed.map((x) => [x.project, "No push"]),
    ...state.unreached.map((x) => [x.project, "Cannot read"]),
  ]);
  function row(p, control) {
    const flag = el("a", "warn", flags.get(p) || "");
    if (flags.has(p)) flag.href = "#overview";
    return el("div", "row", el("code", "grow", p), flag, control);
  }
  badge("projects", every ? state.projects.length : picked.length);
  $("found").textContent = state.projects.length.toLocaleString("en-US") + " found";
  $("every").setAttribute("aria-pressed", String(every));
  $("only").setAttribute("aria-pressed", String(!every));
  $("selection").hidden = every;
  $("mode").textContent = !state.projects.length
    ? "Add a folder and save changes to find projects."
    : every
      ? "Includes new checkouts as they appear."
      : "Only projects you add below are taken.";
  const { hits, note } = matching($("find").value);
  $("matches").replaceChildren(
    ...hits.map((p) =>
      row(
        p,
        every
          ? "Taken"
          : names.has(p.toLowerCase())
            ? "Added"
            : button(
                "Add",
                () => {
                  picked.push(p);
                  projects();
                  edited();
                  $("find").focus();
                },
                "Add " + p,
              ),
      ),
    ),
  );
  $("more").textContent = note;
  $("total").textContent = picked.length + " picked";
  $("picked").replaceChildren(
    ...(every ? [] : expanded ? picked : picked.slice(0, 10)).map((p) =>
      row(
        p,
        button(
          "Remove",
          () => {
            picked = picked.filter((x) => x !== p);
            projects();
            edited();
            $("find").focus();
          },
          "Remove " + p,
        ),
      ),
    ),
  );
  $("expand").hidden = picked.length <= 10;
  $("expand").textContent = expanded ? "Show the first 10" : "Show all " + picked.length;
}
$("find").oninput = projects;
$("every").onclick = () => {
  every = true;
  projects();
  edited();
};
$("only").onclick = () => {
  every = false;
  projects();
  edited();
};
$("expand").onclick = () => {
  expanded = !expanded;
  projects();
};
function picker(id, describe) {
  const option = state.effortOptions[id];
  const reason = el("small", "");
  reason.setAttribute("role", "status");
  const note = () =>
    option?.perModel && !models[id]
      ? product(id) + " picks the model, so this list includes levels from every model it lists."
      : option?.note || "";
  reason.textContent = note();
  function levels(reply) {
    if (option?.inId && new RegExp(option.inId).test(models[id])) return [];
    const all = reply?.efforts;
    if (!all || Array.isArray(all)) return all;
    if (!models[id]) return [...new Set(Object.values(all).flat())];
    return Object.hasOwn(all, models[id]) ? all[models[id]] : null;
  }
  const effort = option && field("Effort", efforts, "e");
  const model = field("Model", models, "m");
  if (!effort) return model.box;
  effort.box.append(reason);
  return el("div", "picks", model.box, effort.box);

  function field(label, values, prefix) {
    const isEffort = values === efforts;
    const now = el("span", "grow", values[id] || "Its own default");
    const panel = el("div", isEffort ? "field efforts" : "field models");
    panel.hidden = true;
    let request = 0;
    const change = button(
      "Change",
      async () => {
        const mine = ++request;
        panel.hidden = !panel.hidden;
        change.textContent = panel.hidden ? "Change" : "Close";
        change.setAttribute("aria-expanded", String(!panel.hidden));
        if (panel.hidden) return;
        let reply;
        const use = (m) => {
          values[id] = m;
          reason.textContent = note();
          if (!isEffort && effort) {
            const choices = levels(reply);
            if (efforts[id] && choices && !choices.includes(efforts[id])) {
              reason.textContent = (m || product(id)) + " does not take " + efforts[id] + ". " + note();
              efforts[id] = "";
              effort.now.textContent = "Its own default";
            }
            if (!effort.panel.hidden) effort.change.click();
          }
          now.textContent = m || "Its own default";
          describe();
          change.click();
          change.focus();
          edited();
        };
        const row = (label, m) =>
          el(
            "div",
            "row",
            el("span", "grow", label),
            values[id] === m ? "In use" : button("Use", () => use(m), "Use " + label),
          );
        const hint = el("small", "", "Asking " + product(id) + "…");
        hint.setAttribute("role", "status");
        const own = row("Its own default", "");
        panel.replaceChildren(own, hint);
        try {
          reply = await (await fetch("/api/models?harness=" + encodeURIComponent(id))).json();
          if (mine !== request) return;
          if (!reply.ok) {
            hint.textContent = reply.message;
            return;
          }
          if (isEffort) {
            const choices = levels(reply);
            if (option.typed && !choices) {
              const input = el("input");
              input.type = "text";
              input.id = "etype-" + id;
              input.value = values[id];
              input.placeholder = "Enter a level";
              input.setAttribute("aria-label", "Effort for " + product(id));
              const apply = button("Use", () => use(input.value.trim()), "Use typed effort for " + product(id));
              input.oninput = () => {
                apply.disabled = !input.value.trim();
              };
              input.oninput();
              panel.replaceChildren(own, el("div", "row", input, apply));
              if (document.activeElement === change) input.focus();
            } else if (!choices) hint.textContent = "Could not read the effort levels from " + product(id) + ".";
            else if (!choices.length) hint.textContent = "This model takes no separate effort.";
            else panel.replaceChildren(own, ...choices.map((level) => row(level, level)));
            return;
          }
          hint.textContent = "Read with " + reply.asked + (reply.open ? ". You can also use a full model name." : ".");
          const find = el("input"),
            results = el("div", "rows");
          find.type = "search";
          find.placeholder = "Find a model";
          find.id = "mfind-" + id;
          find.setAttribute("aria-label", "Find a model for " + product(id));
          results.setAttribute("aria-live", "polite");
          find.oninput = () => {
            const q = find.value.trim();
            const hits = reply.ids.filter((m) => m.toLowerCase().includes(q.toLowerCase()));
            // A short id may also be the prefix of many longer ones.
            if (hits.indexOf(q) >= 8) hits.unshift(...hits.splice(hits.indexOf(q), 1));
            results.replaceChildren(own, ...hits.slice(0, 8).map((m) => row(m, m)));
            if (hits.length > 8) results.append(el("div", "row dim", hits.length - 8 + " more match. Keep typing."));
            if (q && reply.open && !hits.includes(q)) results.append(button("Use as typed", () => use(q)));
            else if (!hits.length) results.append(el("div", "row dim", "No model by that name."));
          };
          panel.replaceChildren(find, results, hint);
          find.oninput();
          if (document.activeElement === change) find.focus();
        } catch {
          hint.textContent = isEffort
            ? "Could not read the effort levels. Close and try again."
            : "Could not read the model list. Close and try again.";
        }
      },
      "Change " + label.toLowerCase() + " for " + product(id),
    );
    change.id = prefix + "change-" + id;
    change.setAttribute("aria-expanded", "false");
    return { now, change, panel, box: el("div", "field", el("b", "", label), el("div", "row", now, change), panel) };
  }
}
function harnesses(c) {
  // The host offers only eligible leads. Installed programs include ones the owner has turned off.
  installed = [
    ...new Set([...Object.keys(state.harnessDetails), ...state.harnesses, ...state.accounts.map((a) => a.harness)]),
  ];
  enabled = Object.fromEntries(installed.map((h) => [h, !c.harnesses || c.harnesses.includes(h)]));
  models = Object.fromEntries(installed.map((h) => [h, c.models[h] || ""]));
  efforts = Object.fromEntries(installed.map((h) => [h, c.efforts[h] || ""]));
  badge("harnesses", installed.length);
  const lead = $("lead");
  const describe = [];
  function choices(value) {
    const ids = installed.filter((h) => enabled[h]);
    if (!ids.includes(value)) ids.unshift(value);
    lead.replaceChildren(...ids.map((h) => option(product(h) + (enabled[h] ? "" : " (cannot lead here now)"), h)));
    lead.value = value;
    for (const update of describe) update();
  }
  lead.oninput = () => {
    choices(lead.value);
    edited();
  };
  const panels = installed.map((id) => {
    const panel = el("details", "card");
    panel.id = "panel-" + id;
    panel.open = !!$(panel.id)?.open;
    const f = state.harnessDetails[id],
      version = state.harnessVersions[id];
    const accounts = state.accounts.filter((a) => a.harness === id);
    const signedOut = accounts.length && accounts.every((a) => a.signedIn === false);
    const unfit = state.unfit.find((x) => x.harness === id);
    const summary = el("summary"),
      on = el("input");
    on.type = "checkbox";
    on.id = "on-" + id;
    on.checked = enabled[id];
    const update = () => {
      on.disabled = lead.value === id && on.checked;
      const tags = [
        lead.value === id ? "Default" : "",
        on.checked ? "" : "Off",
        signedOut ? "Signed out" : "",
        unfit || f?.canConfine === false ? "No sandboxed tasks" : "",
      ];
      summary.replaceChildren(
        el("strong", "", product(id)),
        ...tags.filter(Boolean).map((t) => el("span", "count", t)),
        el(
          "small",
          "",
          [
            version ? "Version " + version : "",
            accounts.length + " account" + (accounts.length === 1 ? "" : "s"),
            models[id] || "Its own default model",
            efforts[id],
          ]
            .filter(Boolean)
            .join(" · "),
        ),
      );
    };
    describe.push(update);
    on.oninput = () => {
      enabled[id] = on.checked;
      choices(lead.value);
      edited();
    };
    const boxes = el("div", "field", el("b", "", "Accounts"));
    for (const a of accounts) {
      const b = el("input");
      b.type = "checkbox";
      b.checked = a.ticked;
      b.value = a.key;
      b.dataset.harness = id;
      b.oninput = edited;
      boxes.append(
        el(
          "label",
          "row",
          b,
          a.name + (a.signedIn === false ? " (signed out)" : ""),
          el("small", "", a.folder || "Its own folder"),
        ),
      );
    }
    boxes.append(el("small", "", "Your tasks use the selected accounts in turn. Other people's tasks never run on them."));
    const body = el(
      "div",
      "box",
      el("label", "switch", on, el("b", "", "Lead tasks with " + product(id))),
      el("div", "two", picker(id, update), boxes),
    );
    if (f)
      body.append(
        el(
          "div",
          "kv",
          fact("Command", f.path),
          fact("Sandboxed tasks", unfit || !f.canConfine ? "Cannot lead" : "Can lead", unfit?.why),
          fact("Reports cost", f.reportsCost ? "Yes" : "No"),
        ),
      );
    panel.append(summary, body);
    return panel;
  });
  $("panels").replaceChildren(...(panels.length ? panels : ["No harness found. Install one and sign in."]));
  choices(c.lead);
}
function secrets() {
  if (!loaded) {
    $("newSecret").open = !state.secrets.length;
    $("sonly").replaceChildren(
      option("Any request to that domain", ""),
      ...state.presets.map((p) => option(p === "pr" ? "Reading the project and opening pull requests" : p, p)),
    );
  }
  const next = JSON.stringify(state.secrets);
  if (next === listed) return;
  listed = next;
  const rows = state.secrets.map((s) => {
    const scope = s.projects?.join(", ") || "All projects";
    const actions = el("div", "row");
    const remove = button(
      "Remove",
      () => {
        const confirm = button(
          "Remove",
          async () => {
            try {
              const r = await send("DELETE", "/api/secrets", { name: s.name, projects: s.projects || [] });
              $("ssaid").textContent = r.ok ? "Removed." : "Could not remove this secret.";
              load();
            } catch {
              $("ssaid").textContent = "Could not remove this secret.";
            }
          },
          "Confirm removal of " + s.name + " for " + scope,
        );
        const keep = button("Keep", () => {
          actions.replaceChildren(remove);
          remove.focus();
        });
        actions.replaceChildren("Remove it?", confirm, keep);
        keep.focus();
      },
      "Remove " + s.name + " for " + scope,
    );
    actions.append(remove);
    return el(
      "div",
      "row",
      el(
        "div",
        "grow",
        el("code", "", s.name + " · " + s.host),
        el("div", "dim", scope + " · " + (s.only?.join(", ") || "Any request")),
      ),
      actions,
    );
  });
  $("secrets").replaceChildren(...(rows.length ? rows : [el("div", "row dim", "None yet.")]));
}
$("add").onclick = async () => {
  try {
    const r = await send("POST", "/api/secrets", {
      name: $("sname").value,
      host: $("shost").value,
      value: $("svalue").value,
      projects: $("sprojects").value,
      only: $("sonly").value,
    });
    $("ssaid").textContent = r.ok ? "Added." : r.message;
    if (r.ok) {
      for (const id of ["sname", "shost", "svalue", "sprojects"]) $(id).value = "";
      load();
    }
  } catch {
    $("ssaid").textContent = "Could not add this secret.";
  }
};
function pool() {
  $("confine").parentElement.hidden = $("pool").checked;
}
$("overviewWork").oninput = () => {
  $("available").checked = $("overviewWork").checked;
  edited();
};
// Whatever stands under General is a setting, also one that is added later.
$("general").oninput = $("confine").oninput = () => {
  $("overviewWork").checked = $("available").checked;
  pool();
  edited();
};
function fill() {
  const c = state.config;
  $("overviewWork").checked = $("available").checked = c.available;
  $("askInSlack").checked = c.askInSlack;
  $("auto").checked = c.autoUpdate;
  $("pool").checked = c.pool;
  $("browser").checked = c.browser;
  $("agent").checked = c.agent.on;
  $("agentModel").value = c.agent.model;
  $("confine").checked = c.confine.on;
  pool();
  $("tasks").value = c.limits.tasks;
  $("days").value = c.limits.keepDays;
  $("channel").value = c.channel;
  for (const id of ["read", "write", "reach"]) list(id, (access[id] = [...c.confine[id]]));
  folders = [...c.folders];
  list("folder", folders, (x) => {
    const f = state.folders.find((y) => y.folder === x);
    return !f ? "Looked in when you save" : f.why || f.projects + (f.projects === 1 ? " project" : " projects");
  });
  every = c.projects === null;
  picked = [...(c.projects || [])];
  projects();
  harnesses(c);
  baseline = JSON.parse(JSON.stringify(values()));
}
$("save").onclick = async () => {
  if (!loaded || saving || !dirty) return;
  for (const id of ["tasks", "days"])
    if (baseline.limits[id === "tasks" ? "tasks" : "keepDays"] !== $(id).value && (!$(id).value || !$(id).validity.valid)) {
      location.hash = "general";
      $("said").textContent = "Check the numbers in General.";
      return;
    }
  const at = rev,
    v = JSON.parse(JSON.stringify(values()));
  const body = patch(v);
  saving = true;
  $("save").disabled = true;
  try {
    const r = await send("POST", "/api/config", body);
    if (!r.ok) {
      $("said").textContent = r.message;
      return;
    }
    baseline = v;
    // A later edit belongs to the next save. Compare it with what was actually sent.
    const whole = at === rev || same(values(), baseline);
    edited();
    $("said").textContent = whole ? "Saved." : "Saved. What you changed since is not saved yet.";
    $("savebar").hidden = false;
    if (!dirty) timer = setTimeout(() => ($("savebar").hidden = true), 2400);
    load(whole);
  } catch {
    $("said").textContent = "Could not save changes. Try again.";
  } finally {
    saving = false;
    $("save").disabled = false;
  }
};
$("discard").onclick = () => {
  for (const id of ["folder", "read", "write", "reach"]) $(id).value = "";
  expanded = false;
  fill();
  edited();
};
${CLOUD_SCRIPT}
load();
setInterval(() => load(), 15000);
addEventListener("focus", () => load());
</script></html>`;
