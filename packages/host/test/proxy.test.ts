import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { get as httpGet } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { ensure, leaf, trust } from "../src/authority";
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
  it("refuses a host that is not listed", async () => {
    expect(await tunnel("not-listed.example.test:443")).toStartWith("HTTP/1.1 403");
    expect(events).toContainEqual({ type: "denied", host: "not-listed.example.test", port: 443 });
  });
  it("refuses a listed host on a port that is not", async () => {
    expect(await tunnel(`127.0.0.1:${upstream.port! + 1}`)).toStartWith("HTTP/1.1 403");
    expect(await tunnel(`${HOST}:22`)).toStartWith("HTTP/1.1 403");
  });
  it("refuses anything that is not a host and a port", async () => {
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
  it("is not a web server", async () => {
    const r = await fetch(`http://127.0.0.1:${proxy.port}/`);
    expect(r.status).toBe(405);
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
  it("writes the parsed authority for a plain HTTP request", async () => {
    const local = Bun.serve({ hostname: "localhost", port: 0, fetch: (req) => new Response(req.headers.get("host")) });
    const p = await start({ allow: [`localhost:${local.port}`], creds: [], store, project: "acme/app" });
    try {
      const authority = `LOCALHOST:${local.port}`;
      const body = await new Promise<string>((resolve, reject) => {
        const request = httpGet(
          { hostname: "127.0.0.1", port: p.port, path: `http://${authority}/`, headers: { host: authority } },
          (response) => {
            let text = "";
            response
              .setEncoding("utf8")
              .on("data", (part) => {
                text += part;
              })
              .on("end", () => resolve(text))
              .on("error", reject);
          },
        );
        request.on("error", reject);
      });
      expect(body).toBe(authority.toLowerCase());
    } finally {
      await p.stop();
      await local.stop(true);
    }
  });
});

describe.skipIf(none)("a secret the task does not hold", () => {
  it("is put in place of the placeholder on the way out", async () => {
    const r = await asTask("/v1/things", { headers: { authorization: `Bearer ${KEY}` } });
    expect(r.status).toBe(200);
    expect(last()).toMatchObject({ path: "/v1/things", authorization: "Bearer the-real-value" });
    expect(events).toContainEqual({ type: "used", secrets: ["EXAMPLE_KEY"], host: HOST, status: 200 });
  });
  it("is put inside Basic authorization, the way git sends it", async () => {
    await asTask("/repo.git/info/refs", { headers: { authorization: `Basic ${btoa(`x-access-token:${KEY}`)}` } });
    expect(atob(last().authorization!.slice(6))).toBe("x-access-token:the-real-value");
  });
  it("is not sent when the request holds no placeholder", async () => {
    await asTask("/v1/things", { headers: { authorization: "Bearer something-else" } });
    expect(last().authorization).toBe("Bearer something-else");
  });
  it("is not followed to wherever a reply points", async () => {
    const r = await asTask("/moved", { headers: { authorization: `Bearer ${KEY}` } });
    expect(r.status).toBe(302);
  });
  it("works for a real tool told to trust this machine's authority", async () => {
    // Not a blocking call: the proxy is in this process and has to answer while curl runs.
    const r = Bun.spawn(
      ["curl", "-sS", "-m", "10", "-H", `Authorization: Bearer ${KEY}`, `https://${HOST}/from-curl`],
      {
        stdout: "pipe",
        stderr: "pipe",
        env: { PATH: process.env.PATH!, HTTPS_PROXY: `http://127.0.0.1:${proxy.port}`, ...env },
      },
    );
    expect(await new Response(r.stderr).text()).toBe("");
    expect(await new Response(r.stdout).text()).toBe('{"ok":true}');
    expect(last()).toMatchObject({ path: "/from-curl", authorization: "Bearer the-real-value" });
  });
});

describe.skipIf(none)("a secret limited to some requests", () => {
  it("rides on a request inside its limit", async () => {
    const r = await asTask("/repos/acme/app/pulls", {
      method: "POST",
      body: "{}",
      headers: { authorization: `Bearer ${PR}` },
    });
    expect(r.status).toBe(200);
    expect(last()).toMatchObject({
      method: "POST",
      path: "/repos/acme/app/pulls",
      authorization: "Bearer the-real-token",
    });
  });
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
  it("is good for one accepted request on a line that says once", async () => {
    const post = (headers: Record<string, string> = {}) =>
      asTask("/things", { method: "POST", body: "{}", headers: { authorization: `Bearer ${ONE}`, ...headers } });
    expect((await post({ "x-bad": "1" })).status).toBe(422); // the service said no: not counted
    expect((await post()).status).toBe(200);
    const before = seen.length,
      again = await post();
    expect(again.status).toBe(403);
    expect(((await again.json()) as { message: string }).message).toBe(
      "Hypha: the secret ONE is good for one POST /things from a task, and this task has made it.",
    );
    expect(seen.length).toBe(before);
    // The pull-request limit is such a line: the first test here opened one.
    expect(
      (
        await asTask("/repos/acme/app/pulls", {
          method: "POST",
          body: "{}",
          headers: { authorization: `Bearer ${PR}` },
        })
      ).status,
    ).toBe(403);
    expect((await asTask("/repos/acme/app/pulls/1", { headers: { authorization: `Bearer ${PR}` } })).status).toBe(200);
  });
});

describe.skipIf(none)("counting", () => {
  it("reports the usage already read when a model stream is cut short", async () => {
    const origin = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(
                new TextEncoder().encode('data: {"message":{"model":"model-b","usage":{"input_tokens":11}}}\n\n'),
              );
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        ),
    });
    const counted: ProxyEvent[] = [];
    const p = await start({
      allow: [],
      store,
      project: "acme/app",
      on: (e) => counted.push(e),
      forward: () => origin.url.origin,
      creds: [{ name: "EXAMPLE_KEY", host: HOST, placeholder: KEY, value: "test-key" }],
    });
    let stopped = false;
    try {
      const response = await fetch(`https://${HOST}/v1/stream`, {
        method: "POST",
        body: "{}",
        headers: { "x-api-key": KEY },
        proxy: `http://127.0.0.1:${p.port}`,
        tls: { ca: readFileSync(env.NODE_EXTRA_CA_CERTS!, "utf8") },
      } as RequestInit);
      expect(new TextDecoder().decode((await response.body!.getReader().read()).value)).toContain('"input_tokens":11');
      await p.stop();
      stopped = true;
      expect(counted).toContainEqual({
        type: "usage",
        secret: "EXAMPLE_KEY",
        host: HOST,
        model: "model-b",
        input: 11,
        cached: 0,
        written: 0,
        output: 0,
      });
    } finally {
      await origin.stop(true);
      if (!stopped) await p.stop();
    }
  });

  it("reports the tokens a model reply says it used, and passes the reply on whole", async () => {
    const r = await asTask("/v1/messages", { method: "POST", body: "{}", headers: { "x-api-key": KEY } });
    expect(await r.text()).toContain("message_delta");
    expect(await usage.promise).toEqual({
      type: "usage",
      secret: "EXAMPLE_KEY",
      host: HOST,
      model: "model-a",
      input: 3,
      cached: 0,
      written: 0,
      output: 8,
    });
  });
});

describe.skipIf(none)("this machine's authority", () => {
  const text = (cert: string, ...what: string[]) =>
    spawnSync("openssl", ["x509", "-noout", ...what, "-in", cert], { encoding: "utf8" }).stdout;
  it("keeps its key to the owner and gives tasks only the certificate", () => {
    const ca = ensure(store);
    expect(Bun.file(ca.key).size).toBeGreaterThan(0);
    expect(
      spawnSync("stat", [process.platform === "darwin" ? "-f%Lp" : "-c%a", ca.key], { encoding: "utf8" }).stdout.trim(),
    ).toBe("600");
    expect(readFileSync(env.NODE_EXTRA_CA_CERTS!, "utf8")).not.toContain("PRIVATE KEY");
    expect(readFileSync(env.SSL_CERT_FILE!, "utf8")).toContain(readFileSync(ca.cert, "utf8").trim());
  });
  it("makes a host's certificate again when it is running out", () => {
    const first = leaf(store, "renew.example.test").cert,
      c = join(store, "leaf", "renew.example.test.pem");
    expect(leaf(store, "renew.example.test").cert).toBe(first); // kept while it is good
    // The same certificate, signed again to last three days: less than the week at which it is renewed.
    const ca = ensure(store);
    const r = spawnSync(
      "openssl",
      [
        "x509",
        "-req",
        "-in",
        join(store, "leaf", "renew.example.test.csr"),
        "-CA",
        ca.cert,
        "-CAkey",
        ca.key,
        "-CAcreateserial",
        "-days",
        "3",
        "-out",
        c,
      ],
      { encoding: "utf8" },
    );
    expect(r.status).toBe(0);
    const short = readFileSync(c, "utf8");
    const again = leaf(store, "renew.example.test").cert;
    expect(again).not.toBe(short);
    expect(text(c, "-ext", "subjectAltName")).toContain("renew.example.test");
  });
  it("makes a host's certificate again when it was signed by another authority", () => {
    const other = join(mkdtempSync(join(tmpdir(), "hypha-other-")), "secrets");
    const theirs = leaf(other, "moved.example.test");
    leaf(store, "moved.example.test");
    writeFileSync(join(store, "leaf", "moved.example.test.pem"), theirs.cert);
    expect(leaf(store, "moved.example.test").cert).not.toBe(theirs.cert);
  });
});
