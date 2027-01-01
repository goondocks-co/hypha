// All examples are local. No hub, Slack or model requests.
function picker(selector, select) {
  const group = document.querySelector(selector);
  const buttons = group.querySelectorAll("button[aria-pressed]");
  function choose(step, manual = false) {
    buttons.forEach((button, i) => button.setAttribute("aria-pressed", String(i === step)));
    select(step, manual);
  }
  buttons.forEach((button, i) => (button.onclick = () => choose(i, true)));
  group.hidden = false;
  return choose;
}
function tour(nav, ...panels) {
  const groups = panels.map((selector) => document.querySelectorAll(selector));
  picker(nav, (step) => {
    for (const group of groups) group.forEach((panel, i) => (panel.hidden = i !== step));
  })(0);
}
tour("#mail .demo-nav", ".view", ".context>div");
tour(".routine .demo-nav", ".routine figure");
tour(".dm-options", ".dm-result p");

const undo = document.querySelector(".undo-example");
const change = undo.previousElementSibling;
const original = change.querySelector("del").textContent;
undo.hidden = false;
undo.querySelector("button").onclick = (e) => {
  change.hidden = !change.hidden;
  e.currentTarget.textContent = change.hidden ? "Replay example" : "Undo";
  undo.querySelector("span").textContent = change.hidden ? "Restored in this example. " + original : "";
};

const flow = document.querySelector(".flow");
const map = flow.querySelector(".network");
const playback = flow.querySelector(".playback");
const captions = flow.querySelectorAll("figcaption p");
const motion = matchMedia("(prefers-reduced-motion: reduce)");
let running = !motion.matches,
  visible = false,
  timer;
function update() {
  clearInterval(timer);
  playback.setAttribute("aria-label", running ? "Pause example" : "Play example");
  flow.classList.toggle("playing", running);
  if (running && visible && !document.hidden) {
    map.unpauseAnimations();
    timer = setInterval(() => show((Number(flow.dataset.step) + 1) % captions.length), 7000);
  } else map.pauseAnimations();
}
const show = picker(".sequence", (step, manual) => {
  flow.dataset.step = String(step);
  captions.forEach((caption, i) => (caption.hidden = step !== i));
  if (manual) {
    running = false;
    update();
  }
});
playback.onclick = () => {
  running = !running;
  update();
};
motion.onchange = () => {
  running = !motion.matches;
  update();
};
document.addEventListener("visibilitychange", update);
new IntersectionObserver(([entry]) => {
  visible = entry.isIntersecting;
  update();
}).observe(flow);
update();

// Give the example no access to an actual host or its settings.
const hostPreview = document.querySelector(".host-preview");
const repos = hostPreview.querySelectorAll(".repos input");
function previewHost() {
  const all = hostPreview.querySelector('[value="all"]').checked;
  const taking = hostPreview.querySelector('[role="switch"]').checked;
  const harness = hostPreview.querySelector("select").value;
  hostPreview.querySelector(".repos").hidden = all;
  hostPreview.querySelector(".every").hidden = !all;
  const chosen = Array.from(repos)
    .filter((repo) => repo.checked)
    .map((repo) => repo.labels[0].textContent.trim());
  const scope = all ? "all projects in ~/Repos" : chosen.join(" and ");
  const output = hostPreview.querySelector("output");
  if (!taking) output.textContent = "This host is connected. Turn on Take work to accept tasks.";
  else if (!scope) output.textContent = "Pick a project for this host to work on.";
  else output.textContent = `Your desktop can take tasks for ${scope}. ${harness} leads by default.`;
}
hostPreview.querySelector(".host-controls").inert = false;
hostPreview.addEventListener("change", previewHost);
previewHost();

// The homepage already links to each repository and its releases. Enhance those links after load.
async function showProjectActivity() {
  const response = await fetch("https://api.chriskirby.net/v1/projects", {
    credentials: "omit",
    referrerPolicy: "no-referrer",
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) return;
  const { projects } = await response.json();
  if (!Array.isArray(projects)) return;
  for (const link of document.querySelectorAll("a.release")) {
    const project = projects.find((p) => link.pathname === `/${p?.repo}/releases`);
    if (!project) continue;
    const activity = link.parentElement.querySelector(".activity");
    if (activity && project.active === true) {
      activity.classList.add("active");
      activity.textContent = "Active on GitHub";
      activity.title = "Pushed to GitHub in the last 90 days";
    }
    const { version, url } = project.release ?? {};
    if (typeof version !== "string" || !/^v[0-9][0-9a-z.+-]*$/i.test(version)) continue;
    // Accept both plain tags and namespaced tags like myco/v2.0.0-beta.9 in this repository.
    const tags = link.href + "/tag/";
    const name = link.pathname.split("/")[2];
    if (url !== tags + version && url !== tags + name + "/" + version) continue;
    link.href = url;
    link.textContent = version;
  }
}
window.addEventListener("load", () => showProjectActivity().catch(() => {}));
