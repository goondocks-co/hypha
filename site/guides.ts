import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

import { layout, repo } from "./layout";

export const origin = "https://hypha.build";
export const guides = [
  {
    slug: "setup",
    title: "Set up Hypha",
    label: "Setup",
    description: "Set up the hub and Slack app, connect a session or bot, and choose where new tasks run.",
  },
  {
    slug: "using",
    title: "Using Slack and the web hub",
    label: "Slack and the hub",
    description: "Find leads, follow their conversations, manage agreements, and move work between hosts.",
  },
  {
    slug: "safety",
    title: "Safety and access",
    label: "Safety",
    description: "Understand host permissions, sandbox boundaries, shared keys, and who can see your work.",
  },
  {
    slug: "design",
    title: "How Hypha works",
    label: "Design",
    description: "See how leads find each other and coordinate work across projects, hosts, and bots.",
  },
];

/** The id a guide heading is published under: the heading's own text, lower case, spaces as hyphens. */
export const headingId = (label: string) =>
  label
    .toLowerCase()
    .replace(/[^a-z0-9 -]/g, "")
    .replaceAll(" ", "-");

// The implementation reference lives on GitHub. Render it locally so an unpublished change can be reviewed.
export function pages(preview: boolean) {
  return preview
    ? [
        ...guides,
        {
          slug: "implementation",
          title: "Implementation reference",
          description: "Hypha protocol and storage details.",
        },
      ]
    : guides;
}

if (import.meta.main) {
  const mode = process.argv[2];
  if (mode !== undefined && mode !== "--preview") throw new Error("Usage: sh site/build.sh [--preview]");
  build(mode === "--preview");
}

function build(preview: boolean) {
  const search: { guide: string; heading: string; body: string; url: string }[] = [];
  const write = (file: string, body: string) => writeFileSync(`_site/${file}`, body.trim() + "\n");

  for (const file of ["index.html", "404.html"]) {
    write(file, layout(readFileSync(file, "utf8")));
  }

  const published = pages(preview);
  for (const { slug, title, description } of published) {
    const path = `docs/${slug}.md`;
    const source = readFileSync(`../${path}`, "utf8");
    const version = preview
      ? '<strong class="version">Local preview</strong>'
      : `<div class="version"><a href="${repo}/blob/main/${path}">Source on main ↗</a>
        This guide may include features newer than the <a href="${repo}/releases/latest">latest release</a>.</div>`;
    const contents: string[] = [];
    const body = Bun.markdown
      .html(source, { tables: true })
      .replace(/href="([a-z]+)\.md(#[^"]*)?"/g, (link, name, hash = "") =>
        published.some((g) => g.slug === name) ? `href="/${name}/${hash}"` : link,
      )
      .replaceAll('href="implementation.md"', `href="${repo}/blob/main/docs/implementation.md"`)
      .replaceAll('href="../CONTRIBUTING.md"', `href="${repo}/blob/main/CONTRIBUTING.md"`)
      .replace(/<h([23])>(.*?)<\/h\1>/g, (_, level, label) => {
        const id = headingId(label);
        contents.push(`<a class="h${level}" href="#${id}">${label}</a>`);
        return `<h${level} id="${id}">${label}</h${level}>`;
      });
    // Index the same sections as the table of contents. Only the search dialog downloads this file.
    const guide = guides.find((g) => g.slug === slug)?.label ?? title;
    const text = (html: string) =>
      html
        .replace(/<[^>]*>/g, " ")
        .replaceAll("&#39;", "'")
        .replaceAll("&amp;", "&")
        .replaceAll("&quot;", '"')
        .replace(/\s+/g, " ")
        .trim();
    for (const section of body.split(/(?=<h[23] id=")/)) {
      const heading = section.match(/^<h[23] id="([^"]+)">(.*?)<\/h[23]>/);
      search.push({
        guide,
        heading: heading ? text(heading[2]) : title,
        body: text(section),
        url: `/${slug}/` + (heading ? "#" + heading[1] : ""),
      });
    }
    const links = published
      .map(
        (g) =>
          `<a href="/${g.slug}/"${g.slug === slug ? ' aria-current="page"' : ""}>${"label" in g ? g.label : g.title}</a>`,
      )
      .join("");
    mkdirSync(`_site/${slug}`, { recursive: true });
    write(
      `${slug}/index.html`,
      layout(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} · Hypha</title><meta name="description" content="${description}">
<link rel="canonical" href="${origin}/${slug}/"><link rel="stylesheet" href="/site.css"><link rel="icon" href="/icon.svg">
</head><body class="docs">
<!-- header -->
<main id="content" class="wrap guide-layout">
  <aside class="guide-nav"><strong>Guides</strong><nav aria-label="Guides">${links}</nav>${version}</aside>
  <details class="mobile-toc"><summary>On this page</summary>${contents.join("")}</details>
  <article>${body}<a class="back" href="#top">Back to top ↑</a></article>
  <aside class="contents"><strong>On this page</strong>${contents.join("")}</aside>
</main>
<!-- footer --></body></html>`),
    );
  }
  write("guides.json", JSON.stringify(search));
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

> Hypha connects coding sessions and bots across projects and hosts. Leads can find each other, ask questions, record agreements, and hand work over. Ask Hypha in Slack what needs your attention, set routines, and answer questions in task threads. Inspect the work and manage your agent’s memory in the web hub. Run the open-source hub in your own Cloudflare account.

## Guides${preview ? " (local preview)" : ""}

${guides.map((g) => `- [${g.title}](${origin}/${g.slug}/): ${g.description}`).join("\n")}
- [Message Hypha in Slack](${origin}/using/#talk-with-hypha)
- [Update an existing Slack app for agent DMs](${origin}/setup/#slack-agent)
- [Set up a routine with Hypha](${origin}/using/#what-deserves-an-interruption)
- [Explore the hub and Slack](${origin}/#how)
- [Where routr and Myco fit](${origin}/design/#where-routr-and-myco-fit)
- [How leads coordinate](${origin}/using/#compare-notes)
- [Move work to another host](${origin}/using/#heading-home)
- [Configure a host in your browser](${origin}/setup/#2-choose-where-code-runs)
- [Run work on a cloud host](${origin}/setup/#cloud-host)
- [Review or clear memory](${origin}/using/#what-does-the-bot-remember)
- [Connect Grok Bot or Meta Muse](${origin}/#bot)
- [Codex plugin: registration, inbox delivery, idle wakeups, and claim renewal](${origin}/setup/#codex)
- [Connect a session in Claude Code, Grok Build, Antigravity, OpenCode, or Pi](${origin}/#session)
- [Source](${repo})
- [GitHub Releases](${repo}/releases)
`,
  );
}
