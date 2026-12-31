// Signing in a machine that has no browser. The machine shows a code; a person approves the code in Slack;
// the machine, which has been asking, is then given a token for that person in that person's workspace.
//
// A machine asks before anyone knows which workspace it belongs to, so these live in one object of their own
// and not in any workspace's.
import { DurableObject } from "cloudflare:workers";
import type { Result } from "@hypha/protocol";
import { updater } from "./updates/cloudflare";
import { secret, sha256 } from "./people";

const LINK_MS = 10 * 60 * 1000;
// A code a person types: no letters or digits that are mistaken for each other.
const CODE = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const code = () =>
  [...crypto.getRandomValues(new Uint8Array(8))].map((b, i) => (i === 4 ? "-" : "") + CODE[b % CODE.length]).join("");

export class Links extends DurableObject<Env> {
  /** Tests move this. */
  now: () => number = () => Date.now();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS links (
      device_hash TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, label TEXT NOT NULL, workspace TEXT, person TEXT, expires INTEGER NOT NULL)`);
  }
  private get sql() {
    return this.ctx.storage.sql;
  }

  // A separate named instance coordinates builds across all workspaces, independent of sign-in traffic.
  checkUpdates() {
    return updater(this.env, this.ctx.storage).check(true);
  }

  alarm() {
    return updater(this.env, this.ctx.storage).check(false);
  }

  updateStatus(build: string) {
    return updater(this.env, this.ctx.storage).inspect(build);
  }

  async start(label: string): Promise<{ device: string; code: string; expires: number }> {
    this.sql.exec("DELETE FROM links WHERE expires <= ?", this.now());
    const device = secret("hyd"),
      userCode = code(),
      expires = this.now() + LINK_MS;
    this.sql.exec(
      "INSERT INTO links (device_hash, code, label, expires) VALUES (?, ?, ?, ?)",
      await sha256(device),
      userCode,
      label.trim().slice(0, 80) || "a host",
      expires,
    );
    return { device, code: userCode, expires };
  }

  approve(userCode: string, workspace: string, person: string): Result<{ label: string }> {
    const r = this.sql
      .exec("SELECT * FROM links WHERE code = ? AND expires > ?", userCode.trim().toUpperCase(), this.now())
      .toArray()[0];
    if (!r)
      return {
        ok: false,
        error: "not_found",
        message: "That code is not waiting. Codes last ten minutes; start again on the host.",
      };
    // Slack sends a form again when its answer was slow. For the same person that changes nothing.
    if (r.person && (r.person !== person || r.workspace !== workspace))
      return { ok: false, error: "wrong_state", message: "That code has already been approved." };
    this.sql.exec("UPDATE links SET workspace = ?, person = ? WHERE device_hash = ?", workspace, person, r.device_hash);
    return { ok: true, label: r.label as string };
  }

  /** What the waiting machine asks. Once approved, this answers once and the link is gone. */
  async poll(
    device: string,
  ): Promise<Result<{ approved: { workspace: string; person: string; label: string } | null }>> {
    const hash = await sha256(device),
      r = this.sql.exec("SELECT * FROM links WHERE device_hash = ? AND expires > ?", hash, this.now()).toArray()[0];
    if (!r) return { ok: false, error: "not_found", message: "This sign-in has expired. Start again." };
    if (!r.person) return { ok: true, approved: null };
    // The code stays until `done`: the token is made in another object, and had that failed after the code
    // was gone, the machine would be told its sign-in had expired with the person's approval already spent.
    return {
      ok: true,
      approved: { workspace: r.workspace as string, person: r.person as string, label: r.label as string },
    };
  }

  /** The machine's token has been made: the code has done its work. */
  async done(device: string): Promise<void> {
    this.sql.exec("DELETE FROM links WHERE device_hash = ?", await sha256(device));
  }
}
