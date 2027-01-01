// Share the look and the frame of Hypha's browser pages here. What only one page shows or does
// stays with that page. The slots take HTML the caller has built. We escape all plain text here.
export const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

export const STYLE = `
:root{color-scheme:dark;--bg:#271f2c;--card:#342c39;--well:#2b2330;--ink:#f5f0e9;--muted:#c6bdc7;--mint:#b7d9c3;--go:#d4ebdc;--line:#544758;--edge:#625568;--amber:#efc58a;--red:#f6ada2;--shadow:#211b25;--primary:#18191a}
@media(prefers-color-scheme:light){:root{color-scheme:light;--bg:#f8f6f2;--card:white;--well:#f0edf1;--ink:#2a2233;--muted:#615866;--mint:#246346;--go:#285b44;--primary:white;--line:#dfd9df;--edge:#cfc7d1;--amber:#845004;--red:#97372f;--shadow:#ebe6e4}}
*{box-sizing:border-box;min-width:0}
html{background:var(--bg);color:var(--ink);font:15px/1.55 Inter,system-ui,sans-serif;overflow-wrap:anywhere}
header,.brand,.row,nav,header form{display:flex;align-items:center;gap:.65rem;flex-wrap:wrap}
header{gap:1.5rem;padding:15px 0;border-bottom:1px solid var(--line)}
.brand{font:bold 26px Georgia,serif;gap:.55rem;color:inherit;text-decoration:none}
.brand svg{width:38px;height:38px}
.context{border-left:1px solid var(--line);padding-left:1.5rem;font-size:1.15rem;font-weight:bold}
.cap{display:block}th,.cap{font:600 .72rem/1.4 ui-monospace,monospace;letter-spacing:.06em;text-transform:uppercase;color:var(--muted)}
p,h1,h2,h3{margin:0}
h2{font:bold 21px/1.2 Georgia,serif}
h3{font:600 1.03rem/1.4 system-ui}
small,footer,.dim,time{color:var(--muted);font-size:.9rem}
.end,time{margin-left:auto}
a{color:var(--mint);text-underline-offset:4px;font-weight:600}
a:hover{text-decoration-thickness:2px}
:focus-visible{outline:2px solid var(--mint);outline-offset:3px}

body{margin:auto;max-width:1480px;padding:0 32px 20px}
button,.button,summary{cursor:pointer;font:600 14px/1.4 system-ui;color:inherit}
button,.button,.picker>summary{background:var(--card);border:1px solid var(--edge);border-radius:7px;padding:8px 14px;text-decoration:none}
a:hover,summary:hover{text-decoration:underline}
.shell{display:grid;grid-template-columns:190px 1fr;gap:26px}
aside{border-right:1px solid var(--line);padding:25px 18px 0 0;min-height:calc(100vh - 96px)}
nav{display:grid;gap:6px;margin-top:12px}
nav a,.filters a,.filters span{display:flex;align-items:center;gap:9px;padding:10px 12px;border-radius:8px;font-size:14px;color:var(--muted);text-decoration:none}
nav a b{margin-left:auto}
nav a+.cap{margin-top:14px}
nav a:hover,.filters a:hover,.choices a:hover{background:var(--well)}
body a[aria-current=page],body a[aria-current=page]:hover{background:var(--go);color:var(--primary);font-weight:800;box-shadow:inset 0 -3px var(--mint)}
nav svg{width:18px;height:18px;stroke:currentColor;fill:none;stroke-width:1.7}
main{padding-top:20px}
.top{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;margin-bottom:8px}.top>.row{margin-left:auto}
h1{font:bold 32px/1.3 Georgia,serif}
.picker{position:relative}
.picker>summary{display:flex;align-items:center;gap:14px;justify-content:space-between;min-width:190px}
.picker summary:after{content:"⌄";font-size:18px;line-height:1;margin-top:-6px}
.choices{position:absolute;right:0;top:calc(100% + 5px);width:min(240px,90vw);z-index:3;max-height:50vh;overflow:auto;background:var(--card);border:1px solid var(--edge);border-radius:9px;box-shadow:0 8px 20px #140e192b;padding:6px}
.choices a{display:block;padding:9px;border-radius:5px;text-decoration:none}
.count,.tag{display:inline-block;font:600 12px/20px system-ui;background:var(--well);border-radius:5px;padding:1px 8px}
.count{border-radius:20px;border:1px solid var(--edge);margin-left:6px;vertical-align:2px}
.ok,.id{color:var(--mint)}.warn{color:var(--amber)}.bad{color:var(--red)}
.id{font:bold 13px ui-monospace,monospace}
.card{border:1px solid var(--edge);border-radius:12px;background:var(--card)}
.filters{display:flex;gap:5px;margin:18px 0 12px;flex-wrap:wrap}
.filters a,.filters span{padding:7px 11px}
.log{overflow:hidden}
.entry{display:grid;align-items:center;gap:14px;padding:13px 16px;font-size:14px}
.entry+.entry{border-top:1px solid var(--line)}
.entry small{display:block;font-size:13px}
.entry.cap{background:var(--well);font-size:11px}
.blank{padding:44px 16px;text-align:center;margin-top:22px}
.blank p{margin:8px 0}
@media(max-width:800px){
.shell{grid-template-columns:1fr;gap:0}aside{border:0;padding:0;min-height:0}aside .cap,nav a+.cap{display:none}
nav{display:flex;flex-wrap:nowrap;overflow:auto;white-space:nowrap;border-bottom:1px solid var(--line);padding-bottom:10px}
nav a{flex:none}
body{padding:0 16px 24px}header{gap:12px}.context{padding-left:14px}header form.end{justify-content:space-between;width:100%}
nav a{padding:10px 8px;gap:6px}nav svg{display:none}
h1{font-size:27px}.picker>summary{min-width:155px}
}
.field{display:flex;flex-direction:column;gap:.3rem;min-width:0}
.field>label,.label{font-weight:600}
.hint{color:var(--muted);font-size:.9rem;max-width:46rem}
.two{display:grid;grid-template-columns:repeat(auto-fit,minmax(14rem,1fr));gap:1.1rem 1.5rem}
input[type=text],input[type=search],input[type=password],input[type=number],select{font:inherit;width:100%;min-height:2.4rem;padding:.4rem .6rem;border:1px solid var(--edge);border-radius:6px;background:var(--well);color:inherit}
table{border-collapse:collapse;width:100%}
td,th{text-align:left;padding:.5rem 1rem .5rem 0;border-bottom:1px solid var(--line);vertical-align:top}
tr:last-child td{border-bottom:0}
button:hover{border-color:var(--mint)}
button.go,.button.go{background:var(--go);border-color:var(--go);color:var(--primary)}
.notice{margin:clamp(2rem,7vh,5rem) auto 0;max-width:36rem;display:grid;padding:clamp(1.25rem,4vw,2.2rem);gap:1.15rem;box-shadow:6px 7px var(--shadow)}
.notice h1{font:bold clamp(1.8rem,5vw,2.1rem)/1.15 Georgia,serif;text-wrap:balance}
.notice .actions{display:flex;align-items:center;gap:.65rem;flex-wrap:wrap;padding-top:1.2rem;border-top:1px solid var(--line)}
.notice button,.notice .button{display:flex;align-items:center;font-size:1rem;min-height:44px}
.notice .alert{border-left:3px solid var(--amber);padding-left:1rem}
button.danger{color:var(--red);border-color:var(--red)}
.switch{display:grid;grid-template-columns:auto minmax(0,1fr);gap:.1rem .9rem;align-items:start;cursor:pointer}
.switch input{appearance:none;width:2.6rem;height:1.5rem;margin:.1rem 0 0;border-radius:99px;background:var(--well);border:1px solid var(--edge);position:relative;cursor:pointer;transition:background .15s}
.switch input::after{content:"";position:absolute;top:2px;left:2px;width:1.1rem;height:1.1rem;border-radius:50%;background:var(--muted);transition:transform .15s,background .15s}
.switch input:checked{background:#4d6b58;border-color:var(--mint)}
.switch input:checked::after{transform:translateX(1.1rem);background:#d4ebdc}
.switch input:disabled{opacity:.6;cursor:default}
.switch b{grid-column:2}.switch .hint{grid-column:2}
@media (prefers-reduced-motion:reduce){.switch input,.switch input::after{transition:none}}
 .rows{border:1px solid var(--edge);border-radius:8px;background:var(--well)}
.rows:empty{display:none}
.rows>.row{padding:.4rem .8rem;min-height:2.6rem}
.rows>.row+.row{border-top:1px solid var(--line)}
.grow{flex:1 1 auto}
[hidden]{display:none!important}
`;

const logo = `<svg aria-hidden="true" viewBox="0 0 160 160" fill="none">
  <rect width="160" height="160" rx="36" stroke="#544758" stroke-width="3" fill="#2a2233"/>
  <g transform="translate(80 80) scale(0.82) translate(-80 -80)"><g stroke-linecap="round" stroke-linejoin="round">
    <path d="M44,132 L44,28 M116,132 L116,28 M44,95 L116,65" stroke="#abcfb8" stroke-width="10"/>
    <path d="M80,80 L80,47" stroke="#edbf7f" stroke-width="5"/>
    <circle cx="44" cy="28" r="8.5" fill="#edbf7f"/>
    <circle cx="116" cy="28" r="8.5" fill="#edbf7f"/>
    <circle cx="44" cy="132" r="8.5" fill="#abcfb8"/>
    <circle cx="116" cy="132" r="8.5" fill="#abcfb8"/>
    <circle cx="44" cy="95" r="9.5" fill="#c4e0cf"/>
    <circle cx="116" cy="65" r="9.5" fill="#c4e0cf"/>
    <circle cx="80" cy="80" r="7.5" fill="#edbf7f"/>
    <circle cx="80" cy="47" r="6" fill="#ffb4a1"/>
  </g></g>
</svg>`;

export function header(label: string, title: string, right = ""): string {
  return `<header><a class="brand" href="/">${logo}Hypha</a><div class="context"><span class="cap">${esc(label)}</span>${esc(title)}</div>${right}</header>`;
}

export interface MenuItem {
  label: string;
  href: string;
  count?: number | undefined;
  current?: boolean;
  path?: string;
  /** Words above it, where a new group begins. */
  head?: string | undefined;
}

export function menu(items: MenuItem[], caption = ""): string {
  const links = items.map(({ label, href, count, current, path, head }) => {
    const icon = path ? `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${esc(path)}"/></svg>` : "";
    return `${head ? `<span class="cap">${esc(head)}</span>` : ""}<a href="${esc(href)}"${current ? ' aria-current="page"' : ""}>${icon}${esc(label)}${count === undefined ? "" : ` <b>${esc(String(count))}</b>`}</a>`;
  });
  return `<aside>${caption ? `<span class="cap">${esc(caption)}</span>` : ""}<nav aria-label="Pages">${links.join("")}</nav></aside>`;
}

export function frame(top: string, navigation: string, content: string): string {
  return `${top}<div class="shell">${navigation}<main>${content}</main></div>`;
}

/** A short message or a choice needs no menu. The heading and optional status are plain text. */
export function notice(top: string, heading: string, body: string, status = ""): string {
  return `${top}<main class="notice card">${status ? `<p><span class="tag bad">${esc(status)}</span></p>` : ""}<h1>${esc(heading)}</h1>${body}</main>`;
}
