import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { ensure, trust } from "../src/authority";
import { start, type Proxy, type ProxyEvent } from "../src/proxy";
import { PRESETS } from "../src/secrets";

// The proxy stands between a confined task and the network, and makes its certificates with openssl. Windows
// has neither a sandbox Hypha can use nor that command, so a host there never starts one.
const none = process.platform === "win32";
const store = join(mkdtempSync(join(tmpdir(), "hypha-proxy-")), "secrets"),
  shared = mkdtempSync(join(tmpdir(), "hypha-trust-"));
const HOST = "api.example.test",
  KEY = "hy_cred_key00000000000000000000000000000",
  PR = "hy_cred_pr000000000000000000000000000000",
  ONE = "hy_cred_one00000000000000000000000000000";
let upstream: ReturnType<typeof Bun.serve>, proxy: Proxy, env: Record<string, string>;
const usage = Promise.withResolvers<ProxyEvent>();
const seen: { method: string; path: string; authorization: string | null; host?: string | null }[] = [],
  events: ProxyEvent[] = [];

beforeAll(async () => {
  if (none) return;
  // Stands in for the real service. It says what authorization it was sent, so a test can tell the value arrived.
  upstream = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      const u = new URL(req.url);
      seen.push({
        method: req.method,
        path: u.pathname,
        authorization: req.headers.get("authorization"),
        host: req.headers.get("host"),
      });
      if (u.pathname === "/things" && req.headers.get("x-bad"))
        return Response.json({ message: "no" }, { status: 422 });
      if (u.pathname === "/moved")
        return new Response(null, { status: 302, headers: { location: "https://elsewhere.example.test/" } });
      if (u.pathname === "/v1/messages")
        return new Response(
          'data: {"type":"message_start","message":{"model":"model-a","usage":{"input_tokens":3,"cache_read_input_tokens":0,"output_tokens":1}}}\n\ndata: {"type":"message_delta","usage":{"output_tokens":8}}\n\n',
          { headers: { "content-type": "text/event-stream" } },
        );
      return Response.json({ ok: true });
    },
  });
  proxy = await start({
    allow: [`127.0.0.1:${upstream.port}`],
    store,
    project: "acme/app",
    on: (e) => {
      events.push(e);
      if (e.type === "usage") usage.resolve(e);
    },
    forward: () => `http://127.0.0.1:${upstream.port}`,
    creds: [
      { name: "EXAMPLE_KEY", host: HOST, placeholder: KEY, value: "the-real-value" },
      { name: "PR_TOKEN", host: HOST, placeholder: PR, value: "the-real-token", only: PRESETS.pr! },
      { name: "ONE", host: HOST, placeholder: ONE, value: "the-one", only: ["POST /things once"] },
    ],
  });
  env = trust(store, shared);
});
afterAll(async () => {
  if (none) return;
  await proxy.stop();
  await upstream.stop(true);
});

/** What the proxy says to a CONNECT, and, when it opens the way, the reply to one plain request sent through. */
const tunnel = (target: string, request = "") =>
  new Promise<string>((done) => {
    const s = connect(proxy.port, "127.0.0.1", () => s.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`));
    let got = "",
      sent = false;
    s.on("data", (d) => {
      got += d;
      if (!sent && request && got.includes("200 Connection Established")) {
        sent = true;
        s.write(request);
      }
      if (!request || got.includes("\r\n\r\n{")) s.end();
    });
    s.on("close", () => done(got));
  });
/** A request the way a task makes one: through the proxy, trusting this machine's authority. */
const asTask = (path: string, init: RequestInit = {}) =>
  fetch(`https://${HOST}${path}`, {
    ...init,
    proxy: `http://127.0.0.1:${proxy.port}`,
    tls: { ca: readFileSync(env.NODE_EXTRA_CA_CERTS!, "utf8") },
    redirect: "manual",
  } as RequestInit);
const last = () => seen[seen.length - 1]!;

describe.skipIf(none)("where a task may go", () => {
  it("reaches no host or port that is not listed", async () => {
    expect(await tunnel("not-listed.example.test:443")).toStartWith("HTTP/1.1 403");
    expect(events).toContainEqual({ type: "denied", host: "not-listed.example.test", port: 443 });
    expect(await tunnel(`127.0.0.1:${upstream.port! + 1}`)).toStartWith("HTTP/1.1 403");
    expect(await tunnel(`${HOST}:22`)).toStartWith("HTTP/1.1 403");
    expect(await tunnel("http://127.0.0.1/")).toStartWith("HTTP/1.1 403");
  });
  it("passes a listed host through untouched", async () => {
    const got = await tunnel(
      `127.0.0.1:${upstream.port}`,
      `GET /plain HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer ${KEY}\r\nConnection: close\r\n\r\n`,
    );
    expect(got).toContain('{"ok":true}');
    expect(last()).toMatchObject({ path: "/plain", authorization: `Bearer ${KEY}` }); // no secret for this host: the placeholder is all that leaves
  });
  it("carries plain http only to a host and port that are listed", async () => {
    const ok = await fetch(`http://127.0.0.1:${upstream.port}/over-http`, {
      proxy: `http://127.0.0.1:${proxy.port}`,
      headers: { authorization: `Bearer ${KEY}` },
    } as RequestInit);
    expect(await ok.json()).toEqual({ ok: true });
    expect(last()).toMatchObject({
      path: "/over-http",
      authorization: `Bearer ${KEY}`,
      host: `127.0.0.1:${upstream.port}`,
    }); // a secret never rides on plain http
    const no = await fetch("http://not-listed.example.test/", {
      proxy: `http://127.0.0.1:${proxy.port}`,
    } as RequestInit);
    expect(no.status).toBe(403);
  });
});

describe.skipIf(none)("a secret the task does not hold", () => {
  it("is put in place of the placeholder on the way out", async () => {
    const r = await asTask("/v1/things", { headers: { authorization: `Bearer ${KEY}` } });
    expect(r.status).toBe(200);
    expect(last()).toMatchObject({ path: "/v1/things", authorization: "Bearer the-real-value" });
    expect(events).toContainEqual({ type: "used", secrets: ["EXAMPLE_KEY"], host: HOST, status: 200 });
    // And inside Basic authorization, the way git sends it.
    await asTask("/repo.git/info/refs", { headers: { authorization: `Basic ${btoa(`x-access-token:${KEY}`)}` } });
    expect(atob(last().authorization!.slice(6))).toBe("x-access-token:the-real-value");
  });
  it("is not followed to wherever a reply points", async () => {
    const r = await asTask("/moved", { headers: { authorization: `Bearer ${KEY}` } });
    expect(r.status).toBe(302);
  });
});

describe.skipIf(none)("a secret limited to some requests", () => {
  it("is refused on any other, and the request never leaves the host", async () => {
    const before = seen.length;
    for (const [method, path] of [
      ["PUT", "/repos/acme/app/contents/README.md"],
      ["POST", "/graphql"],
      ["GET", "/repos/other/app/pulls"],
      ["PUT", "/repos/acme/app/pulls/1/merge"],
    ] as const) {
      const r = await asTask(path, {
        method,
        ...(method !== "GET" && { body: "{}" }),
        headers: { authorization: `Bearer ${PR}` },
      });
      expect(r.status).toBe(403);
      expect(((await r.json()) as { message: string }).message).toContain("PR_TOKEN");
    }
    expect(seen.length).toBe(before);
    expect(events).toContainEqual({
      type: "refused",
      secret: "PR_TOKEN",
      host: HOST,
      method: "POST",
      path: "/graphql",
    });
  });
  it("is good for one accepted request on a line that says once, as opening a pull request is", async () => {
    const post = (headers: Record<string, string> = {}) =>
      asTask("/things", { method: "POST", body: "{}", headers: { authorization: `Bearer ${ONE}`, ...headers } });
    expect((await post({ "x-bad": "1" })).status).toBe(422); // the service said no: not counted
    expect((await post()).status).toBe(200);
    const before = seen.length,
      again = await post();
    expect(again.status).toBe(403);
    expect(seen.length).toBe(before);
    // The pull-request limit is such a line: it opens one, and reads it.
    const pull = { method: "POST", body: "{}", headers: { authorization: `Bearer ${PR}` } };
    expect((await asTask("/repos/acme/app/pulls", pull)).status).toBe(200);
    expect((await asTask("/repos/acme/app/pulls", pull)).status).toBe(403);
    expect((await asTask("/repos/acme/app/pulls/1", { headers: { authorization: `Bearer ${PR}` } })).status).toBe(200);
  });
});

describe.skipIf(none)("this machine's authority", () => {
  it("keeps its key to the owner and gives tasks only the certificate", () => {
    const ca = ensure(store);
    expect(Bun.file(ca.key).size).toBeGreaterThan(0);
    expect(
      spawnSync("stat", [process.platform === "darwin" ? "-f%Lp" : "-c%a", ca.key], { encoding: "utf8" }).stdout.trim(),
    ).toBe("600");
    expect(readFileSync(env.NODE_EXTRA_CA_CERTS!, "utf8")).not.toContain("PRIVATE KEY");
    expect(readFileSync(env.SSL_CERT_FILE!, "utf8")).toContain(readFileSync(ca.cert, "utf8").trim());
  });
});
