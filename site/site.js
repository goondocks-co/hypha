// Static pages and links work on their own. Enhance them when scripting is available.
const menu = document.querySelector("#menu");
const nav = document.querySelector("#nav");
const appearance = document.querySelector("#appearance");
function showMenu(open) {
  menu.setAttribute("aria-expanded", String(open));
  nav.classList.toggle("open", open);
}
menu.hidden = appearance.hidden = false;
menu.onclick = () => showMenu(!nav.classList.contains("open"));
document.addEventListener("click", (e) => {
  if (!menu.contains(e.target)) showMenu(false);
  if (!appearance.contains(e.target)) appearance.open = false;
});
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (appearance.open) {
    appearance.open = false;
    appearance.querySelector("summary").focus();
  }
  if (nav.classList.contains("open")) {
    showMenu(false);
    menu.focus();
  }
});
function theme(mode) {
  if (mode === "dark" || mode === "light") document.documentElement.dataset.theme = mode;
  else delete document.documentElement.dataset.theme;
  for (const btn of appearance.querySelectorAll("button")) {
    btn.setAttribute(
      "aria-pressed",
      String(btn.dataset.themeChoice === (document.documentElement.dataset.theme || "system")),
    );
  }
}
theme(document.documentElement.dataset.theme);
appearance.addEventListener("click", (e) => {
  const choice = e.target.closest("button");
  if (!choice) return;
  const mode = choice.dataset.themeChoice;
  theme(mode);
  try {
    if (mode === "system") localStorage.removeItem("hypha.theme");
    else localStorage.setItem("hypha.theme", mode);
  } catch {}
  appearance.open = false;
  appearance.querySelector("summary").focus();
});
window.addEventListener("storage", (e) => {
  if (e.key === "hypha.theme" || e.key === null) theme(e.newValue);
});

const dialog = document.querySelector("#finder");
const input = dialog.querySelector("input");
const searchStatus = dialog.querySelector('[role="status"]');
const results = dialog.querySelector("#results");
const search = document.querySelector("#search");
let index;
function find() {
  if (!index) return;
  const words = input.value.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const hits = index
    .map((entry) => {
      const title = entry.heading.toLowerCase(),
        full = (entry.guide + " " + entry.body).toLowerCase();
      let score = 0;
      for (const word of words) {
        if (title.includes(word)) score += 5;
        else if (full.includes(word)) score++;
        else return null;
      }
      return { ...entry, score };
    })
    .filter((hit) => hit && (words.length || !hit.url.includes("#")))
    .sort((a, b) => b.score - a.score);
  results.replaceChildren();
  for (const { url, guide, heading } of hits.slice(0, 12)) {
    const link = document.createElement("a"),
      section = document.createElement("small");
    link.href = url;
    link.textContent = heading;
    section.textContent = guide;
    link.append(section);
    results.append(link);
  }
  const count = hits.length;
  if (!count) searchStatus.textContent = "No matches. Try a project, a tool, or a shorter phrase.";
  else if (count > results.childElementCount)
    searchStatus.textContent = `Showing ${results.childElementCount} of ${count} results`;
  else searchStatus.textContent = count === 1 ? "1 result" : `${count} results`;
}
async function openSearch() {
  dialog.showModal();
  input.select();
  if (!index) {
    searchStatus.textContent = "Loading guides…";
    try {
      const response = await fetch("/guides.json");
      if (!response.ok) throw Error();
      index = await response.json();
    } catch {
      searchStatus.textContent = "Couldn't load the guides. Close search and try again.";
      return;
    }
  }
  find();
}
search.hidden = false;
search.onclick = openSearch;
input.oninput = find;
dialog.querySelector("button").onclick = () => dialog.close();
dialog.onclick = (e) => {
  if (e.target === dialog || e.target.closest("a")) dialog.close();
};
document.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
    e.preventDefault();
    if (dialog.open) dialog.close();
    else openSearch();
  }
});
dialog.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    e.preventDefault();
    dialog.close();
    return;
  }
  const focused = document.activeElement;
  if (e.key === "Enter" && focused === input) results.querySelector("a")?.click();
  if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
  e.preventDefault();
  const choices = [input, ...results.querySelectorAll("a")];
  choices[(choices.indexOf(focused) + (e.key === "ArrowDown" ? 1 : -1) + choices.length) % choices.length].focus();
});
for (const pre of document.querySelectorAll("article pre")) {
  const button = document.createElement("button");
  button.className = "copy";
  button.textContent = "Copy";
  button.setAttribute("aria-label", "Copy command or example");
  button.onclick = async () => {
    try {
      await navigator.clipboard.writeText(pre.innerText.trim());
      button.textContent = "Copied";
    } catch {
      const range = document.createRange();
      range.selectNodeContents(pre);
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      button.textContent = "Selected";
    }
    setTimeout(() => (button.textContent = "Copy"), 1600);
  };
  const block = document.createElement("div");
  block.className = "example";
  pre.before(block);
  block.append(pre, button);
}
