import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const tag = process.argv[2];
if (!tag || !/^v\d+\.\d+\.\d+$/.test(tag)) throw new Error("Expected a stable release tag");
const origin = "https://hypha.build";
const repo = "https://github.com/goondocks-co/hypha";
const guides = [
  {
    slug: "setup",
    title: "Set up Hypha",
    description: "Deploy the Slack hub, connect a personal host or Grok Bot, and run a first task.",
  },
  {
    slug: "using",
    title: "Using Hypha in Slack",
    description: "Assign work, answer questions, stop tasks, and approve requests to use your host.",
  },
  {
    slug: "safety",
    title: "Safety and access",
    description: "Understand host permissions, sandbox boundaries, shared keys, and who can see your work.",
  },
];
const navigation = guides.map((g) => `<a href="/${g.slug}/">${g.title}</a>`).join(" ");
const write = (file: string, body: string) => writeFileSync(`_site/${file}`, body.trim() + "\n");

// The first stable host predates Windows. Keep the opt-in explicit until stable includes both binaries.
const windowsPreview = tag === "v0.1.0";
if (windowsPreview) {
  const home = readFileSync("index.html", "utf8");
  write(
    "index.html",
    home.replace(
      "<pre><code>irm ",
      `<p>Windows is currently available on the beta channel. To try it, run these lines in PowerShell. After linking, run <code>hypha-host update --channel beta</code> to keep following that channel.</p>
<pre><code>$env:HYPHA_VERSION = "0.2.0-beta.1"
irm `,
    ),
  );
}

for (const { slug, title, description } of guides) {
  const source = execFileSync("git", ["show", `${tag}:docs/${slug}.md`], { encoding: "utf8" });
  const contents: string[] = [];
  const body = Bun.markdown
    .html(source, { tables: true })
    .replace(/href="(setup|using|safety)\.md"/g, 'href="/$1/"')
    .replaceAll('href="../CONTRIBUTING.md"', `href="${repo}/blob/${tag}/CONTRIBUTING.md"`)
    .replace(/<h([23])>(.*?)<\/h\1>/g, (_, level, label) => {
      const id = label
        .toLowerCase()
        .replace(/[^a-z0-9 -]/g, "")
        .replaceAll(" ", "-");
      contents.push(`<a href="#${id}">${label}</a>`);
      return `<h${level} id="${id}">${label}</h${level}>`;
    });
  mkdirSync(`_site/${slug}`, { recursive: true });
  write(
    `${slug}/index.html`,
    `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} · Hypha</title><meta name="description" content="${description}">
<link rel="canonical" href="${origin}/${slug}/"><link rel="stylesheet" href="/site.css"><link rel="icon" href="/icon.svg">
</head><body class="docs">
<header><a class="brand" href="/"><img src="/icon.svg" alt="">Hypha</a><a href="${repo}/blob/${tag}/docs/${slug}.md">${tag} · GitHub ↗</a></header>
<nav aria-label="Guides">${navigation}</nav>
<main>${windowsPreview ? '<p>This guide covers 0.1.0. For Windows, see <a href="/#windows">PowerShell setup and host limits</a>.</p>' : ""}<details><summary>On this page</summary>${contents.join("")}</details>${body}</main>
<footer><a href="/">Hypha</a><a href="#top">Back to top ↑</a></footer></body></html>`,
  );
}
write(
  "robots.txt",
  `User-agent: *
Allow: /
Sitemap: ${origin}/sitemap.xml`,
);
const routes = ["/", ...guides.map((g) => `/${g.slug}/`)];
write(
  "sitemap.xml",
  `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${routes.map((route) => `<url><loc>${origin}${route}</loc></url>`).join("\n")}
</urlset>`,
);
write(
  "llms.txt",
  `# Hypha

> Open-source software for handing coding tasks to personal hosts and connected bots through Slack. The workspace runs a Cloudflare hub. People link hosts and bots with their Slack identity.

## Guides for ${tag}

${guides.map((g) => `- [${g.title}](${origin}/${g.slug}/): ${g.description}`).join("\n")}
- [Connect a Grok Bot](${origin}/setup/#grok-bot)
- [Source and releases](${repo})
`,
);
