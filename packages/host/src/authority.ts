// This machine's own certificate authority. The proxy uses it to answer, in a host's name, a task's connection
// to a host that has a secret, so it can put the secret on the request. Nothing on the machine trusts it:
// tasks are told to through their environment, and they cannot read its key.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const DAY = 24 * 60 * 60;
/** A host's certificate lasts this long and is made again when less than a week of it is left. */
const LEAF_DAYS = 30,
  LEAF_RENEW = 7 * DAY;
/** The authority lasts ten years and is made again in its last two months. A task trusts the one it started with. */
const CA_DAYS = 3650,
  CA_RENEW = 60 * DAY;

function openssl(...args: string[]): string {
  const r = spawnSync("openssl", args, { encoding: "utf8" });
  if (r.error) throw new Error("This host needs the openssl command to lend secrets to tasks, and it was not found.");
  if (r.status !== 0) throw new Error(`openssl ${args[0]}: ${r.stderr.trim()}`);
  return r.stdout;
}
/** Is this certificate there, and good for at least this many more seconds? */
const lasts = (cert: string, seconds: number) =>
  existsSync(cert) && spawnSync("openssl", ["x509", "-checkend", String(seconds), "-noout", "-in", cert]).status === 0;

/** Make the authority if there is none or it is running out. Returns where its key and certificate are. */
export function ensure(store: string): { key: string; cert: string } {
  const key = join(store, "ca.key"),
    cert = join(store, "ca.pem");
  if (!existsSync(key) || !lasts(cert, CA_RENEW)) {
    mkdirSync(store, { recursive: true, mode: 0o700 });
    const cnf = join(store, "ca.cnf");
    writeFileSync(
      cnf,
      "[req]\ndistinguished_name=dn\nx509_extensions=v3\nprompt=no\n[dn]\nCN=Hypha host (this machine only)\n[v3]\nbasicConstraints=critical,CA:TRUE,pathlen:0\nkeyUsage=critical,keyCertSign,cRLSign\n",
    );
    openssl(
      "req",
      "-x509",
      "-new",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      key,
      "-out",
      cert,
      "-days",
      String(CA_DAYS),
      "-config",
      cnf,
    );
    chmodSync(key, 0o600);
  }
  return { key, cert };
}

const made = (store: string, cert: string) =>
  spawnSync("openssl", ["verify", "-CAfile", join(store, "ca.pem"), cert]).status === 0;

/** A certificate for one host, signed by the authority. Kept, and made again when it is running out or the authority changed. */
export function leaf(store: string, host: string): { key: string; cert: string } {
  if (!/^[a-z0-9.-]+$/.test(host)) throw new Error(`not a host name: ${host}`);
  const ca = ensure(store),
    dir = join(store, "leaf"),
    k = join(dir, `${host}.key`),
    c = join(dir, `${host}.pem`);
  if (!existsSync(k) || !lasts(c, LEAF_RENEW) || !made(store, c)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const ext = join(dir, `${host}.ext`),
      csr = join(dir, `${host}.csr`);
    writeFileSync(ext, `subjectAltName=DNS:${host}\nextendedKeyUsage=serverAuth\nbasicConstraints=CA:FALSE\n`);
    openssl("req", "-new", "-newkey", "rsa:2048", "-nodes", "-keyout", k, "-out", csr, "-subj", `/CN=${host}`);
    openssl(
      "x509",
      "-req",
      "-in",
      csr,
      "-CA",
      ca.cert,
      "-CAkey",
      ca.key,
      "-CAcreateserial",
      "-days",
      String(LEAF_DAYS),
      "-extfile",
      ext,
      "-out",
      c,
    );
    chmodSync(k, 0o600);
  }
  return { key: readFileSync(k, "utf8"), cert: readFileSync(c, "utf8") };
}

/** Where systems keep the list of authorities everyone trusts. */
const SYSTEM_ROOTS = ["/etc/ssl/cert.pem", "/etc/ssl/certs/ca-certificates.crt", "/etc/pki/tls/certs/ca-bundle.crt"];

/**
 * What a task reads to trust the authority: its certificate alone, and added to the system's own list. Written
 * into `to`, a folder the task may read. Returns the environment that makes the usual tools use them.
 */
export function trust(store: string, to: string): Record<string, string> {
  const ca = readFileSync(ensure(store).cert, "utf8"),
    roots = SYSTEM_ROOTS.find(existsSync);
  mkdirSync(to, { recursive: true });
  const alone = join(to, "ca.pem"),
    bundle = join(to, "ca-bundle.pem");
  writeFileSync(alone, ca);
  writeFileSync(bundle, (roots ? `${readFileSync(roots, "utf8")}\n` : "") + ca);
  return {
    NODE_EXTRA_CA_CERTS: alone, // Node and Bun add to their own list
    CODEX_CA_CERTIFICATE: bundle,
    SSL_CERT_FILE: bundle,
    CURL_CA_BUNDLE: bundle,
    GIT_SSL_CAINFO: bundle,
    REQUESTS_CA_BUNDLE: bundle, // these replace the list
  };
}
