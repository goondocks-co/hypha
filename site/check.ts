import { readFileSync, statSync } from "node:fs";
import { origin, pages as guidePages } from "./guides";

// Check the same pages and fragment IDs a reader actually gets, including links between guides.
const guides = guidePages(process.argv[2] === "--preview");
const pages = new Map<string, Set<string>>();
const links: { page: string; href: string }[] = [];
for (const page of ["/", "/404.html", ...guides.map(({ slug }) => `/${slug}/`)]) {
  const file = `_site${page}${page.endsWith("/") ? "index.html" : ""}`;
  const ids = new Set<string>();
  pages.set(page, ids);
  new HTMLRewriter()
    .on("[id]", {
      element(el) {
        const id = el.getAttribute("id")!;
        if (ids.has(id)) throw new Error(`${page} has duplicate id "${id}"`);
        ids.add(id);
      },
    })
    .on("[href], [src]", {
      element(el) {
        const href = el.getAttribute("href") ?? el.getAttribute("src")!;
        links.push({ page, href });
      },
    })
    .transform(readFileSync(file, "utf8"));
}

for (const result of JSON.parse(readFileSync("_site/guides.json", "utf8"))) {
  links.push({ page: "/guides.json", href: result.url });
}
for (const { page, href } of links) {
  const url = new URL(href, origin + page);
  if (url.origin !== origin) continue;
  const ids = pages.get(url.pathname);
  if (ids && (!url.hash || ids.has(decodeURIComponent(url.hash.slice(1))))) continue;
  if (!ids && !url.hash && statSync(`_site${url.pathname}`, { throwIfNoEntry: false })?.isFile()) continue;
  throw new Error(`${page} links to missing target ${href}`);
}
console.log(`Checked ${pages.size} pages and ${links.length} links and assets.`);
