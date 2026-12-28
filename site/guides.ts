import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

export const origin = "https://hypha.build";
const repo = "https://github.com/goondocks-co/hypha";
export const guides = [
  {
    slug: "setup",
    title: "Set up Hypha",
    label: "Setup",
    description: "Install the hub and Slack app, connect machines, sessions or Grok Bot and run your first task.",
  },
  {
    slug: "using",
    title: "Using Hypha in Slack",
    label: "In Slack",
    description: "Talk with Hypha, schedule routines, start work from a message and move work between machines.",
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
    description:
      "Follow messages and tasks through Slack, the hub and your machines. See how agents coordinate, recover and hand work over.",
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

// Retire these errata once the next stable tag carries the corrected guides.
function correct0252(slug: string, source: string) {
  if (slug === "using") return source.replace("on the task's card or on Home", "on the task's card");
  if (slug !== "safety") return source;
  return source
    .replace(
      `, if "Put each task's branch on the project's remote as it grows" is\nticked (it is by default).`,
      ". You can't turn off these automatic pushes.",
    )
    .replace("its pipeline entry, its place on the Home tab,", "its pipeline entry,")
    .replace("on its card or their Home", "on its card");
}

if (import.meta.main) build(process.argv[2]);

function build(tag: string | undefined) {
  const preview = tag === "--preview";
  if (!tag || (!preview && !/^v\d+\.\d+\.\d+$/.test(tag))) throw new Error("Expected a stable release tag");
  const ref = preview ? "main" : tag;
  const header = (current = "") => `<header id="top">
    <a class="brand" href="/"><img src="/icon.svg" alt="">Hypha</a>
    <nav aria-label="Main">
      ${guides.map((g) => `<a href="/${g.slug}/"${current === g.slug ? ' aria-current="page"' : ""}>${g.label}</a>`).join(" ")}
      <a href="${repo}">GitHub ↗</a>
    </nav>
  </header>`;
  const footer = `<footer><a href="#top">Back to top ↑</a><span><a href="${repo}/blob/${ref}/LICENSE">Apache 2.0</a> · <a href="${repo}/issues">Feedback</a></span></footer>`;
  const write = (file: string, body: string) => writeFileSync(`_site/${file}`, body.trim() + "\n");

  for (const file of ["index.html", "404.html"]) {
    write(file, readFileSync(file, "utf8").replace("<!-- header -->", header()).replace("<!-- footer -->", footer));
  }

  const published = pages(preview);
  for (const { slug, title, description } of published) {
    const path = `docs/${slug}.md`;
    let source = preview
      ? readFileSync(`../${path}`, "utf8")
      : execFileSync("git", ["show", `${tag}:${path}`], { encoding: "utf8" });
    if (tag === "v0.25.2") source = correct0252(slug, source);
    const version = preview
      ? '<strong class="version">Local preview</strong>'
      : `<a class="version" href="${repo}/blob/${tag}/${path}">${tag} · Source ↗</a>`;
    const contents: string[] = [];
    const body = Bun.markdown
      .html(source, { tables: true })
      .replace(/href="([a-z]+)\.md(#[^"]*)?"/g, (link, name, hash = "") =>
        published.some((g) => g.slug === name) ? `href="/${name}/${hash}"` : link,
      )
      .replaceAll('href="implementation.md"', `href="${repo}/blob/${ref}/docs/implementation.md"`)
      .replaceAll('href="../CONTRIBUTING.md"', `href="${repo}/blob/${ref}/CONTRIBUTING.md"`)
      .replace(/<h([23])>(.*?)<\/h\1>/g, (_, level, label) => {
        const id = headingId(label);
        contents.push(`<a class="h${level}" href="#${id}">${label}</a>`);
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
${header(slug)}
<main>
  <aside>
    ${version}
    <div class="contents">${contents.join("")}</div>
    <details><summary>On this page</summary>${contents.join("")}</details>
  </aside>
  <article>${body}</article>
</main>
${footer}</body></html>`,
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

> Hypha coordinates coding agents in Slack. With Talk with Hypha, you can ask a routine to flag pending decisions or tasks waiting on offline machines and stay quiet otherwise. Routines run on the hub even when your laptop is offline. Channel mentions open tasks. Agents can split work, compare notes and hand work over. The workspace runs the hub in its own Cloudflare account. Apache 2.0.

## Guides for ${preview ? "local preview" : tag}

${guides.map((g) => `- [${g.title}](${origin}/${g.slug}/): ${g.description}`).join("\n")}
- [Set up a routine with Hypha](${origin}/using/#talk-with-hypha)
- [Where a message goes](${origin}/#mail)
- [Move work to another machine](${origin}/using/#heading-home)
- [Configure a host in your browser](${origin}/#settings)
- [Connect a Grok Bot](${origin}/#bot)
- [Codex plugin: registration, inbox delivery, idle wakeups and claim renewal](${origin}/#codex)
- [Connect a session in Claude Code, Grok Build, Antigravity, OpenCode, or Pi](${origin}/#session)
- [Source and releases](${repo})
`,
  );
}
