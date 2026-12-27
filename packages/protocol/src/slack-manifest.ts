import manifest from "./slack-manifest.json";

/**
 * The Slack app's manifest with this hub's address in it, ready to paste. The app is created without
 * events because Slack checks the Events URL with a signing secret it only shows once the app exists.
 * A hub that goes by another command (SLASH_COMMAND) gets that one: two apps in a workspace cannot share it.
 */
export function slackManifest(url: string, first = false, command = "/hypha"): string {
  const m = structuredClone(manifest) as { settings: Record<string, unknown> };
  if (first) delete m.settings.event_subscriptions;
  // Slack needs HTTPS URLs. Take only the host, and escape it for the JSON strings it goes into.
  const host = JSON.stringify(new URL(url).host).slice(1, -1);
  return renamed(JSON.stringify(m, null, 2), command).replaceAll("YOUR-HUB-ADDRESS", () => host);
}

/**
 * A workspace may give the command another name (a second install beside the first). Text is written with `/hypha`
 * and renamed on the way out, also inside JSON, where a new line before it reads `\n`.
 */
export const renamed = (text: string, command?: string): string =>
  command && command !== "/hypha" ? text.replace(/(?<!(?<!\\)\w|\/)\/hypha\b(?!-)/g, command) : text;
