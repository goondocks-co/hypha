const paths = {
  folder: '<path d="M2 5h8l2 3h10v12H2z"/>',
  search: '<circle cx="10" cy="10" r="6.8"/><path d="m15 15 6 6"/>',
  system: '<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8m-4-4v4"/>',
  light:
    '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/>',
  dark: '<path d="M20.8 14A9 9 0 0 1 10 3.2 9 9 0 1 0 20.8 14Z"/>',
  github:
    '<path fill="currentColor" stroke="none" d="M12 .5a11.8 11.8 0 0 0-3.7 23c.6.1.8-.25.8-.56v-2.2c-3.3.7-4-1.4-4-1.4-.55-1.4-1.33-1.76-1.33-1.76-1.08-.75.08-.73.08-.73 1.2.08 1.83 1.22 1.83 1.22 1.06 1.83 2.8 1.3 3.47 1 .1-.77.42-1.3.76-1.6-2.63-.3-5.4-1.31-5.4-5.86 0-1.29.46-2.34 1.23-3.17-.12-.3-.54-1.5.12-3.13 0 0 1-.32 3.25 1.21a11.4 11.4 0 0 1 5.94 0c2.26-1.53 3.25-1.21 3.25-1.21.66 1.63.24 2.83.12 3.13.77.83 1.23 1.88 1.23 3.17 0 4.56-2.78 5.55-5.42 5.85.43.37.8 1.09.8 2.2v3.28c0 .31.21.67.81.56A11.8 11.8 0 0 0 12 .5Z"/>',
  arrow: '<path d="M4 12h16m-7-7 7 7-7 7"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  book: '<path d="M12 6C9 4 6 4 2 5v14c4-1 7-1 10 1 3-2 6-2 10-1V5c-4-1-7-1-10 1v14"/>',
  close: '<path d="m5 5 14 14M5 19 19 5"/>',
  menu: '<path d="M3 6h18M3 12h18M3 18h18"/>',
  play: '<path d="m7 4 12 8-12 8Z"/>',
  pause: '<path d="M8 5v14m8-14v14" stroke-width="3"/>',
  terminal: '<rect x="2" y="4" width="20" height="16" rx="3"/><path d="m6 9 3 3-3 3m6 0h5"/>',
  leads: '<circle cx="9" cy="8" r="3.5"/><path d="M2 20a7 7 0 0 1 14 0m0-15a3 3 0 0 1 0 6m2 3a6 6 0 0 1 4 6"/>',
  talk: '<path d="M6 4h12a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3h-7l-6 4v-4a3 3 0 0 1-2-3V7a3 3 0 0 1 3-3Z"/><path d="M7 9h10M7 13h6"/>',
  agreements: '<path d="m9 15 6-6m-4-3 1-1a5 5 0 0 1 7 7l-2 2m-4 4-1 1a5 5 0 0 1-7-7l2-2"/>',
  board: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 3v18m6-18v18"/>',
  routine: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  bot: '<rect x="4" y="7" width="16" height="13" rx="3"/><path d="M12 3v4m-3 6v1m6-1v1M2 12v3m20-3v3"/>',
  branch:
    '<circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="5" r="2"/><path d="M6 7v10M18 7c0 7-12 2-12 10"/>',
  copy: '<rect x="8" y="8" width="13" height="13" rx="2"/><path d="M15 5V3H3v12h2"/>',
};
function icon(name: string) {
  if (!Object.hasOwn(paths, name)) throw new Error("Unknown icon: " + name);
  return `<svg class="icon i-${name}" aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${paths[name as keyof typeof paths]}</svg>`;
}
export const repo = "https://github.com/goondocks-co/hypha";
const brand = '<a class="brand" href="/"><img src="/icon.svg" width="38" height="38" alt="">Hypha</a>';
const header = `<a class="skip" href="#content">Skip to content</a>
<header id="top"><div class="wrap bar">
${brand}
<nav id="nav" aria-label="Main"><a href="/#how">How it works</a><a href="/#attention">Your bot</a><a href="/design/">Guides</a><a href="${repo}/releases">Releases</a></nav>
<div class="tools">
<button class="tool" id="search" aria-label="Search guides" title="Search guides (Ctrl or ⌘ K)" hidden>${icon("search")}</button>
<details id="appearance" hidden>
<summary class="tool" aria-label="Appearance" title="Appearance">${icon("system")}${icon("light")}${icon("dark")}${icon("down")}</summary>
<div class="choices" role="group" aria-label="Appearance">
${["System", "Light", "Dark"].map((x) => `<button data-theme-choice="${x.toLowerCase()}" aria-pressed="false">${icon(x.toLowerCase())}${x}</button>`).join("")}
</div></details>
<a class="tool git" href="${repo}" aria-label="Hypha on GitHub" title="GitHub">${icon("github")}</a>
<a class="button small" href="/setup/">Get started ${icon("arrow")}</a>
<button id="menu" class="tool" hidden aria-label="Menu" aria-controls="nav" aria-expanded="false">${icon("menu")}</button>
</div></div></header>
<dialog id="finder" aria-label="Search guides"><div class="query">${icon("search")}<input aria-label="Search guides" type="search" placeholder="Search the guides" autocomplete="off" autofocus/><button aria-label="Close search">${icon("close")}</button></div>
<div id="matches"><div role="status"></div><div id="results"></div></div></dialog>`;
const footer = `<footer><div class="wrap">${brand}<a href="/setup/">Setup</a><a href="/using/">Slack and the hub</a><a href="/safety/">Safety</a><a href="/design/">Design</a><a href="${repo}/issues">Feedback ↗</a><a href="${repo}/blob/main/LICENSE">Apache 2.0</a></div></footer>`;

export function layout(html: string) {
  return html
    .replace("<!-- header -->", header)
    .replace("<!-- footer -->", footer)
    .replace(
      "<head>",
      `<head><meta name="color-scheme" content="light dark">
 <script>try{const mode=localStorage.getItem("hypha.theme");if(mode==="light"||mode==="dark")document.documentElement.dataset.theme=mode}catch{}</script>
 <script defer src="/site.js"></script>`,
    )
    .replace(/<i data-icon="([a-z]+)"><\/i>/g, (_, name) => icon(name));
}
