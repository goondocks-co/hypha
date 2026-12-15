// The routes a harness's hooks call: forms in, plain words out, and nothing a tool call could not do.
import { env, SELF } from "cloudflare:test";
import { PROTOCOL_VERSION } from "@hypha/protocol";
import { describe, expect, it } from "vitest";

let n = 0;
async function world() {
  const ws = `THOOK${++n}`,
    hub = env.HUB.getByName(ws);
  const signIn = async (person: string) => `${ws}.${await hub.issue(person, "test")}`;
  /** `said`: what a plugin says of itself on every call (its protocol, and what it is). */
  const as = (bearer: string, said: Record<string, string> = {}) => ({
    post: (path: string, form: Record<string, string>) =>
      SELF.fetch(`https://hub.example.test${path}`, {
        method: "POST",
        headers: { authorization: `Bearer ${bearer}`, "content-type": "application/x-www-form-urlencoded", ...said },
        body: new URLSearchParams(form),
      }),
    get: (path: string) =>
      SELF.fetch(`https://hub.example.test${path}`, { headers: { authorization: `Bearer ${bearer}`, ...said } }),
    call: (tool: string, args: unknown) => hub.call(bearer.split(".")[1]!, tool, args) as Promise<any>,
  });
  const ann = await signIn("U1");
  return { ann: as(ann), bob: as(await signIn("U2")), as, ws, plugin: (said: Record<string, string>) => as(ann, said) };
}

describe("what hooks call", () => {
  it("lists a session from a form, with what it is", async () => {
    const { ann } = await world();
    const r = await ann.post("/hook/declare", {
      agent: "lead-app",
      kind: "session",
      project: "acme/app",
      description: "Claude Code on a laptop",
      available: "1",
    });
    expect([r.status, await r.text()]).toEqual([200, "ok"]);
    const [me] = (await ann.call("agents", {})).agents;
    expect(me).toMatchObject({
      name: "lead-app",
      kind: "session",
      available: true,
      card: { project: "acme/app", description: "Claude Code on a laptop" },
    });
  });

  it("marks a listed or reachable session away on close and restores it on resume", async () => {
    const { ann } = await world();
    for (const available of ["0", "1"]) {
      const form = { agent: "codex-app", kind: "session", available, project: "acme/app" };
      await ann.post("/hook/declare", form);
      expect((await ann.call("agents", {})).agents[0]).toMatchObject({ here: true, available: available === "1" });
      await ann.post("/hook/declare", { ...form, available: "0", ended: "1" });
      expect((await ann.call("agents", {})).agents[0]).toMatchObject({ here: false, available: false });
    }
  });

  it("gives what arrived as words, and again until the hook says it was read", async () => {
    const { ann, bob } = await world();
    await ann.post("/hook/declare", { agent: "lead-app", kind: "session", available: "1" });
    expect((await ann.get("/hook/inbox?agent=lead-app")).status).toBe(204);
    await bob.call("declare", { agent: "bob-session", kind: "session" });
    const made = await bob.call("create_task", {
      agent: "bob-session",
      ask: "Is the build green?\nSay which job fails.",
      assignee: "lead-app",
    });
    const first = await ann.get("/hook/inbox?agent=lead-app"),
      words = await first.text();
    expect(words).toContain(`You are offered ${made.task.id}. Take it with claim`);
    expect(words).toContain("> Is the build green?\n> Say which job fails.");
    const ids = first.headers.get("x-hypha-ack")!;
    expect(ids).toMatch(/^\d+$/);
    expect(await (await ann.get("/hook/inbox?agent=lead-app")).text()).toBe(words); // not yet said to be read
    expect((await ann.post("/hook/ack", { agent: "lead-app", ids })).status).toBe(200);
    expect((await ann.get("/hook/inbox?agent=lead-app")).status).toBe(204);
  });

  it("keeps a task a session holds, until the task ends or is no longer its own", async () => {
    const { ann, bob } = await world();
    await ann.post("/hook/declare", { agent: "lead-app", kind: "session", available: "1" });
    await ann.call("declare", { agent: "other-app", kind: "session" });
    const made = await ann.call("create_task", { agent: "other-app", ask: "Tidy the notes.", assignee: "lead-app" });
    const { epoch, expires } = await ann.call("claim", { agent: "lead-app", task_id: made.task.id });
    const form = { agent: "lead-app", task: made.task.id, epoch: String(epoch) };
    expect((await ann.post("/hook/renew", form)).status).toBe(200);
    expect((await ann.call("get_task", { task_id: made.task.id })).task.lease.expires).toBeGreaterThanOrEqual(expires);
    expect((await ann.post("/hook/renew", { ...form, epoch: String(epoch + 1) })).status).toBe(400); // not the claim it made
    expect((await bob.post("/hook/renew", form)).status).toBe(403);
    await ann.call("complete", { agent: "lead-app", task_id: made.task.id, epoch, result: "Done." });
    expect((await ann.post("/hook/renew", form)).status).toBe(400); // ended: the keeper stops
  });

  it("is for the signed-in owner of the name only", async () => {
    const { ann, bob } = await world();
    await ann.post("/hook/declare", { agent: "lead-app", kind: "session" });
    expect((await bob.get("/hook/inbox?agent=lead-app")).status).toBe(403);
    expect((await bob.post("/hook/declare", { agent: "lead-app" })).status).toBe(403);
    expect((await SELF.fetch("https://hub.example.test/hook/inbox?agent=lead-app")).status).toBe(401);
    expect(
      (
        await SELF.fetch("https://hub.example.test/hook/inbox?agent=lead-app", {
          headers: { authorization: `Bearer THOOK0.hyp_${"0".repeat(64)}` },
        })
      ).status,
    ).toBe(401);
  });

  it("tells a plugin older than the hub what to run to update it, and takes one that says nothing as current", async () => {
    const { ann, plugin } = await world();
    const form = { agent: "lead-app", kind: "session" };
    expect((await ann.post("/hook/declare", form)).status).toBe(200); // says nothing: the first plugins
    const now = { "hypha-protocol": String(PROTOCOL_VERSION), "user-agent": "hypha-plugin-claude/9.9.9" };
    expect((await plugin(now).post("/hook/declare", form)).status).toBe(200);
    const old = (agent: string) => plugin({ "hypha-protocol": String(PROTOCOL_VERSION - 1), "user-agent": agent });
    const claude = await old("hypha-plugin-claude/0.3.1").post("/hook/declare", form),
      words = await claude.text();
    expect(claude.status).toBe(426);
    expect(words).toContain(`This hub speaks protocol ${PROTOCOL_VERSION}; the caller speaks ${PROTOCOL_VERSION - 1}.`);
    expect(words).toContain("Run `claude plugin marketplace update hypha`, then `claude plugin update hypha@hypha`");
    expect(words).not.toContain("codex");
    expect(words).not.toContain("\n"); // one line: a hook shows it to a person as it is
    const codex = await old("hypha-plugin-codex/0.1.1").get("/hook/inbox?agent=lead-app");
    expect(codex.status).toBe(426);
    expect(await codex.text()).toContain(
      "Run `codex plugin marketplace upgrade hypha`, then `codex plugin add hypha@hypha`",
    );
    // Every route refuses it, and a caller that does not say what it is is told both.
    for (const r of [
      await old("curl/8").post("/hook/ack", { agent: "lead-app", ids: "1" }),
      await old("curl/8").post("/hook/renew", { agent: "lead-app", task: "T-1", epoch: "1" }),
    ]) {
      expect(r.status).toBe(426);
      expect(await r.text()).toMatch(/For Claude Code run .*; for Codex run /);
    }
    // A number that is not one is no protocol at all.
    expect((await plugin({ "hypha-protocol": "soon" }).post("/hook/declare", form)).status).toBe(426);
  });

  it("says whether a sign-in is good, by its label, and lists nothing for having been asked", async () => {
    const { ann, plugin } = await world();
    const r = await ann.get("/hook/whoami");
    expect([r.status, await r.text()]).toEqual([200, "test"]);
    expect((await ann.call("agents", {})).agents).toEqual([]);
    expect((await SELF.fetch("https://hub.example.test/hook/whoami")).status).toBe(401);
    const old = await plugin({ "hypha-protocol": String(PROTOCOL_VERSION - 1) }).get("/hook/whoami");
    expect([old.status, await old.text()]).toEqual([426, expect.stringContaining("claude plugin update hypha@hypha")]);
  });

  it("tells a signed-in task lead that setting a wake address is outside its scope", async () => {
    const { ann, as, ws } = await world();
    const made = await ann.call("create_task", { agent: "host-a", ask: "One" });
    const { epoch } = await ann.call("claim", { agent: "host-a", task_id: made.task.id });
    const { token } = await ann.call("task_token", { agent: "host-a", task_id: made.task.id, epoch, lead: "lead-a" });
    const response = await as(`${ws}.${token}`).post("/hook/wake", { agent: "lead-a" });
    expect(response.status).toBe(403);
  });
});
