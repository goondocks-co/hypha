// Which Hypha this host is. A release build has its version written in when it is compiled (the tag it was
// built from); run from a checkout, it is the repository's version marked as a checkout.
import root from "../../../package.json";

declare const HYPHA_BUILD_VERSION: string | undefined;

/** True in a release binary: one file that carries its own runtime, and has no source folder beside it. */
export const BUILT = typeof HYPHA_BUILD_VERSION === "string";
export const VERSION: string =
  typeof HYPHA_BUILD_VERSION === "string" ? HYPHA_BUILD_VERSION : `${root.version}+checkout`;
