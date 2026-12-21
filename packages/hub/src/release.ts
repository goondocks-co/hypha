// Which release of its program an agent says it runs, as the hub shows it beside the agent's name.
//
// A host's card says which release of hypha-host runs there, in `version`, the name an A2A agent card gives
// an agent's own version. It is shown wherever a person is shown their hosts, so that nobody has to sign in
// to a machine to learn whether it has moved to a release. A host that names none is shown as it always
// was. Only a host's is shown: another agent's `version` is its own affair and is not a release of Hypha.
import { version } from "../../../package.json";

declare const HYPHA_HUB_RELEASE: string | undefined;

/**
 * The release this hub is. Built to be carried by a program (`scripts/build-hub.ts`), it is that program's
 * release, written in at the build: a pre-release's hub says the pre-release. Deployed from a checkout, it is
 * the repository's version.
 */
export const RELEASE: string = typeof HYPHA_HUB_RELEASE === "string" ? HYPHA_HUB_RELEASE : version;

/** A release as it is written: three numbers, and at most a short ending such as `+checkout` or `-beta.1`. */
const SHAPE = /^(\d+)\.(\d+)\.(\d+)(?:[-+][0-9A-Za-z.+-]{1,24})?$/;

/** The release a card names in `version`. Null when it names none, or something not written as a release. */
export const said = (card: Record<string, unknown>): string | null =>
  typeof card.version === "string" && SHAPE.test(card.version) ? card.version : null;

/** Is that release an earlier one than the hub's own? Its three numbers alone are compared. */
export function older(release: string, hub: string = RELEASE): boolean {
  const a = SHAPE.exec(release),
    b = SHAPE.exec(hub);
  if (!a || !b) return false;
  for (let i = 1; i <= 3; i++) {
    const left = BigInt(a[i]!),
      right = BigInt(b[i]!);
    if (left !== right) return left < right;
  }
  return false;
}

/** What is shown of it, with a note if it differs from the hub's. Empty when the card names no release. */
export function shown(card: Record<string, unknown>, hub: string = RELEASE): string {
  const release = said(card);
  if (!release) return "";
  if (older(release, hub)) return `${release}, older than the hub`;
  if (older(hub, release)) return `${release}, newer than the hub`;
  return release;
}
