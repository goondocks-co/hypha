// The routes a harness's hooks call: forms in, plain words out, and nothing a tool call could not do.
import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

let n = 0;
async function world() {
  const ws = `THOOK${++n}`,
    hub = env.HUB.getByName(ws);
  const signIn = async (person: string) => `${ws}.${await hub.issue(person, "test")}`;
  const as = (bearer: string) => ({
    post: (path: string, form: Record<string, string>) =>
      SELF.fetch(`https://hub.example.test${path}`, {
        method: "POST",
        headers: { authorization: `Bearer ${bearer}`, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(form),
      }),
    get: (path: string) =>
      SELF.fetch(`https://hub.example.test${path}`, { headers: { authorization: `Bearer ${bearer}` } }),
    call: (tool: string, args: unknown) => hub.call(bearer.split(".")[1]!, tool, args) as Promise<any>,
  });
  return { ann: as(await signIn("U1")), bob: as(await signIn("U2")), as, ws };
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

  it("tells a signed-in task lead that setting a wake address is outside its scope", async () => {
    const { ann, as, ws } = await world();
    const made = await ann.call("create_task", { agent: "host-a", ask: "One" });
    const { epoch } = await ann.call("claim", { agent: "host-a", task_id: made.task.id });
    const { token } = await ann.call("task_token", { agent: "host-a", task_id: made.task.id, epoch, lead: "lead-a" });
    const response = await as(`${ws}.${token}`).post("/hook/wake", { agent: "lead-a" });
    expect(response.status).toBe(403);
  });
});
