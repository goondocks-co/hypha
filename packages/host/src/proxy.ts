// What a sandboxed task's network goes through. One per task, in the host's process, outside the sandbox.
//
//  1. Egress: an HTTP CONNECT proxy that lets the task reach only the listed hosts.
//  2. Secrets: the task holds a placeholder, never the value. For a host that has a secret, the proxy ends the
//     task's TLS itself (with a certificate from this machine's own authority), puts the value where the
//     placeholder stands in the request's headers, and forwards over real TLS. A secret limited to some
//     requests is refused on any other. Every other host is passed through untouched and unread.
//  3. Counting: a model reply that rode on a secret is read, as it passes, for the token counts it reports.
import { createServer, request as httpRequest } from "node:http";
import { connect, type Socket } from "node:net";
import { leaf } from "./authority";
import { meter, type Count } from "./meter";
import { permitting, type Cred } from "./secrets";

export type ProxyEvent =
  | { type: "allowed" | "denied"; host: string; port: number }
  | { type: "used"; secrets: string[]; host: string; status: number }
  | { type: "refused"; secret: string; host: string; method: string; path: string }
  | ({ type: "usage"; secret: string; host: string } & Count)
  | { type: "error"; host: string; text: string };

export interface Options {
  /** Hosts the task may reach: `example.com`, `*.example.com` for every host under a name, `host:port` for a port other than 443 (`host:80` for plain http). */
  allow: string[];
  /** The part of the normal allow list still needed while the task's lease is unconfirmed. */
  lease?: { allow: string[]; confirmed: () => boolean };
  creds: Cred[];
  /** Where the authority and the certificates it has issued are kept. Needed only when there are creds. */
  store: string;
  /** The task's project, for limits that name `{project}`. */
  project: string;
  on?: (e: ProxyEvent) => void;
  /** For tests: where a host with a secret really is. */
  forward?: (host: string) => string;
}

export interface Proxy {
  /** The port on 127.0.0.1 the task is given as its proxy. */
  port: number;
  restrict(): void;
  stop(): Promise<void>;
}

/** Headers that belong to one connection, and one the proxy drops so replies arrive in a form it can read. */
const NOT_FORWARDED = new Set([
  "host",
  "content-length",
  "connection",
  "proxy-connection",
  "keep-alive",
  "transfer-encoding",
  "upgrade",
  "accept-encoding",
]);
const NOT_LISTED = "this host is not on the list of places a task may reach";
const LEASE_UNCONFIRMED = "the hub cannot be reached and the task may not write outside this machine until it can";

const rulesFor = (hosts: string[]) =>
  hosts.map((a) => {
    const [host = "", port = "443"] = a.toLowerCase().split(":");
    return { host, port: Number(port) };
  });
const permits = (rules: ReturnType<typeof rulesFor>, host: string, port: number) =>
  rules.some(
    (r) => r.port === port && (r.host === host || (r.host.startsWith("*.") && host.endsWith(r.host.slice(1)))),
  );

export async function start(o: Options): Promise<Proxy> {
  const on = o.on ?? (() => {});
  const upstream = new AbortController(),
    counting = new Set<Promise<void>>();
  const rules = rulesFor(o.allow),
    leaseRules = rulesFor(o.lease?.allow ?? []);
  const needsLease = (host: string, port: number) => !!o.lease && !permits(leaseRules, host, port);
  const leaseDenial = (host: string, port: number) =>
    needsLease(host, port) && !o.lease!.confirmed() ? LEASE_UNCONFIRMED : undefined;
  const byHost = new Map<string, Cred[]>();
  for (const c of o.creds) byHost.set(c.host, [...(byHost.get(c.host) ?? []), c]);
  // A host that has a secret is reachable for that reason alone.
  for (const host of byHost.keys()) rules.push({ host, port: 443 });
  const denial = (host: string, port: number) =>
    leaseDenial(host, port) ?? (permits(rules, host, port) ? undefined : NOT_LISTED);

  // Lines good for one request only, once the service has accepted one: "<secret> <line>".
  const spent = new Set<string>();

  // One small TLS server per host that has a secret; a CONNECT to that host is handed to it.
  const inner = new Map<string, ReturnType<typeof Bun.serve>>();
  for (const [host, creds] of byHost) {
    const put = (v: string) => creds.reduce((s, c) => s.split(c.placeholder).join(c.value), v);
    const base = o.forward?.(host) ?? `https://${host}`;
    inner.set(
      host,
      Bun.serve({
        port: 0,
        hostname: "127.0.0.1",
        tls: leaf(o.store, host),
        idleTimeout: 0, // a model may think for longer than any idle limit
        async fetch(req) {
          if (leaseDenial(host, 443))
            return new Response(null, { status: 403, headers: { "x-hypha": LEASE_UNCONFIRMED } });
          const u = new URL(req.url),
            headers = new Headers(),
            used = new Set<Cred>();
          for (const [k, v] of req.headers) {
            if (NOT_FORWARDED.has(k)) continue;
            let out = v;
            // git and others send "Basic base64(user:token)": the placeholder is inside the encoding.
            const basic = v.match(/^Basic\s+(\S+)$/i);
            let plain = "";
            if (basic) {
              try {
                plain = atob(basic[1]!);
              } catch {}
            }
            for (const c of creds) if (v.includes(c.placeholder) || plain.includes(c.placeholder)) used.add(c);
            if (plain && [...used].some((c) => plain.includes(c.placeholder))) out = `Basic ${btoa(put(plain))}`;
            else out = put(v);
            headers.set(k, out);
          }
          const lines = [...used]
            .filter((c) => c.only)
            .map((c) => ({ c, line: permitting(c.only!, o.project, req.method, u.pathname) }));
          const shut = lines.find((x) => !x.line)?.c;
          if (shut) {
            on({ type: "refused", secret: shut.name, host, method: req.method, path: u.pathname });
            return Response.json(
              {
                message: `Hypha: the secret ${shut.name} may not be used for ${req.method} ${u.pathname} from a task.`,
              },
              { status: 403 },
            );
          }
          const once = lines.filter((x) => x.line!.endsWith(" once")).map((x) => `${x.c.name} ${x.line}`),
            again = lines.find((x) => spent.has(`${x.c.name} ${x.line}`))?.c;
          if (again) {
            on({ type: "refused", secret: again.name, host, method: req.method, path: u.pathname });
            return Response.json(
              {
                message: `Hypha: the secret ${again.name} is good for one ${req.method} ${u.pathname} from a task, and this task has made it.`,
              },
              { status: 403 },
            );
          }
          // Held from now, so a second request sent alongside is refused; given back if the service says no.
          for (const k of once) spent.add(k);
          let accepted = false;
          try {
            const body = req.method === "GET" || req.method === "HEAD" ? null : await req.arrayBuffer();
            if (leaseDenial(host, 443))
              return new Response(null, { status: 403, headers: { "x-hypha": LEASE_UNCONFIRMED } });
            // Not followed: a redirect would carry the secret to wherever the reply pointed.
            const r = await fetch(`${base}${u.pathname}${u.search}`, {
              method: req.method,
              headers,
              body,
              redirect: "manual",
              signal: upstream.signal,
            });
            accepted = r.ok;
            const h = new Headers(r.headers);
            for (const k of ["content-encoding", "content-length", "transfer-encoding"]) h.delete(k);
            const names = [...used].map((c) => c.name);
            on({ type: "used", secrets: names, host, status: r.status });
            const type = r.headers.get("content-type") ?? "";
            if (names.length && r.ok && r.body && req.method === "POST" && /event-stream|json/.test(type)) {
              const [a, b] = r.body.tee();
              const counted = meter(b, type.includes("event-stream"))
                .then((count) => {
                  if (count) on({ type: "usage", secret: names[0]!, host, ...count });
                })
                .catch((e) => on({ type: "error", host, text: `could not keep usage: ${String(e)}` }))
                .finally(() => {
                  counting.delete(counted);
                });
              counting.add(counted);
              return new Response(a, { status: r.status, headers: h });
            }
            return new Response(r.body, { status: r.status, headers: h });
          } catch (e) {
            on({ type: "error", host, text: String(e) });
            return new Response("Hypha: the host's proxy could not reach this service.", { status: 502 });
          } finally {
            if (!accepted) for (const k of once) spent.delete(k);
          }
        },
      }),
    );
  }

  const open = new Map<() => void, boolean>();
  // Plain http is carried only to a host and port that are listed as such, and never with a secret.
  const server = createServer((req, res) => {
    let u: URL | undefined;
    try {
      u = new URL(req.url ?? "");
    } catch {}
    if (!u || u.protocol !== "http:") {
      res.writeHead(405).end("Hypha: this is a proxy. Ask it for a place, not a page.");
      return;
    }
    const host = u.hostname.toLowerCase(),
      port = Number(u.port || 80);
    const denied = denial(host, port);
    if (denied) {
      on({ type: "denied", host, port });
      res.writeHead(403, { "x-hypha": denied }).end();
      return;
    }
    on({ type: "allowed", host, port });
    const headers: typeof req.headers = { ...req.headers, host: u.host };
    for (const k of ["proxy-connection", "proxy-authorization"] as const) delete headers[k];
    const up = httpRequest({ host, port, method: req.method, path: u.pathname + u.search, headers }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers);
      r.pipe(res);
    });
    up.on("error", (e) => {
      on({ type: "error", host, text: String(e) });
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    const close = () => {
      up.destroy();
      res.destroy();
    };
    const restricted = needsLease(host, port);
    open.set(close, restricted);
    res.once("close", () => open.delete(close));
    if (restricted)
      req.on("data", () => {
        if (leaseDenial(host, port)) close();
      });
    req.pipe(up);
  });
  server.on("connect", (req, sock: Socket) => {
    const m = String(req.url)
      .toLowerCase()
      .match(/^([a-z0-9.-]+):(\d{1,5})$/);
    const host = m?.[1] ?? "",
      port = Number(m?.[2] ?? 0);
    const denied = m ? denial(host, port) : NOT_LISTED;
    if (denied) {
      on({ type: "denied", host: host || String(req.url).slice(0, 200), port });
      sock.end(`HTTP/1.1 403 Forbidden\r\nX-Hypha: ${denied}\r\n\r\n`);
      return;
    }
    const mine = port === 443 ? inner.get(host) : undefined;
    const up = connect(mine ? mine.port! : port, mine ? "127.0.0.1" : host, () => {
      if (leaseDenial(host, port)) {
        close();
        return;
      }
      sock.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (restricted) {
        // Test the deadline on resumed traffic too, in case a timer hasn't run since the machine woke.
        const check = () => {
          if (leaseDenial(host, port)) close();
        };
        sock.on("data", check);
        up.on("data", check);
      }
      up.pipe(sock);
      sock.pipe(up);
    });
    const close = () => {
      sock.destroy();
      up.destroy();
    };
    const restricted = needsLease(host, port);
    open.set(close, restricted);
    let sockets = 2;
    for (const s of [sock, up])
      s.once("close", () => {
        if (--sockets === 0) open.delete(close);
      });
    up.on("error", () => sock.destroy());
    sock.on("error", () => up.destroy());
    on({ type: "allowed", host, port });
  });
  await new Promise<void>((done, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", done);
  });
  const at = server.address();
  if (!at || typeof at === "string") throw new Error("the proxy could not listen");

  return {
    port: at.port,
    restrict() {
      for (const [close, restricted] of open) if (restricted) close();
    },
    async stop() {
      upstream.abort();
      for (const close of open.keys()) close();
      await Promise.all([...inner.values()].map((s) => s.stop(true)));
      await Promise.all(counting);
      await new Promise<void>((done) => server.close(() => done()));
    },
  };
}
