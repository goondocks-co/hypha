// The "Cloud machine" part of the host's page as a browser has it: its place, its look and its script, which runs
// inside page.ts's and uses that one's small tools ($, el, button, copier, send, matching, state).
//
// The part is drawn in blocks, each again only when what it shows has changed, so a look at the host never takes
// away what a person is typing or the keyboard's place.
export const CLOUD = `<section id="cloud" hidden>
<div><h1>Cloud host</h1><p class="dim">Optional. For work that waits while your own computers are off.</p></div>
<p id="cloudSaid" role="status"></p>
<div id="cloudView" class="box"></div>
</section>`;

export const CLOUD_STYLE = `
#cloud{display:flex;flex-direction:column}
#cloudView,.cloudForm{padding:0}
#cloudSaid{position:sticky;top:0;z-index:1;background:var(--bg);padding:.35rem 0;margin:-.35rem 0}
#cloudSaid:empty,#cloud .box>div:empty{display:none}
#cloud h2:focus{outline:0}
#cloud code{font-family:ui-monospace,monospace}
#cloud .wide{display:block;overflow:auto;white-space:pre-wrap;max-height:20rem;padding:.8rem 1rem;border-radius:8px;background:var(--well);font-size:.85rem}
#cloud .alert{border-left:3px solid var(--amber);padding-left:1rem;display:grid;gap:.5rem}
#cloud .alert summary{padding:.2rem 0;border:0}
#cloud fieldset{border:0;padding:0;margin:0;display:grid;gap:.5rem}
#cloud legend{font-weight:600;padding:0;margin-bottom:.4rem}
.pick{display:grid;grid-template-columns:auto minmax(0,1fr) auto;gap:0 .8rem;align-items:center;padding:.65rem .9rem;border:1px solid var(--edge);border-radius:8px;background:var(--well);cursor:pointer}
.pick:has(:checked){border-color:var(--mint);box-shadow:inset 3px 0 var(--mint)}
.pick:has(:focus-visible){outline:2px solid var(--mint);outline-offset:2px}
.pick input{grid-row:span 2;margin:0;width:1.1rem;height:1.1rem;accent-color:var(--mint)}
.pick input:focus-visible{outline:0}
.pick small{grid-column:2}
.pick .cost{grid-column:3;grid-row:1/span 2;text-align:right;color:var(--muted);font-size:.9rem}
.steps{list-style:none;margin:0;padding:0;display:grid}
.steps>li{display:grid;grid-template-columns:1.8rem minmax(0,1fr);gap:0 .8rem;padding-bottom:1.1rem;position:relative}
.steps>li:last-child{padding-bottom:0}
.steps>li:not(:last-child):before{content:"";position:absolute;left:.85rem;top:1.9rem;bottom:.1rem;border-left:2px solid var(--line)}
.steps .mark{width:1.8rem;height:1.8rem;border-radius:50%;border:2px solid var(--edge);display:grid;place-items:center;font:600 .8rem/1 system-ui;color:var(--muted)}
.steps .done .mark{background:var(--go);border-color:var(--go);color:var(--primary)}
.steps .now .mark{border-color:var(--mint);color:var(--mint)}
.steps .stop .mark{border-color:var(--amber);color:var(--amber)}
.steps .now>div>b,.steps .stop>div>b{color:var(--ink)}
.steps li>div>b{font-weight:600;line-height:1.8rem}
.steps .todo>div>b{color:var(--muted);font-weight:400}
.parts{margin:0;padding-left:1.1rem;color:var(--muted);font-size:.9rem}
.slack{margin-top:.6rem;padding:1rem 1.2rem;border:1px solid var(--mint);border-radius:10px;background:var(--well);display:grid;gap:.6rem}
.slack code{font-size:clamp(1.15rem,4.5vw,1.7rem);font-weight:700;line-height:1.3;user-select:all}
.pulse{animation:pulse 1.6s ease-in-out infinite}
@keyframes pulse{50%{opacity:.45}}
@media(prefers-reduced-motion:reduce){.pulse{animation:none}}
.sizes td:last-child,.sizes th:last-child{text-align:right;padding-right:0}
@media(max-width:500px){.pick{grid-template-columns:auto minmax(0,1fr)}.pick input{grid-row:span 3}.pick .cost{grid-column:2;grid-row:auto;text-align:left}}
`;

export const CLOUD_SCRIPT = String.raw`
// ---- Cloud machine
let cloud = null, // what the host knows by itself
  cloudTools = null, // Cloudflare's tool and sign-in here, once asked for
  cloudSeen = null, // what the host said of itself, once asked for
  cloudLooked = 0,
  cloudLooking = false,
  cloudOpening = false,
  cloudForm = false, // the person asked to set one up
  cloudPanel = "", // what is being changed on one that is set up
  cloudWatched = false, // some work has ended while this page was open
  cloudAsked = 0,
  cloudTaken = 0;
// What is filled in and not sent. A sign-in is never kept here: it stays in its field until it is sent or left.
const cloudDraft = { account: "", name: "cloud", size: "small", projects: [] };
let cloudWant = null;
const cloudBlocks = new Map();
const cloudVisible = () => !$("cloud").hidden && !document.hidden;
const cloudDays = (day) => Math.ceil((Date.parse(day) - Date.now()) / 86400000);
const cloudDay = (when) => new Date(when).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });
const cloudTime = (when) => new Date(when).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
const cloudSize = (size) => cloud.sizes.find((s) => s.size === size);
const cap = (s) => s[0].toUpperCase() + s.slice(1);
const cloudSteps = {
  deploy: "Put the host in your Cloudflare account",
  signins: "Give it its sign-ins",
  link: "Sign it in to Hypha as you",
  prepare: "Prepare it with its programs and projects",
  connect: "Tell your hub where it is",
};
const cloudDoing = {
  install: "Installing Wrangler…",
  login: "Waiting for you to sign in to Cloudflare in your browser…",
  setup: "Setting it up…",
  prepare: "Starting it…",
  projects: "Saving its projects…",
  signin: "Giving it the sign-in…",
  lead: "Saving who leads…",
  size: "Changing its size. This takes about a minute…",
  remove: "Deleting it from Cloudflare…",
};

async function cloudAsk(what, body = {}) {
  try {
    return await send("POST", "/api/cloud", { do: what, ...body });
  } catch {
    return { ok: false, message: "This computer's host did not answer. Is it running?" };
  }
}
/** Have work done that takes long: what comes of it is in the host's own answers. */
async function cloudWork(what, body) {
  const r = await cloudAsk(what, body);
  await cloudLoad();
  if (r.ok) return;
  // Refused at once: there is no work whose end would say so.
  cloud.ended = { id: cloud.ended?.id, what, ok: false, message: r.message, said: r.said || "" };
  cloudShow();
  cloudToWrong();
}
const cloudToWrong = () => cloudVisible() && $("cloudView").querySelector("[role=alert]")?.scrollIntoView?.({ block: "center" });
async function cloudLoad() {
  const mine = ++cloudAsked;
  try {
    cloudNow(await (await fetch("/api/cloud")).json(), mine);
  } catch {
    // The page's next look says that the host does not answer.
  }
}
function cloudNow(got, mine) {
  if (mine < cloudTaken) return;
  cloudTaken = mine;
  const was = cloud;
  cloud = got;
  // Work has ended since the last look: what was known before is not so any more.
  const done = was && got.ended?.id !== was.ended?.id && got.ended;
  if (done) {
    cloudWatched = true;
    cloudLooked = 0;
    if (["install", "login"].includes(done.what)) cloudOpen();
    else if (done.ok) {
      cloudPanel = "";
      if (done.what === "projects") cloudWant = null;
      if (["setup", "remove"].includes(done.what)) cloudForm = false;
      if (done.what === "remove") cloudSeen = cloudWant = null;
    }
  }
  cloudShow();
  if (done) load();
  if (done && !done.ok) cloudToWrong();
  if (cloudVisible()) cloudLook();
}
/** Is Cloudflare's tool here and signed in? Asked when the person goes to do something that needs it. */
async function cloudOpen() {
  if (cloudOpening) return;
  cloudOpening = true;
  cloudShow();
  cloudTools = await cloudAsk("open");
  cloudOpening = false;
  cloudShow();
}
/** Ask the machine how it is: only while this part of the page is open, and seldom. */
async function cloudLook(now = false) {
  const m = cloud?.machine;
  if (!m || m.pending || cloud.job || cloudLooking) return;
  if (!now && Date.now() - cloudLooked < (cloudSeen?.state?.preparing ? 5000 : 30000)) return;
  cloudLooking = true;
  cloudLooked = Date.now();
  const got = await cloudAsk("look");
  cloudLooking = false;
  if (cloudSeen?.state?.preparing && got.ok && !got.state.preparing) cloudWatched = false; // what was said of it is over
  // One that answered before and does not now is shown as it was, with why.
  cloudSeen = got.ok ? got : { ...cloudSeen, trouble: got };
  cloudShow();
}
setInterval(() => {
  if (!cloud || !cloudVisible()) return;
  if (cloud.job || cloud.elsewhere) cloudLoad();
  else cloudLook();
}, 2000);
addEventListener("hashchange", () => {
  if (cloud) cloudShow();
  if (cloud && cloudVisible()) cloudLook();
});

function cloudShow() {
  if (!cloud) return;
  const { machine: m, job, ended } = cloud,
    list = [];
  const add = (name, key, build) => list.push([name, JSON.stringify(key), build]);
  const wrong = ended && !ended.ok ? ended : null;
  const setting = job?.what === "setup";
  if (wrong) add("wrong", [wrong, m?.pending?.at], () => cloudWrong(wrong));
  if (setting) add("steps", job, () => cloudSetting(job));
  else if (cloud.elsewhere && (!m || m.pending)) add("elsewhere", 0, cloudElsewhere);
  else if (m?.pending) {
    add("stopped", m, () => cloudStopped(m));
    if (m.pending.signIns) cloudNeeds(add, "resume", "", () => cloudResume(m));
    add("remove", [m.machine, cloudPanel === "remove"], () => cloudRemove(m));
    if (cloudPanel === "remove") cloudNeeds(add, "removing", m.machine, () => cloudRemoving(m));
  } else if (m) {
    const s = cloudSeen?.state;
    add("head", [m, s, cloudSeen?.parts, cloudSeen?.wrongs, cloudSeen?.trouble], () => cloudHead(m));
    if (s) {
      add("projects", [s.projects, s.preparing], () => cloudProjects(s));
      add("signins", [m.claudeEnds, s.signIns, s.lead, cloudPanel], () => cloudSignIns(m, s));
      if (job?.link && job.what === "signin") add("openai", [job.link, job.code, job.stopping], () => cloudWaits(job));
      else if (["claude", "codex", "github"].includes(cloudPanel))
        cloudNeeds(add, "signin", cloudPanel, () => cloudChange(cloudPanel, s.signIns[cloudPanel]));
    }
    add("size", [m.size, cloudPanel === "size"], () => cloudSizeCard(m));
    if (cloudPanel === "size") cloudNeeds(add, "resize", m.size, () => cloudResize(m));
    add("remove", [m.machine, cloudPanel === "remove"], () => cloudRemove(m));
    if (cloudPanel === "remove") cloudNeeds(add, "removing", m.machine, () => cloudRemoving(m));
  } else if (cloudForm) cloudNeeds(add, "form", "", cloudNew);
  else add("intro", 0, cloudIntro);

  const root = $("cloudView"),
    held = root.contains(document.activeElement);
  const nodes = list.map(([name, key, build]) => {
    if (cloudBlocks.get(name)?.key !== key) cloudBlocks.set(name, { key, node: build() });
    return cloudBlocks.get(name).node;
  });
  for (const name of [...cloudBlocks.keys()]) if (!list.some((x) => x[0] === name)) cloudBlocks.delete(name);
  for (const node of [...root.children]) if (!nodes.includes(node)) node.remove();
  nodes.forEach((node, i) => {
    if (root.children[i] !== node) root.insertBefore(node, root.children[i] ?? null);
  });
  // The block the keyboard was in has gone or was drawn again: it goes on from what took its place.
  if (held && !root.contains(document.activeElement)) root.querySelector("h2")?.focus();
  for (const b of root.querySelectorAll("[data-work]")) b.disabled = !!job || cloud.elsewhere;

  let said = "";
  if (setting) {
    const n = cloud.steps.indexOf(job.step ?? "deploy");
    said = "Step " + (n + 1) + " of " + cloud.steps.length + ": " + cloudSteps[cloud.steps[n]] + ".";
    if (job.type) said += " Type the command below in Slack.";
  } else if (job) said = cloudDoing[job.what];
  else if (cloud.elsewhere) said = "A terminal on this computer is changing the cloud host now.";
  else if (ended?.ok && cloudWatched && ended.what !== "login" && ended.what !== "install") said = ended.message;
  if ($("cloudSaid").textContent !== said) $("cloudSaid").textContent = said;
}

// ---- its blocks
function cloudCard(title, ...body) {
  const h = el("h2", "", title);
  h.tabIndex = -1;
  return el("div", "card box", h, ...body);
}
function cloudWorker(label, action, cls = "", name) {
  const b = button(label, action, name);
  b.className = cls;
  b.dataset.work = "";
  return b;
}
function cloudLink(text, href) {
  const a = el("a", "", text);
  a.href = href;
  a.target = "_blank";
  a.rel = "noreferrer";
  return a;
}
function cloudSaidThere(said) {
  return el("details", "", el("summary", "", "Details"), el("code", "wide", said));
}
function cloudWrong(w) {
  const e = el("div", "alert", el("b", "", w.message));
  e.setAttribute("role", "alert");
  if (cloud.machine?.pending?.at === "deploy")
    e.append(
      el("p", "", cloudLink("See this account's plan in Cloudflare", "https://dash.cloudflare.com/" + cloud.machine.account + "/workers/plans")),
    );
  if (w.said) e.append(cloudSaidThere(w.said));
  return e;
}
function cloudElsewhere() {
  return cloudCard(
    "It is being set up in a terminal",
    el("p", "", "Go on there: hypha-host cloud is at work on it on this computer. This page shows the host when that is done."),
  );
}
function cloudIntro() {
  const cell = (tag, text) => el(tag, "", text);
  const table = el(
    "table",
    "sizes",
    el("thead", "", el("tr", "", cell("th", "Size"), cell("th", "What it has"), cell("th", "An hour, at most"))),
    el("tbody", "", ...cloud.sizes.map((s) => el("tr", "", cell("td", cap(s.size)), cell("td", cap(s.is)), cell("td", s.hour)))),
  );
  for (const th of table.querySelectorAll("th")) th.scope = "col";
  const card = cloudCard(
    "A host that is on only when it is needed",
    el(
      "p",
      "",
      "Hypha can turn on a host in your own Cloudflare account when a task of yours waits and none of your computers is on. It does the work as your computers do, with sign-ins you give it, and turns itself off a few minutes after.",
    ),
    el("p", "", "It needs Cloudflare's Workers Paid plan, from $5 a month. You pay Cloudflare for each hour it is on:"),
    table,
    el(
      "div",
      "row",
      cloudWorker(
        "Set up a cloud host",
        () => {
          cloudForm = true;
          cloudOpen();
        },
        "go",
      ),
    ),
  );
  card.classList.add("lift");
  return card;
}
/** What needs Cloudflare's tool: that is seen to first, in the same place. */
function cloudNeeds(add, name, key, build) {
  const t = cloudTools,
    job = cloud.job;
  if (cloudOpening || !t) {
    add("tool", "looking", () => cloudCard("Looking at Cloudflare…", el("p", "dim", "Is its tool here, and signed in?")));
    if (!cloudOpening && cloudVisible()) queueMicrotask(cloudOpen);
  } else if (!t.ok) add("tool", t, () => cloudNoTool(t));
  else if (t.missing) add("tool", [t.missing, job?.what], () => cloudInstall(t.missing));
  else if (!t.accounts || job?.what === "login") add("tool", ["login", job?.what, job?.link, job?.stopping], () => cloudLogin(job));
  else add(name, [key, t.accounts, t.gh], build);
}
const cloudAgain = () => {
  cloudTools = null;
  cloudShow();
};
const cloudNotNow = () =>
  button("Not now", () => {
    const from = cloudPanel;
    cloudForm = false;
    cloudPanel = "";
    cloudShow();
    $("cloudOpen-" + from)?.focus();
  });
function cloudNoTool(t) {
  const card = cloudCard("Cloudflare cannot be reached from here yet", el("p", "", t.message));
  if (t.said) card.append(cloudSaidThere(t.said));
  card.append(el("div", "row", button("Look again", cloudAgain), cloudNotNow()));
  return card;
}
function cloudInstall(missing) {
  return cloudCard(
    "Install Cloudflare's tool",
    el(
      "p",
      "",
      "Hypha reaches Cloudflare with Wrangler, Cloudflare's own tool. Version " + missing.version + " is not here yet. It is installed for Hypha alone, with npm.",
    ),
    el("p", "dim", "It is kept in ", el("code", "", missing.folder), ". Nothing is installed anywhere else."),
    el("div", "row", cloudWorker("Install Wrangler", () => cloudWork("install"), "go"), cloudNotNow()),
  );
}
function cloudLogin(job) {
  const card = cloudCard("Sign in to Cloudflare");
  if (job?.what !== "login")
    card.append(
      el("p", "", "Cloudflare's own page opens in your browser and asks whether Wrangler may act for you. Allow it, then come back here."),
      el("div", "row", cloudWorker("Sign in to Cloudflare", () => cloudWork("login"), "go"), cloudNotNow()),
    );
  else {
    card.append(el("p", "pulse", "Waiting for you in the browser. You have two minutes."));
    if (job.link) card.append(el("p", "", "No page opened? ", cloudLink("Open Cloudflare's sign-in", job.link)));
    card.append(el("div", "row", cloudStop(job)));
  }
  return card;
}
function cloudStop(job) {
  const b = button(job.stopping ? "Stopping…" : "Stop", async () => {
    b.disabled = true;
    await cloudAsk("stop");
    cloudLoad();
  });
  b.disabled = job.stopping;
  return b;
}

/** A name for a field, the field, and what is wrong with it once that is known. */
function cloudField(id, label, input, ...hints) {
  const name = el("label", "", label),
    wrong = el("small", "bad");
  name.htmlFor = input.id = id;
  wrong.id = id + "Wrong";
  wrong.hidden = true;
  const box = el("div", "field", name, input, wrong, ...hints);
  input.addEventListener("input", () => wrong.hidden || field.say(""));
  const field = {
    box,
    input,
    say(text) {
      wrong.textContent = text;
      wrong.hidden = !text;
      input.setAttribute("aria-invalid", String(!!text));
      if (text) input.setAttribute("aria-describedby", wrong.id);
      else input.removeAttribute("aria-describedby");
      if (text) input.focus();
      return !text;
    },
  };
  return field;
}
function cloudInput(type, value = "", placeholder = "") {
  const i = el("input");
  i.type = type;
  i.value = value;
  i.placeholder = placeholder;
  i.autocomplete = "off";
  i.spellcheck = false;
  return i;
}
/** One of a few, each with a line about it. */
function cloudChoice(name, title, options, now, chosen) {
  const set = el("fieldset", "", el("legend", "", title));
  for (const o of options) {
    const i = el("input");
    i.type = "radio";
    i.name = name;
    i.value = o.value;
    i.checked = o.value === now;
    i.oninput = () => chosen(o.value);
    set.append(el("label", "pick", i, el("b", "", o.label), el("small", "", o.about || ""), ...(o.cost ? [el("span", "cost", o.cost)] : [])));
  }
  return set;
}
const cloudSizes = (now, chosen) =>
  cloudChoice(
    "cloudSize",
    "Size",
    cloud.sizes.map((s) => ({ value: s.size, label: cap(s.size), about: cap(s.is), cost: "Up to " + s.hour + " an hour" })),
    now,
    chosen,
  );

/** The fields a sign-in is typed in. read gives what was typed and empties them; null when something is wrong. */
function cloudGive(which) {
  const box = el("div", "box"),
    gh = !!cloudTools?.gh;
  box.style.padding = "0";
  const several = which.length > 1;
  let claude,
    codex,
    github,
    plan = several ? "none" : "chatgpt",
    from = gh ? "gh" : "token";
  if (which.includes("claude")) {
    claude = cloudField(
      "cloudClaude",
      "Claude Code token or API key",
      cloudInput("password", "", "sk-ant-…"),
      el(
        "span",
        "hint",
        "To use your subscription, run ",
        el("code", "", "claude setup-token"),
        " in a terminal and paste the token it gives. It is good for a year.",
      ),
      el("span", "hint", "Or paste an API key from the ", cloudLink("Claude Console", "https://platform.claude.com/settings/keys"), ", which is billed by use."),
      ...(several ? [el("span", "hint", "Leave it empty to use only Codex.")] : []),
    );
    box.append(claude.box);
  }
  if (which.includes("codex")) {
    codex = cloudField(
      "cloudCodex",
      "OpenAI API key",
      cloudInput("password", "", "sk-…"),
      el("span", "hint", "Make one at ", cloudLink("OpenAI", "https://platform.openai.com/api-keys"), ". It is billed by use."),
    );
    const show = () => (codex.box.hidden = plan !== "key");
    box.append(
      cloudChoice(
        "cloudPlan",
        "Codex",
        [
          ...(several ? [{ value: "none", label: "None", about: "You can add it later." }] : []),
          { value: "chatgpt", label: "Sign in with ChatGPT", about: "Uses your ChatGPT plan. OpenAI's page opens in your browser." },
          { value: "key", label: "Paste an API key", about: "Billed by use." },
        ],
        plan,
        (v) => {
          plan = v;
          show();
        },
      ),
      codex.box,
    );
    show();
  }
  if (which.includes("github")) {
    github = cloudField(
      "cloudGithub",
      "GitHub token",
      cloudInput("password", "", "github_pat_…"),
      el(
        "span",
        "hint",
        "Make one ",
        cloudLink("on GitHub", "https://github.com/settings/personal-access-tokens/new"),
        " for the projects it is to have, that may read and write contents and pull requests.",
      ),
    );
    const show = () => (github.box.hidden = from !== "token");
    const options = [
      ...(gh ? [{ value: "gh", label: "Use the sign-in gh has on this computer", about: "It can do on GitHub what you can do with gh here." }] : []),
      { value: "token", label: "Paste a token", about: "One you made for this host." },
      ...(which.length > 1 ? [{ value: "none", label: "None", about: "It can work on public projects only, and cannot push its branches." }] : []),
    ];
    box.append(
      cloudChoice("cloudFrom", "GitHub, to read your projects and push branches as you", options, from, (v) => {
        from = v;
        show();
      }),
      github.box,
    );
    show();
  }
  box.append(el("p", "hint", "What you give here goes to Cloudflare as a secret of your own host. It is not kept on this computer and is never shown again."));
  return {
    box,
    read() {
      const key = claude?.input.value.trim(),
        open = codex?.input.value.trim(),
        token = github?.input.value.trim();
      const without = several && plan !== "none";
      if (claude && !claude.say(/^sk-ant-[\w-]{20,}$/.test(key) || (!key && without) ? "" : key ? "This is neither a Claude Code token nor an API key." : several ? "Paste a token or an API key, or choose a sign-in for Codex." : "Paste a token or an API key."))
        return null;
      if (codex && !codex.say(plan !== "key" || /^sk-(?!ant-)[\w-]{20,}$/.test(open) ? "" : open ? "This is not an OpenAI API key." : "Paste an API key, or choose another way."))
        return null;
      if (github && !github.say(from !== "token" || /^[\w.-]+$/.test(token) ? "" : token ? "This is not a GitHub token." : "Paste a token, or choose another way."))
        return null;
      for (const f of [claude, codex, github]) if (f) f.input.value = "";
      return { ...(key && { claude: key }), ...(codex && plan !== "none" && { codex: plan === "key" ? open : plan }), ...(github && (from === "gh" ? { gh: true } : from === "token" ? { github: token } : {})) };
    },
  };
}

/** Projects picked from those this computer has, or named. picked is changed in place. */
function cloudPicker(picked, changed) {
  const find = cloudInput("search", "", "Find a project, or type owner/name"),
    hits = el("div", "rows"),
    note = el("small"),
    total = el("b"),
    rows = el("div", "rows"),
    expand = button("", () => {
      all = !all;
      draw();
    });
  let all = false;
  find.id = "cloudFind";
  find.setAttribute("aria-label", "Find a project of this computer, or type owner/name");
  note.setAttribute("role", "status");
  const has = (p) => picked.some((x) => x.toLowerCase() === p.toLowerCase());
  const row = (p, control) => el("div", "row", el("code", "grow", p), control);
  const put = (p) => {
    if (!has(p)) picked.push(p);
    find.value = "";
    draw();
    changed();
    find.focus();
  };
  function draw() {
    const typed = find.value.trim(),
      found = matching(typed),
      exact = found.hits.some((p) => p.toLowerCase() === typed.toLowerCase());
    const named = /^[\w.-]+\/[\w.-]+$/.test(typed) && !exact && !has(typed);
    hits.replaceChildren(
      ...found.hits.map((p) => row(p, has(p) ? "Added" : button("Add", () => put(p), "Add " + p))),
      ...(named ? [row(typed, button("Add by name", () => put(typed), "Add " + typed + " by name"))] : []),
    );
    note.textContent = named && !found.hits.length ? "Not on this computer. You can add it by its name on GitHub." : found.note;
    total.textContent = !picked.length ? "No projects picked" : picked.length.toLocaleString("en-US") + (picked.length === 1 ? " project" : " projects");
    rows.replaceChildren(
      ...(all ? picked : picked.slice(0, 10)).map((p) =>
        row(
          p,
          button(
            "Remove",
            () => {
              picked.splice(picked.indexOf(p), 1);
              draw();
              changed();
              find.focus();
            },
            "Remove " + p,
          ),
        ),
      ),
    );
    expand.hidden = picked.length <= 10;
    expand.textContent = all ? "Show the first 10" : "Show all " + picked.length.toLocaleString("en-US");
    expand.setAttribute("aria-label", expand.textContent);
  }
  find.oninput = draw;
  find.onkeydown = (e) => {
    if (e.key !== "Enter") return;
    const typed = find.value.trim().toLowerCase();
    const b = [...hits.querySelectorAll("button")].find((x) => x.closest(".row").querySelector("code").textContent.toLowerCase() === typed);
    if (b) b.click();
  };
  draw();
  const box = el("div", "field", find, hits, note, total, rows, el("div", "", expand));
  /** At least one is picked. A whole name that was typed and not added is meant too. */
  box.some = () => {
    const typed = find.value.trim();
    if (!picked.length && /^[\w.-]+\/[\w.-]+$/.test(typed)) put(typed);
    if (!picked.length) {
      note.textContent = "Pick at least one: without a project it is given no work.";
      find.focus();
    }
    return picked.length > 0;
  };
  return box;
}

function cloudNew() {
  const d = cloudDraft,
    reach = cloudTools.accounts;
  if (!reach.some((a) => a.id === d.account)) d.account = reach.length === 1 ? reach[0].id : "";
  let account = null;
  if (reach.length > 1) {
    const pick = el("select");
    pick.append(option("Choose an account", ""), ...reach.map((a) => option(a.name, a.id)));
    pick.value = d.account;
    pick.oninput = () => (d.account = pick.value);
    account = cloudField("cloudAccount", "Cloudflare account", pick);
  }
  const other = cloudWorker("Use another Cloudflare sign-in", () => cloudWork("login"));
  const name = cloudField(
    "cloudName",
    "Its name in Hypha",
    cloudInput("text", d.name),
    el("span", "hint", "Lower-case letters, digits and hyphens."),
  );
  name.input.oninput = () => (d.name = name.input.value.trim());
  const give = cloudGive(["claude", "codex", "github"]);
  const projects = cloudPicker(d.projects, () => {});
  const machine = cloudCard(
    "The host",
    ...(account ? [account.box] : [el("p", "", "It goes in the Cloudflare account ", el("b", "", reach[0].name), ", which needs the Workers Paid plan.")]),
    el("div", "", other),
    name.box,
    cloudSizes(d.size, (v) => (d.size = v)),
  );
  return el(
    "div",
    "box cloudForm",
    machine,
    cloudCard("Its sign-ins", give.box),
    cloudCard("Its projects", el("p", "hint", "What it can be given work on. You can change this later."), projects),
    el(
      "div",
      "row",
      cloudWorker(
        "Set it up",
        () => {
          if (account && !account.say(d.account ? "" : "Choose the account it is for.")) return;
          if (!name.say(/^[a-z][a-z0-9-]{0,28}[a-z0-9]$/.test(d.name) ? "" : "2 to 30 lower-case letters, digits and hyphens, starting with a letter."))
            return;
          // Reading the sign-ins empties their fields: only once nothing else is missing.
          const given = projects.some() && give.read();
          if (given) cloudWork("setup", { ...d, ...given });
        },
        "go",
      ),
      cloudNotNow(),
    ),
  );
}

/** The steps, those before "at" done. */
function cloudList(at, cls, more = {}) {
  const now = cloud.steps.indexOf(at);
  const list = el(
    "ol",
    "steps",
    ...cloud.steps.map((step, i) => {
      const how = i < now ? "done" : i === now ? cls : "todo";
      const mark = el("span", "mark" + (how === "now" ? " pulse" : ""), how === "done" ? "✓" : how === "stop" ? "!" : String(i + 1));
      mark.setAttribute("aria-hidden", "true");
      const li = el("li", how, mark, el("div", "", el("b", "", cloudSteps[step]), ...(i === now ? (more[step] ?? []) : [])));
      if (how === "now") li.setAttribute("aria-current", "step");
      const word = { done: "done", stop: "stopped here" }[how];
      if (word) li.querySelector("b").setAttribute("aria-label", cloudSteps[step] + ", " + word);
      return li;
    }),
  );
  return list;
}
const cloudParts = (parts) =>
  el("ul", "parts", ...parts.map((p, i) => el("li", "", (p.includes("/") ? p : cap(p)) + (i < parts.length - 1 ? ", done" : "…"))));
/** While OpenAI's page waits for the person. */
const cloudAtOpenAI = (job) => [
  job.code
    ? el("p", "", "Open ", cloudLink("OpenAI's sign-in", job.link), " on any device and give it this code: ", el("code", "", job.code))
    : el("p", "", "Sign in to ChatGPT on the page that opened. No page? ", cloudLink("Open OpenAI's sign-in", job.link)),
];
function cloudWaits(job) {
  const card = cloudCard("Codex's sign-in", ...cloudAtOpenAI(job), el("div", "row", cloudStop(job)));
  card.classList.add("lift");
  return card;
}
function cloudSetting(job) {
  const more = {
    signins: job.link ? cloudAtOpenAI(job) : [el("p", "dim", "They go to Cloudflare and are not kept on this computer.")],
    prepare: [el("p", "dim", "The first time takes a few minutes."), ...(job.parts.length ? [cloudParts(job.parts)] : [])],
    link: job.type
      ? [
          el(
            "div",
            "slack",
            el("span", "", "In Slack, in any channel, type:"),
            el("code", "", job.type.say),
            el("div", "row", Object.assign(copier(job.type.say, "Copy the command"), { className: "go" }), el("small", "", job.type.until ? "Good until " + cloudTime(job.type.until) + "." : "")),
          ),
        ]
      : [el("p", "dim", "Waiting for its address to answer. This can take a minute.")],
  };
  const card = cloudCard(
    "Setting up your cloud host",
    cloudList(job.step ?? "deploy", "now", more),
    el("p", "dim", "You can close this page. It goes on while this computer is on, and this page shows where it is."),
    el("div", "row", cloudStop(job)),
  );
  card.classList.add("lift");
  return card;
}
function cloudStopped(m) {
  const card = cloudCard("Your cloud host is not ready yet", el("p", "", "Setting it up stopped part-way. What is done stays done: go on from there, or take it away."), cloudList(m.pending.at, "stop"));
  if (!m.pending.signIns) card.append(el("div", "row", cloudWorker("Go on", () => cloudWork("setup"), "go")));
  return card;
}
function cloudResume() {
  const give = cloudGive(["claude", "codex", "github"]);
  return cloudCard(
    "Give it its sign-ins to go on",
    el("p", "hint", "They were not kept here, so it needs them once more."),
    give.box,
    el(
      "div",
      "row",
      cloudWorker(
        "Go on",
        () => {
          const given = give.read();
          if (given) cloudWork("setup", given);
        },
        "go",
      ),
    ),
  );
}

function cloudHead(m) {
  const { state: s, wrongs = [], parts = [], trouble } = cloudSeen ?? {};
  const how = !s ? (trouble ? "Not known" : "Looking…") : s.preparing ? "Being prepared" : s.on ? "On" : "Off";
  const h = el("h2", "", m.machine);
  h.tabIndex = -1;
  const card = el("div", "card box lift", el("div", "row", h, el("span", "tag " + (s?.on ? "ok" : ""), how)));
  if (trouble) {
    const e = el("div", "alert", el("b", "", trouble.message));
    if (trouble.said) e.append(cloudSaidThere(trouble.said));
    card.append(e);
  }
  if (s && !s.linked) card.append(el("div", "alert", el("b", "", "It is not signed in to Hypha any more. Remove it and set it up again.")));
  for (const w of wrongs) card.append(el("div", "alert", el("b", "", w.message), ...(w.said ? [cloudSaidThere(w.said)] : [])));
  if (s?.preparing) card.append(el("p", "", "It takes no work until this is done, which can take a few minutes. You can close this page."), cloudParts(parts.length ? parts : ["starting"]));
  else if (s?.due) card.append(el("p", "", "It is prepared as soon as the tasks at work there have ended."));
  else if (s) card.append(el("p", "dim", s.on ? "It turns itself off a few minutes after its work is done." : "Hypha turns it on when a task waits and none of your computers is on."));
  card.append(
    el(
      "div",
      "facts",
      ...(s?.prepared ? [fact("Up to date as of", cloudDay(s.prepared.at), cloudTime(s.prepared.at))] : []),
      fact("Size", cap(m.size), "Up to " + cloudSize(m.size).hour + " for each hour it is on"),
      el("div", "", el("span", "cap", "In Cloudflare"), cloudLink(m.name, "https://dash.cloudflare.com/" + m.account + "/workers/services/view/" + m.name)),
    ),
  );
  const log = el("div");
  const off = cloudWorker("Turn off", () => {
    const sure = el(
      "span",
      "row",
      "Turn it off now? What it is working on stops.",
      cloudWorker("Turn off", async () => {
        for (const b of sure.querySelectorAll("button")) b.disabled = true;
        const r = await cloudAsk("off");
        if (!r.ok) cloudSeen = { ...cloudSeen, trouble: r };
        await cloudLook(true);
        sure.replaceWith(off);
      }, "danger", "Turn it off now"),
      button("Keep it on", () => (sure.replaceWith(off), off.focus())),
    );
    off.replaceWith(sure);
    sure.querySelector("button:last-child").focus();
  });
  const show = button("Show its log", async () => {
    show.disabled = true;
    const r = await cloudAsk("log");
    show.disabled = false;
    const text = el("code", "wide", r.ok ? r.log || "The log is empty." : r.message);
    text.tabIndex = 0;
    text.setAttribute("aria-label", "The end of its log");
    log.replaceChildren(text);
    text.scrollTop = text.scrollHeight;
  });
  card.append(
    el(
      "div",
      "row",
      ...(s && !s.preparing ? [cloudWorker("Bring it up to date", () => cloudWork("prepare"))] : []),
      ...(s?.on ? [show, off] : []),
      ...(trouble ? [button("Look again", () => cloudLook(true))] : []),
    ),
    log,
  );
  return card;
}
function cloudProjects(s) {
  // What is picked here and not saved yet stays, whatever the machine says of itself meanwhile.
  if (!cloudWant || same(cloudWant.list, cloudWant.was)) cloudWant = { was: [...s.projects], list: [...s.projects] };
  const want = cloudWant;
  const save = cloudWorker(
    "Save projects",
    () => cloudWork("projects", { add: want.list.filter((p) => !want.was.includes(p)), remove: want.was.filter((p) => !want.list.includes(p)) }),
    "go",
  );
  const undo = button("Undo", () => {
    cloudWant = null;
    cloudBlocks.delete("projects");
    cloudShow();
  });
  const bar = el("div", "row", save, undo);
  const changed = () => (bar.hidden = same(want.list, want.was));
  changed();
  return cloudCard(
    "Projects",
    el("p", "hint", s.preparing ? "It is being prepared. Projects can be added once that is done." : "What it can be given work on. It is prepared again when you add one."),
    cloudPicker(want.list, changed),
    bar,
  );
}
function cloudOpener(panel, label, name) {
  const open = cloudPanel === panel;
  const b = button(open ? "Close" : label, () => {
    cloudPanel = open ? "" : panel;
    // Asked again: it may have been signed out, or in, since.
    if (cloudPanel) cloudTools = null;
    cloudShow();
    $("cloudOpen-" + panel)?.focus();
  }, name);
  b.id = "cloudOpen-" + panel;
  b.setAttribute("aria-expanded", String(open));
  return b;
}
function cloudSignIns(m, s) {
  const left = m.claudeEnds ? cloudDays(m.claudeEnds) : null;
  const claude = !s.signIns.claude
    ? "Not signed in"
    : s.signIns.claude === "key"
      ? "An API key"
      : "Your subscription" + (m.claudeEnds ? (left < 0 ? ", ended on " : ", until ") + cloudDay(m.claudeEnds) : "");
  const row = (title, text, warn, ...openers) => el("div", "row", el("div", "grow", el("b", "", title), el("div", warn ? "warn" : "dim", text)), ...openers);
  // With both signed in, one leads its tasks, and the other can be given that.
  const both = s.signIns.claude && s.signIns.codex && s.signIns.codex !== "ended";
  const leads = (which) => (both && (s.lead ?? "claude") === which ? ". Leads its tasks" : "");
  const lead = (which, name) =>
    both && !leads(which) ? [cloudWorker("Have " + name + " lead", () => cloudWork("lead", { lead: which }))] : [];
  return cloudCard(
    "Sign-ins",
    el(
      "div",
      "rows",
      row("Claude Code", claude + leads("claude"), (!s.signIns.claude && !s.signIns.codex) || (left !== null && left <= 30), ...lead("claude", "Claude Code"), cloudOpener("claude", s.signIns.claude ? "Change" : "Add", "Change its Claude Code sign-in")),
      row(
        "Codex",
        ({ key: "An API key", subscription: "Your ChatGPT plan", ended: "Its ChatGPT sign-in has ended" }[s.signIns.codex] ?? "Not signed in") + leads("codex"),
        s.signIns.codex === "ended",
        ...lead("codex", "Codex"),
        cloudOpener("codex", s.signIns.codex ? "Change" : "Add", "Change its Codex sign-in"),
      ),
      row("GitHub", s.signIns.github ? "Signed in" : "Not signed in: public projects only, and nothing is pushed", !s.signIns.github, cloudOpener("github", s.signIns.github ? "Change" : "Add", "Change its GitHub sign-in")),
    ),
  );
}
function cloudChange(which, had) {
  const give = cloudGive([which]);
  return cloudCard(
    (had ? "Another " : "Its ") + { claude: "Claude Code", codex: "Codex", github: "GitHub" }[which] + " sign-in",
    give.box,
    el(
      "div",
      "row",
      cloudWorker(
        "Give it this sign-in",
        () => {
          const given = give.read();
          if (given) cloudWork("signin", given);
        },
        "go",
      ),
      cloudNotNow(),
    ),
  );
}
function cloudSizeCard(m) {
  const s = cloudSize(m.size);
  return cloudCard("Size", el("div", "row", el("div", "grow", el("b", "", cap(m.size)), el("div", "dim", cap(s.is))), cloudOpener("size", "Change", "Change its size")));
}
function cloudResize(m) {
  let size = m.size;
  const go = cloudWorker("Change size", () => (size === m.size ? $("cloudOpen-size").click() : cloudWork("size", { size })), "go");
  return cloudCard("Another size", cloudSizes(size, (v) => (size = v)), el("p", "hint", "It has the new size from its next start."), el("div", "row", go, cloudNotNow()));
}
function cloudRemove(m) {
  return cloudCard(
    "Remove it",
    el("div", "row", el("p", "grow dim", "Deletes " + m.machine + " from Cloudflare with all that is on it."), cloudOpener("remove", "Remove…", "Remove " + m.machine)),
  );
}
function cloudRemoving(m) {
  const typed = cloudField("cloudTyped", "Type its name to go on: " + m.machine, cloudInput("text"));
  return cloudCard(
    "Remove " + m.machine + "?",
    el("p", "", "Work it has not pushed yet is lost. Your hub, your computers and your projects stay as they are."),
    typed.box,
    el(
      "div",
      "row",
      cloudWorker("Remove " + m.machine, () => typed.say(typed.input.value.trim() === m.machine ? "" : "That is not its name.") && cloudWork("remove", { name: typed.input.value }), "danger"),
      cloudNotNow(),
    ),
  );
}
`;
