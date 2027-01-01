// What Hypha's own agent knows about Hypha: an Agent Skill (agentskills.io), which it reads when a question calls for it.
// Its parts are the guides that people read at hypha.build, so there is one text to keep right. They come with the hub,
// and change when it updates itself.
import { manifest, parseSkill } from "agents/skills";
import design from "../../../docs/design.md" with { type: "text" };
import safety from "../../../docs/safety.md" with { type: "text" };
import setup from "../../../docs/setup.md" with { type: "text" };
import using from "../../../docs/using.md" with { type: "text" };
import skill from "../skills/hypha/SKILL.md" with { type: "text" };

const SITE = "https://hypha.build",
  SOURCE = "https://github.com/goondocks-co/hypha/blob/main/docs",
  GUIDES = { using, setup, safety, design };
/** A part longer than this is given by its own headings: all that is read stays in the talk, and is sent again with it. */
const PART = 6_000;

/** What stands under each heading of this depth, and what comes before the first. A # in a block of code is no heading. */
function cut(text: string, mark: string): { title: string; text: string }[] {
  const parts = [{ title: "", text: "" }];
  let code = false;
  for (const line of text.split("\n")) {
    if (/^\s*```/.test(line)) code = !code;
    if (!code && line.startsWith(`${mark} `)) parts.push({ title: line.slice(mark.length + 1), text: "" });
    parts.at(-1)!.text += `${line}\n`;
  }
  return parts.filter((p) => p.text.trim());
}
const slug = (title: string) =>
  title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "") || "start";

function parts(guide: string, source: string) {
  const text = source
    .replace(/<a id="[^"]*"><\/a>\n?/g, "")
    .replace(/\]\((?!https?:)([^)#]*)(#[^)]*)?\)/g, (_, file: string, at = "") => {
      const page = file ? file.replace(/\.md$/, "") : guide;
      return page in GUIDES ? `](${SITE}/${page}/${at})` : `](${SOURCE}/${file}${at})`;
    });
  // A heading is there once in a guide: links lead to it.
  return cut(text, "##")
    .flatMap((p) => (p.text.length > PART ? cut(p.text, "###").map((s) => ({ ...s, title: s.title || p.title })) : [p]))
    .map((p) => ({ path: `references/${guide}/${slug(p.title)}.md`, content: p.text }));
}

const read = parseSkill(skill, { directory: "hypha" });
if (!read.ok) throw new Error(`skills/hypha/SKILL.md: ${read.error.message}`);
const { name, description, body } = read.value;
/** The skill for a hub at this address, which then stands in the guides where they leave a place for it. */
export const guides = (hub: string) =>
  manifest({
    id: "hypha",
    skills: [
      {
        name,
        description,
        body,
        resources: Object.entries(GUIDES).flatMap(([guide, text]) =>
          parts(guide, hub ? text.replace(/<hub>|\bHUB_URL\b/g, hub) : text),
        ),
      },
    ],
  });
