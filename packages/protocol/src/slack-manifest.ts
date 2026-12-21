import manifest from "./slack-manifest.json";

/**
 * The Slack app's manifest with this hub's address in it, ready to paste. The app is created without
 * events because Slack checks the Events URL with a signing secret it only shows once the app exists.
 */
export function slackManifest(url: string, first = false): string {
  const m = structuredClone(manifest) as { settings: Record<string, unknown> };
  if (first) delete m.settings.event_subscriptions;
  // Slack needs HTTPS URLs. Take only the host, and escape it for the JSON strings it goes into.
  const host = JSON.stringify(new URL(url).host).slice(1, -1);
  return JSON.stringify(m, null, 2).replaceAll("YOUR-HUB-ADDRESS", () => host);
}
