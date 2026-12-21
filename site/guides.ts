import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";

const origin = "https://hypha.build";
const repo = "https://github.com/goondocks-co/hypha";
export const guides = [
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

/** The id a guide heading is published under: the heading's own text, lower case, spaces as hyphens. */
export const headingId = (label: string) =>
  label
    .toLowerCase()
    .replace(/[^a-z0-9 -]/g, "")
    .replaceAll(" ", "-");

/** The h2 and h3 ids a guide's page carries, from the same markdown the page is built from. */
export function headingsIn(source: string): string[] {
  const ids: string[] = [];
  Bun.markdown.html(source, { tables: true }).replace(/<h([23])>(.*?)<\/h\1>/g, (_, _level, label) => {
    ids.push(headingId(label));
    return "";
  });
  return ids;
}

// The site build runs this file. A test imports the guide list and the heading ids, and must not build.
if (import.meta.main) build(process.argv[2]);

function build(tag: string | undefined) {
  if (!tag || !/^v\d+\.\d+\.\d+$/.test(tag)) throw new Error("Expected a stable release tag");
  const navigation = guides.map((g) => `<a href="/${g.slug}/">${g.title}</a>`).join(" ");
  const write = (file: string, body: string) => writeFileSync(`_site/${file}`, body.trim() + "\n");

  for (const { slug, title, description } of guides) {
    const source = execFileSync("git", ["show", `${tag}:docs/${slug}.md`], { encoding: "utf8" });
    const contents: string[] = [];
    const body = Bun.markdown
      .html(source, { tables: true })
      .replace(/href="(setup|using|safety)\.md"/g, 'href="/$1/"')
      .replaceAll('href="../CONTRIBUTING.md"', `href="${repo}/blob/${tag}/CONTRIBUTING.md"`)
      .replace(/<h([23])>(.*?)<\/h\1>/g, (_, level, label) => {
        const id = headingId(label);
        contents.push(`<a href="#${id}">${label}</a>`);
        const pluginLink =
          slug === "setup" && id === "codex" && !source.includes("codex plugin add hypha@hypha")
            ? '<p>For automatic registration, delivery and renewal, see the <a href="/#codex">Codex plugin setup</a>. This release guide covers the manual MCP connection.</p>'
            : "";
        return `<h${level} id="${id}">${label}</h${level}>${pluginLink}`;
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
<main><details><summary>On this page</summary>${contents.join("")}</details>${body}</main>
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

> Open-source software for handing coding tasks to personal hosts, connected bots, and open coding sessions through Slack. The workspace runs a Cloudflare hub. People link hosts, bots, and sessions with their Slack identity.

## Guides for ${tag}

${guides.map((g) => `- [${g.title}](${origin}/${g.slug}/): ${g.description}`).join("\n")}
- [Configure a host in your browser](${origin}/#settings)
- [Connect a Grok Bot](${origin}/#bot)
- [Codex plugin: registration, inbox delivery, idle wakeups and claim renewal](${origin}/#codex)
- [Connect a session in Claude Code, Grok Build, Antigravity, OpenCode, or Pi](${origin}/#session)
- [Source and releases](${repo})
`,
  );
}
