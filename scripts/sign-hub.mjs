// This runs under Node in a fresh release job without installing or loading the project's dependencies.
import { createPrivateKey, createPublicKey, sign } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export function signature(bytes, pem, pin) {
  const expected = JSON.parse(pin);
  if (!pem?.startsWith("-----BEGIN PRIVATE KEY-----")) throw new Error("The hub requires a PKCS8 private key.");
  const key = createPrivateKey(pem);
  if (
    key.asymmetricKeyType !== "ed25519" ||
    createPublicKey(key).export({ type: "spki", format: "der" }).toString("base64") !== expected
  ) {
    throw new Error("The hub signing key does not match the pinned Ed25519 key.");
  }
  return sign(null, bytes, key).toString("base64");
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const pin = readFileSync("deploy/hub/public-key.json", "utf8");
  const bytes = readFileSync("release-files/hub.json");
  writeFileSync("release-files/hub.sig", signature(bytes, process.env.HYPHA_HUB_SIGNING_KEY, pin));
}
