// Cloudflare as this program's commands reach it: through one pinned Wrangler, kept in a folder of Hypha's own and run
// with Node directly (why is said in hubtool.ts), in a folder that holds only what the command wrote.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { checkoutWrangler } from "@hypha/hub/artifact";
import { state } from "./config";
import { BUILT } from "./version";

/** Ask the person. A hidden answer is not shown as it is typed. Null when there is nobody to ask. */
export type Ask = (question: string, hidden?: boolean) => Promise<string | null>;
export type Say = (line: string) => void;
/** Run Wrangler in the command's own folder. `input` is written to its stdin, and is how a secret travels. */
export type Wrangler = (
  args: string[],
  o?: { account?: string; input?: string },
) => Promise<{ code: number; out: string; err?: string }>;

/** All that Wrangler said, for a person to read or to look for a refusal in: what it printed, then what it complained of. */
export const all = (r: { out: string; err?: string }): string => `${r.out}\n${r.err ?? ""}`.trim();

/**
 * The folder Wrangler runs in, emptied but for a configuration that says nothing. Wrangler looks for one in the
 * folder it is run in and then in each folder above: with this one there it reads no file of the operator's.
 */
export function empty(stage: string): void {
  rmSync(stage, { recursive: true, force: true });
  mkdirSync(stage, { recursive: true, mode: 0o700 });
  writeFileSync(join(stage, "wrangler.json"), "{}\n");
}

/** What a deploy said: the version now serving, and the Worker's own address when it printed one. */
export function deployed(out: string): { version: string | null; url: string | null } {
  return {
    version: /Current Version ID:\s*([0-9a-f-]{36})/.exec(out)?.[1] ?? null,
    url: /https:\/\/[a-z0-9.-]+\.workers\.dev/.exec(out)?.[0] ?? null,
  };
}

/**
 * Cloudflare saying a Worker is not there, as Wrangler 4 prints it: "on your account" (code 10007) when asked
 * what it serves, "on this account" (code 10090) when told to delete it.
 */
export const NO_WORKER = /This Worker does not exist on (your|this) account/;

/** The accounts this sign-in reaches. Null when Wrangler is not signed in. */
export async function accounts(w: { wrangler: Wrangler }): Promise<{ id: string; name: string }[] | null> {
  const r = await w.wrangler(["whoami", "--json"]);
  try {
    const d = JSON.parse(r.out.slice(r.out.indexOf("{"))) as {
      loggedIn?: boolean;
      accounts?: { id: string; name: string }[];
    };
    return d.loggedIn && d.accounts?.length ? d.accounts : null;
  } catch {
    return null;
  }
}

/** A version range of the one shape Wrangler states its Node in: `>=22.19.0`. Anything else is not judged. */
export function nodeIsEnough(has: string, needs: string): boolean {
  const want = /^>=\s*(\d+)\.(\d+)\.(\d+)$/.exec(needs.trim()),
    got = /^v?(\d+)\.(\d+)\.(\d+)/.exec(has.trim());
  if (!want || !got) return true;
  for (let i = 1; i <= 3; i++) if (Number(got[i]) !== Number(want[i])) return Number(got[i]) > Number(want[i]);
  return true;
}

/** Where the pinned Wrangler is, installing it into Hypha's own folder first if the person agrees. */
async function tool(version: string, ask: Ask, say: Say): Promise<string | null> {
  if (!BUILT) return checkoutWrangler();
  const dir = join(state(), "tools", `wrangler-${version}`),
    entry = join(dir, "node_modules", "wrangler", "bin", "wrangler.js");
  if (existsSync(entry)) return entry;
  say(
    `Cloudflare is reached with its own tool, Wrangler. This needs Wrangler ${version}, kept in ${dir} (nothing is installed anywhere else).`,
  );
  if (!/^y(es)?$/i.test((await ask("Install it there with npm? (y/n) ")) ?? "")) return null;
  // Node without npm is a thing; starting a program that is not there throws.
  const npmAt = Bun.which(process.platform === "win32" ? "npm.cmd" : "npm");
  if (!npmAt)
    return (
      say("npm was not found. It comes with Node.js: install Node from https://nodejs.org and run this again."),
      null
    );
  // Installed beside where it will be and moved into place whole. The folder is this run's own: two first
  // runs at once each install theirs, and the second to finish finds the first's in place and keeps it.
  mkdirSync(dirname(dir), { recursive: true, mode: 0o700 });
  const stage = mkdtempSync(`${dir}.new-`);
  // No Cloudflare value goes to npm: it is given a short list of what it needs.
  const {
    CLOUDFLARE_API_TOKEN: _a,
    CLOUDFLARE_API_KEY: _b,
    CLOUDFLARE_EMAIL: _c,
    CLOUDFLARE_ACCOUNT_ID: _d,
    ...env
  } = process.env;
  const npm = Bun.spawnSync(
    [
      npmAt,
      "install",
      "--prefix",
      stage,
      "--global=false",
      "--no-audit",
      "--no-fund",
      "--package-lock=false",
      `wrangler@${version}`,
    ],
    { stdout: "pipe", stderr: "pipe", env },
  );
  if (npm.exitCode !== 0 || !existsSync(join(stage, "node_modules", "wrangler", "bin", "wrangler.js"))) {
    say(npm.stderr.toString().trim().split("\n").slice(-5).join("\n"));
    say("Wrangler could not be installed.");
    rmSync(stage, { recursive: true, force: true });
    return null;
  }
  try {
    // Moved onto nothing, or it fails: what another run put in place in the meantime is never removed.
    renameSync(stage, dir);
  } catch {
    // What is there and is no install (a folder left half-made) gives way once.
    if (!existsSync(entry))
      try {
        rmSync(dir, { recursive: true, force: true });
        renameSync(stage, dir);
      } catch {
        // Said below.
      }
  }
  rmSync(stage, { recursive: true, force: true });
  if (!existsSync(entry)) return (say("Wrangler could not be put in place."), null);
  // One Wrangler is kept: the one of an earlier release is of no use to this one.
  // Finished ones only: a folder another run is still installing into is not this run's to remove.
  for (const old of readdirSync(dirname(dir)))
    if (/^wrangler-\d+\.\d+\.\d+$/.test(old) && old !== `wrangler-${version}`)
      rmSync(join(dirname(dir), old), { recursive: true, force: true });
  return entry;
}

/** One line from the keyboard. Hidden: nothing typed is shown. Null when there is no keyboard. */
export async function ask(question: string, hidden = false): Promise<string | null> {
  if (!process.stdin.isTTY) return null;
  process.stderr.write(question);
  const stdin = process.stdin;
  if (hidden) stdin.setRawMode(true);
  stdin.resume();
  try {
    return await new Promise<string | null>((done) => {
      let line = "";
      const end = (v: string | null) => (stdin.off("data", on), done(v));
      const on = (chunk: Buffer) => {
        for (const ch of chunk.toString("utf8")) {
          if (ch === "\u0003") return end(null);
          if (ch === "\r" || ch === "\n") return end(line);
          if (ch === "\u007f" || ch === "\b") line = line.slice(0, -1);
          else line += ch;
        }
      };
      stdin.on("data", on);
    });
  } finally {
    if (hidden) (stdin.setRawMode(false), process.stderr.write("\n"));
    stdin.pause();
  }
}

/** Wrangler, ready to run in that folder. Null when it cannot be, which has then been said. */
export async function cloudflare(
  info: { wrangler: string; node: string },
  stage: string,
  say: Say,
  yes: boolean,
): Promise<{ nodeAt: string; entry: string; wrangler: Wrangler } | null> {
  const nodeAt = Bun.which("node");
  const node = nodeAt ? Bun.spawnSync([nodeAt, "--version"], { stdout: "pipe", stderr: "ignore" }) : null;
  const has = node?.exitCode === 0 ? node.stdout.toString().trim() : "";
  if (!nodeAt || !has || !nodeIsEnough(has, info.node)) {
    say(
      `Wrangler ${info.wrangler} needs Node ${info.node || "installed"}${has ? `; this machine has ${has}` : ", and none was found"}. Install Node from https://nodejs.org and run this again.`,
    );
    return null;
  }
  const entry = await tool(info.wrangler, yes ? async () => "y" : ask, say);
  if (!entry) return null;
  const wrangler: Wrangler = async (args, o) => {
    const p = Bun.spawn([nodeAt, entry, ...args], {
      cwd: stage,
      stdin: o?.input == null ? "ignore" : "pipe",
      stdout: "pipe",
      stderr: "pipe",
      env: {
        ...process.env,
        WRANGLER_HIDE_BANNER: "true",
        WRANGLER_SEND_METRICS: "false",
        ...(o?.account && { CLOUDFLARE_ACCOUNT_ID: o.account }),
      },
    });
    if (o?.input != null && p.stdin) (p.stdin.write(o.input), p.stdin.end());
    const [out, err, code] = await Promise.all([
      new Response(p.stdout).text(),
      new Response(p.stderr).text(),
      p.exited,
    ]);
    // Wrangler colours what it prints whatever it is told; what is shown of it here is plain text. The two
    // are kept apart: a warning on the one must not spoil what is read from the other.
    const plainly = (text: string) => text.replace(/\x1b\[[0-9;]*m/g, "");
    return { code, out: plainly(out), err: plainly(err) };
  };
  return { nodeAt, entry, wrangler };
}
