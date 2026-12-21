// The host's own page, on this machine only: what it is doing, what it takes, and the secrets it lends.
// Secrets are typed here and nowhere else, and no value is ever sent back to the page.
import { ICON } from "@hypha/protocol";
import { underHome, type Config } from "./config";
import { driverFor, type harnessFacts } from "./drivers";
import type { Folder } from "./git";
import type { TaskPreview } from "./host";
import type { models } from "./models";
import { PRESETS, problem, put, remove, shown, type Secret } from "./secrets";

export interface PageDeps {
  cfg: Config;
  /** Keep a change the owner made. */
  save(c: Config): void;
  secretsDir: string;
  models: ReturnType<typeof models>;
  /** What only the running host knows. */
  facts(): Promise<{
    signedInAs: string;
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
    /** Why a task of the owner's that runs unconfined opens no pull request on GitHub from here. Null when it can. */
    noPullRequest: string | null;
    cannotConfine: string | null;
    unlisted: string | null;
    /** The version this host is. */
    version: string;
    /** Whether the program keeps itself current and what its updater last did, in one line (auto.ts). */
    updates: string;
    /** What the last update said, when it could not be made. */
    updateFailed: string | null;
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
    for (const [h, l] of Object.entries(b.accounts)) next.accounts[h] = [...new Set(list(l).map(underHome))];
  if ("pool" in b) next.pool = b.pool === true;
  if ("autoUpdate" in b) next.autoUpdate = b.autoUpdate === true;
  if (b.limits) {
    // A page from before may still send a sum of dollars and a number of minutes without the hub: neither is kept.
    next.limits = { ...cfg.limits, tasks: Math.round(count(b.limits.tasks, 1, 16, cfg.limits.tasks)) };
  }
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
          return json({
            config: d.cfg,
            ...(await d.facts()),
            secrets: shown(d.secretsDir),
            presets: Object.keys(PRESETS),
          });
        } catch (e) {
          return json({ ok: false, message: String((e as Error)?.message ?? e).slice(0, 300) }, 500);
        }
      }

      if (u.pathname === "/api/models" && req.method === "GET")
        return json(await d.models.forHarness(u.searchParams.get("harness") ?? ""));

      const body = req.method === "GET" ? {} : ((await req.json().catch(() => null)) as Record<string, any> | null);
      if (!body) return json({ ok: false, message: "That was not readable." }, 400);
      if (u.pathname === "/api/config" && req.method === "POST") {
        const next = changes(d.cfg, body);
        if (body.models && typeof body.models === "object" && !Array.isArray(body.models)) {
          for (const [harness, value] of Object.entries(body.models)) {
            const driver = driverFor(harness);
            if (!driver)
              return json({ ok: false, message: "Choose a harness this host supports before saving its model." }, 400);
            if (typeof value !== "string") continue;
            const model = value.trim();
            if (!model) {
              delete next.models[harness];
              continue;
            }
            const list = d.models.known(harness);
            if (list && !list.open && !list.ids.includes(model)) {
              const name = driver.name[0]!.toUpperCase() + driver.name.slice(1);
              return json({ ok: false, message: `${name} lists no model named ${model}.` }, 400);
            }
            next.models[harness] = model;
          }
        }
        Object.assign(d.cfg, next); // the running host reads these same settings
        d.save(d.cfg);
        d.changed();
        return json({ ok: true });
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
        return json({ ok: true });
      }
      if (u.pathname === "/api/secrets" && req.method === "DELETE") {
        const projects = list(body.projects);
        return json({ ok: remove(d.secretsDir, String(body.name ?? ""), projects.length ? projects : null) });
      }
      return new Response("Not found", { status: 404 });
    },
  });
  return server;
}

const HTML = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Hypha host</title>${ICON}
<style>
:root{color-scheme:light dark;--line:color-mix(in srgb,currentColor 18%,transparent);--soft:color-mix(in srgb,currentColor 60%,transparent);--warn:#b3261e}
@media (prefers-color-scheme:dark){:root{--warn:#f08a80}}
body{font:15px/1.5 system-ui,sans-serif;max-width:46rem;margin:2.5rem auto;padding:0 1rem}
h1{font-size:1.4rem;margin:0}h2{font-size:1.05rem;margin:2rem 0 .5rem;padding-top:1rem;border-top:1px solid var(--line)}
.note,small{color:var(--soft)}label{display:block;margin:.7rem 0 .2rem;font-weight:600}
input[type=text],input[type=password],input[type=number],textarea,select{font:inherit;width:100%;box-sizing:border-box;padding:.4rem .5rem;border:1px solid var(--line);border-radius:6px;background:transparent;color:inherit}
textarea{min-height:3.2rem;font-family:ui-monospace,monospace;font-size:13px}
.row{display:flex;gap:1rem;flex-wrap:wrap}.row>div{flex:1;min-width:9rem}
label.check{font-weight:400;display:flex;gap:.5rem;align-items:baseline}
button{font:inherit;padding:.4rem .9rem;border-radius:6px;border:1px solid var(--line);background:transparent;color:inherit;cursor:pointer}
button.main{background:currentColor}button.main span{filter:invert(1)}button:disabled{opacity:.4;cursor:default}
table{border-collapse:collapse;width:100%}td,th{text-align:left;padding:.35rem .5rem .35rem 0;border-bottom:1px solid var(--line);vertical-align:top}
code{font-family:ui-monospace,monospace;font-size:13px}#said{min-height:1.5rem;color:var(--soft)}.warn{color:var(--warn)}
</style>
<h1>Hypha host <code id="name"></code></h1><p class="note" id="status"></p><div class="note" id="begun"></div><p class="note" id="updates"></p><p class="warn" id="warn"></p>

<div id="settings"><h2>What this machine takes</h2>
<label class="check"><input type="checkbox" id="available"> Take work. Unticked, the machine is listed and given nothing.</label>
<label for="folders">Folders to look in for projects</label><textarea id="folders" placeholder="/Users/you/code"></textarea><small>One per line. A project is a checkout with a remote, in the folder or one level down.</small><div class="warn" id="unread"></div>
<div class="warn" id="unreached"></div>
<div class="warn" id="unpushed"></div>
<div class="warn" id="nopr"></div>
<label>Projects found</label><div id="projects"></div><small>Untick a project to take no work on it.</small>
<div class="row"><div><label for="lead">Lead with</label><select id="lead"></select></div><div><label for="tasks">Tasks at once</label><input type="number" id="tasks" min="1" max="16"></div></div>
<label>Accounts my own tasks run on</label><div id="accounts"></div><small>A harness keeps each sign-in in a folder of its own, so you can have more than one account of it here. Each is listed once its harness says that folder is signed in. Your tasks go across the ticked ones in turn. Other people's tasks never run on any of them.</small>
<div class="warn" id="unfit"></div>
<div class="warn" id="wide"></div>
<small>A task whose lead has asked a person a question waits for the answer as long as it takes. It keeps its work, gives up its place among the tasks at once so another can run, and goes on when the answer comes, also after this host has been stopped and started or the machine has been off. A host that cannot reach the hub keeps its tasks working here for as long as that lasts, and nothing they made leaves this machine until the hub answers again.</small>
<label class="check"><input type="checkbox" id="pool"> This is a pool's host. Every task, mine included, runs confined and only on a key kept here; never on my sign-in. A pool takes only a host that says this.</label>
<label class="check"><input type="checkbox" id="auto"> <span>Keep hypha-host current by itself. It looks for a newer release at most once a day, and this host moves to it when no task is running or waiting. Unticked, it changes only when you run <code>hypha-host update</code>.</span></label>

<h2>What a task can touch</h2>
<label class="check"><input type="checkbox" id="confine"> Confine my own tasks too. Unticked, a task of mine runs as I do: with my files, my sign-ins, my settings and my network. Other people's tasks are always confined, and what follows is for confined tasks.</label>
<label for="reach">More places a task may reach</label><textarea id="reach" placeholder="registry.npmjs.org&#10;*.example.com"></textarea><small>One host per line. A task can always reach its harness's own service, this Hypha, and the host of each secret it is lent.</small>
<label for="read">More folders a task may read</label><textarea id="read"></textarea>
<label for="write">More folders a task may write</label><textarea id="write"></textarea>
<p><button class="main" id="save" disabled><span>Save</span></button> <button id="discard" hidden>Discard changes</button> <span id="said"></span></p></div>

<h2>Secrets this machine lends</h2>
<p class="note">A task never holds a value. It is given a stand-in, and this machine puts the value on requests to the one host it is for. Values are kept in a file only you can read, and are never shown again. A secret for a project's API host (<code>api.github.com</code>) is what lets a confined task open a pull request for its branch: limit it to "reading the project and opening pull requests". A task of yours that is not confined opens one with your own sign-in.</p>
<table><thead><tr><th>Name</th><th>For host</th><th>Projects</th><th>Limited to</th><th></th></tr></thead><tbody id="secrets"></tbody></table>
<div class="row"><div><label for="sname">Name</label><input type="text" id="sname" placeholder="ANTHROPIC_API_KEY" autocomplete="off"></div><div><label for="shost">For host</label><input type="text" id="shost" placeholder="api.anthropic.com" autocomplete="off"></div></div>
<label for="svalue">Value</label><input type="password" id="svalue" autocomplete="off">
<div class="row"><div><label for="sprojects">Only for projects (blank: all)</label><input type="text" id="sprojects" placeholder="owner/name, owner/other"></div><div><label for="sonly">Limit to</label><select id="sonly"><option value="">any request to that host</option></select></div></div>
<p><button id="add">Add secret</button> <span id="ssaid"></span></p>

<script>
const $ = (id) => document.getElementById(id), lines = (id) => $(id).value.split("\\n").map((x) => x.trim()).filter(Boolean);
const send = async (method, path, body) => (await fetch(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json();
const el = (tag, text, attrs = {}) => { const e = document.createElement(tag); if (text != null) e.textContent = text; for (const k in attrs) e.setAttribute(k, attrs[k]); return e; };
// Save sends the whole form. Until the form has been filled from the host's settings it holds nothing of them,
// and saving it would replace them with blanks, so Save stays shut until a load has worked.
let state, loaded = false, dirty = false, rev = 0, asked = 0, listed = "";
// The form is the person's from their first change until they save or discard it: the look every 15 seconds
// brings what the host knows up to date around it and leaves what they ticked and typed alone.
// Each change is counted, so that an answer from the host is known to be older than the form it comes back to.
const edited = (yes) => { dirty = yes; if (yes) rev++; $("discard").hidden = !yes; if (yes) $("said").textContent = "Changes not saved yet."; };
$("settings").addEventListener("input", () => edited(true));
// A box that has the keyboard's place counts too: refilling the lists would take that place away.
const typing = () => { const a = document.activeElement; return !!a && a.matches("#settings textarea, #settings select, #settings input"); };
async function load(all) {
  // Save sends the whole form, so it is offered only once an answer from the host has filled it.
  try { if (await fill(all)) { loaded = true; $("save").disabled = false; } }
  catch (e) { if (!loaded) $("warn").textContent = "This page could not read the host's settings, so nothing can be saved from it yet: " + (e && e.message || e) + ". It is tried again every 15 seconds; the host's log may say more."; }
}
async function fill(all) {
  const at = rev, mine = ++asked, r = await fetch("/api/state"), got = await r.json().catch(() => null);
  if (mine !== asked) return false; // a later look has been asked for: this answer is the older one, whenever it arrives
  if (!r.ok || !got || !got.config) throw new Error(got && got.message ? got.message : "the host answered " + r.status + ".");
  state = got;
  show(all && at === rev); // a change made while the host was answering stays
  return true;
}
/** What the host last said, on the page. */
function show(all) {
  const c = state.config;
  $("name").textContent = c.name;
  $("status").textContent = "Signed in as " + state.signedInAs + " at " + c.hub + (state.hub ? " (Hypha " + state.hub + ")" : "") + ". Running: " + (state.running.join(", ") || "nothing") + (state.parked.length ? ". Parked, waiting for an answer or for other tasks: " + state.parked.join(", ") : "") + (state.waiting.length ? ". Waiting: " + state.waiting.join(", ") : "") + ".";
  $("begun").replaceChildren(...state.tasks.map((t) => el("div", t.task + (t.parked ? ", waiting" : "") + ": led by " + t.harness + (t.account ? " on its " + t.account + " account" : "") + (t.session ? ", session " + t.session : ", no session yet") + (t.dir ? ", in " + t.dir : "") + (t.byHand && t.dir ? ". To take it up by hand: " + t.byHand + " in that folder." : "."))));
  $("updates").textContent = "This host is hypha-host " + state.version + ". " + state.updates + (state.newer ? " " + state.newer : "");
  $("warn").textContent = [state.noGit ? "This machine cannot run git, so it takes no work: " + state.noGit + ". Install git, or put it on the PATH this host is started with; the host looks again every minute." : "", state.unlisted, state.hubOld, state.updateFailed ? "The last update of hypha-host could not be made: " + state.updateFailed : "", state.cannotConfine ? "This machine cannot confine tasks, so it takes only your own work, unconfined: " + state.cannotConfine : ""].filter(Boolean).join(" ");
  $("unread").replaceChildren(...state.unread.map((x) => el("div", "Not looked in: " + x.folder + " (" + x.why + ")")));
  $("unreached").replaceChildren(...state.unreached.map((x) => el("div", x.project + ": this machine could not read its remote with nobody at the keyboard, so a task for it would fail. git said: " + x.why)));
  // The limit chosen for a secret being typed in stays chosen.
  const lim = $("sonly").value;
  $("sonly").replaceChildren(el("option", "any request to that host", { value: "" }), ...state.presets.map((p) => el("option", p === "pr" ? "reading the project and opening pull requests" : p, { value: p })));
  $("sonly").value = lim;
  $("unpushed").replaceChildren(...state.unpushed.map((x) => el("div", x.project + ": this machine cannot push to its remote with nobody at the keyboard. A task for it still runs, but what it commits stays on this machine only, and no other machine can start from it. Give git a sign-in here that asks nothing (for GitHub: gh auth login, then gh auth setup-git; or an ssh key with no passphrase to type), then Save to look again. git said: " + x.why)));
  $("nopr").replaceChildren(...(state.noPullRequest ? [el("div", "Pull requests: " + state.noPullRequest + ". A task of yours that runs unconfined opens none on GitHub from here; its branch still goes to the remote. Install gh and run gh auth login, then Save to look again.")] : []));
  $("unfit").replaceChildren(...state.unfit.map((x) => el("div", x.harness + " could not start inside this machine's sandbox, so it leads no confined task: " + x.why)));
  $("wide").replaceChildren(...state.wide.map((x) => el("div", "A task with " + x.harness + " can read and write all of " + x.harness + "'s own folders on this machine, as before: " + x.why)));
  // Drawn again only when the list changed: a Remove button with the keyboard's place keeps it.
  const now = JSON.stringify(state.secrets);
  if (now !== listed) $("secrets").replaceChildren(...(state.secrets.length ? state.secrets.map((s) => {
    const tr = el("tr"), b = el("button", "Remove");
    b.onclick = async () => { await send("DELETE", "/api/secrets", { name: s.name, projects: s.projects || [] }); load(); };
    const last = el("td"); last.append(b);
    tr.append(el("td", s.name), el("td", s.host), el("td", s.projects ? s.projects.join(", ") : "all"), el("td", s.only ? s.only.join("\\n") : "any request"), last);
    return tr;
  }) : [(() => { const tr = el("tr"); tr.append(el("td", "None yet.", { colspan: "5" })); return tr; })()]));
  listed = now;
  // From here on, the form. Once it has been filled it is refilled only when asked for whole (after a save or a discard),
  // or when nothing in it has been changed and no field of it is being typed in.
  if (loaded && !all && (dirty || typing())) return;
  $("available").checked = c.available; $("folders").value = c.folders.join("\\n");
  $("projects").replaceChildren(...(state.projects.length ? state.projects.map((p) => { const l = el("label", null, { class: "check" }), i = el("input", null, { type: "checkbox", value: p }); i.checked = !c.projects || c.projects.some((name) => name.toLowerCase() === p.toLowerCase()); l.append(i, el("code", p)); return l; }) : [el("small", "None found yet. Add a folder above and save.")]));
  $("accounts").replaceChildren(...(state.accounts.length ? state.accounts.map((a) => { const l = el("label", null, { class: "check" }), i = el("input", null, { type: "checkbox", value: a.key, "data-harness": a.harness }); i.checked = a.ticked; l.append(i, el("span", a.harness + ": " + a.name + " "), el("code", a.folder || "its own folder"), el("span", a.signedIn === false ? " (not signed in: no task runs on it)" : "")); return l; }) : [el("small", "No harness that Hypha can lead with is installed here.")]));
  // The harness chosen stays the choice while it cannot lead here (not installed, or shut out by the sandbox): shown as such, so a save does not quietly choose another.
  $("lead").replaceChildren(...(state.harnesses.includes(c.lead) ? state.harnesses : [c.lead, ...state.harnesses]).map((h) => { const o = el("option", state.harnesses.includes(h) ? h : h + " (cannot lead here now)", { value: h }); o.selected = h === c.lead; return o; }));
  $("tasks").value = c.limits.tasks;
  $("pool").checked = c.pool; $("auto").checked = c.autoUpdate; $("confine").checked = c.confine.on;
  $("reach").value = c.confine.reach.join("\\n"); $("read").value = c.confine.read.join("\\n"); $("write").value = c.confine.write.join("\\n");
}
$("save").onclick = async () => {
  const boxes = [...$("projects").querySelectorAll("input")], ticked = boxes.filter((b) => b.checked).map((b) => b.value);
  const accounts = {};
  for (const b of $("accounts").querySelectorAll("input")) { const h = b.getAttribute("data-harness"); accounts[h] = accounts[h] || []; if (b.checked) accounts[h].push(b.value); }
  const at = rev, r = await send("POST", "/api/config", {
    accounts,
    available: $("available").checked, folders: lines("folders"), projects: boxes.length && ticked.length < boxes.length ? ticked : null, lead: $("lead").value,
    pool: $("pool").checked, autoUpdate: $("auto").checked,
    limits: { tasks: +$("tasks").value },
    confine: { on: $("confine").checked, reach: lines("reach"), read: lines("read"), write: lines("write") },
  });
  // What was sent is saved. A change made while it was being sent is not, and stays in the form saying so.
  const whole = r.ok && at === rev;
  if (whole) edited(false);
  $("said").textContent = !r.ok ? r.message : whole ? "Saved." : "Saved. What you changed since is not saved yet."; load(whole);
};
// At once, from what the host last said: a discard does not wait for the host's next answer.
$("discard").onclick = () => { edited(false); $("said").textContent = ""; show(true); };
$("add").onclick = async () => {
  const r = await send("POST", "/api/secrets", { name: $("sname").value, host: $("shost").value, value: $("svalue").value, projects: $("sprojects").value, only: $("sonly").value });
  $("ssaid").textContent = r.ok ? "Added." : r.message;
  if (r.ok) { for (const id of ["sname", "shost", "svalue", "sprojects"]) $(id).value = ""; load(); }
};
// Looked at again every 15 seconds, and when the person comes back to the window.
load(); setInterval(() => load(), 15000); addEventListener("focus", () => load());
</script></html>`;
