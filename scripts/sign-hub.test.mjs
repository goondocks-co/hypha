import assert from "node:assert/strict";
import { generateKeyPairSync, verify } from "node:crypto";
import test from "node:test";
import { signature } from "./sign-hub.mjs";

function keys(type = "ed25519") {
  const { privateKey, publicKey } = generateKeyPairSync(type);
  return {
    pem: privateKey.export({ format: "pem", type: "pkcs8" }),
    pin: JSON.stringify(publicKey.export({ format: "der", type: "spki" }).toString("base64")),
    publicKey,
  };
}

const bytes = Buffer.from('{"format":1}\n');

test("the padded signature covers every byte including the newline", () => {
  const { pem, pin, publicKey } = keys();
  const encoded = signature(bytes, pem, pin + "\n");
  assert.match(encoded, /^[a-zA-Z0-9+/]{86}==$/);
  const sig = Buffer.from(encoded, "base64");
  assert.ok(verify(null, bytes, publicKey, sig));
  assert.ok(!verify(null, bytes.subarray(0, -1), publicKey, sig));
  sig[0] ^= 1;
  assert.ok(!verify(null, bytes, publicKey, sig));
});

test("a missing, mismatched or non-Ed25519 key fails closed", () => {
  const { pem, pin } = keys();
  assert.throws(() => signature(bytes, undefined, pin));
  assert.throws(() => signature(bytes, pem, ""));
  assert.throws(() => signature(bytes, pem, JSON.parse(pin)));
  assert.throws(() => signature(bytes, pem, JSON.stringify({ key: JSON.parse(pin) })));
  assert.throws(() => signature(bytes, pem, keys().pin));
  const other = keys("x25519");
  assert.throws(() => signature(bytes, other.pem, other.pin));
});
