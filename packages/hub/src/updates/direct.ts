import { compatible, download, newer, type Release } from "../../../../deploy/hub/release";

type Destination = { account: string; name: string; token: string };
type Binding = {
  name: string;
  type: string;
  text?: string;
  namespace_id?: string;
  class_name?: string;
  json?: unknown;
};
type Deployment = { id: string; versions: { version_id: string; percentage: number }[] };
type Version = { id: string; resources: { bindings: Binding[] } };

export function destination(env: Env): Destination | null {
  const { HYPHA_ACCOUNT_ID: account, HYPHA_WORKER_NAME: name, UPDATE_TOKEN: token } = env;
  if (
    !account ||
    !/^[a-f0-9]{32}$/.test(account) ||
    !name ||
    !/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(name) ||
    !token?.trim()
  )
    return null;
  return { account, name, token };
}

function requireState(value: unknown): asserts value {
  if (!value) throw new Error("Cannot confirm the hub deployment.");
}

function variable(rows: Binding[], name: string) {
  return rows.find((b) => b.name === name && b.type === "plain_text")?.text;
}

// Compare binding identities, never secret contents. Only the two deployment stamps may change.
function unchanged(rows: Binding[]) {
  return JSON.stringify(
    rows
      .filter((b) => b.name !== "HYPHA_RELEASE" && b.name !== "HYPHA_BUILD")
      .map((b) => [b.name, b.type, b.text, b.json, b.namespace_id, b.class_name])
      .sort(),
  );
}

// Upload an inactive version first. Neither traffic nor schedules change until we recheck the live deployment.
// Only the Workers API gets the account token. The release download is a separate, unauthenticated request.
export async function deployDirect(
  target: Destination,
  from: string,
  release: Release,
  attempt: string,
  active: () => boolean,
  get = fetch,
) {
  const { account, name, token } = target;
  const root = "https://api.cloudflare.com/client/v4/accounts/" + account + "/workers/scripts/" + name;
  async function api<T>(path: string, body?: FormData | string, retries = 0): Promise<T> {
    const headers = new Headers({ authorization: "Bearer " + token });
    if (typeof body === "string") headers.set("content-type", "application/json");
    const r = await get(root + path, {
      ...(body ? { method: "POST", body } : {}),
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(30000),
    });
    // Newly uploaded versions can take a moment to become readable. Never replay a write.
    if (r.status === 404 && !body && retries > 0 && active()) {
      await r.body?.cancel();
      await new Promise((resolve) => setTimeout(resolve, 1000));
      return api<T>(path, undefined, retries - 1);
    }
    requireState(r.ok);
    const data = await r.json<{ success: boolean; result: T }>();
    requireState(data.success && data.result);
    return data.result;
  }
  async function current() {
    const { deployments } = await api<{ deployments: Deployment[] }>("/deployments");
    const d = deployments[0],
      v = d?.versions[0];
    requireState(d?.id && d.versions.length === 1 && v?.percentage === 100 && v.version_id);
    return { id: d.id, version: v.version_id };
  }
  async function bindings(id: string, retries = 0) {
    requireState(/^[a-f0-9-]{36}$/i.test(id));
    const version = await api<Version>("/versions/" + id, undefined, retries);
    requireState(version.id === id);
    return version.resources.bindings;
  }
  async function latest(id: string) {
    const { items } = await api<{ items: { id: string }[] }>("/versions");
    requireState(items[0]?.id === id);
  }

  requireState(active() && compatible(release) && newer(release.release, from) && release.rollbackFrom.includes(from));
  const before = await current();
  const rows = await bindings(before.version);
  const kv = rows.find((b) => b.name === "OAUTH_KV" && b.type === "kv_namespace")?.namespace_id;
  requireState(
    kv &&
      variable(rows, "HYPHA_RELEASE") === from &&
      variable(rows, "HYPHA_ACCOUNT_ID") === account &&
      variable(rows, "HYPHA_WORKER_NAME") === name &&
      (variable(rows, "AUTO_UPDATE") ?? "on") === "on" &&
      rows.some((b) => b.name === "UPDATE_TOKEN" && b.type === "secret_text"),
  );
  const objects = ["Hub", "Links"].map((class_name) => {
    const name = class_name.toUpperCase();
    requireState(
      rows.some(
        (b) =>
          b.name === name && b.type === "durable_object_namespace" && b.class_name === class_name && b.namespace_id,
      ),
    );
    return { type: "durable_object_namespace", name, class_name };
  });
  const bytes = await download(release, get);
  const form = new FormData();
  form.set(
    "metadata",
    JSON.stringify({
      main_module: "index.js",
      compatibility_date: release.compatibility_date,
      compatibility_flags: release.compatibility_flags,
      keep_bindings: ["plain_text", "json", "secret_text", "secret_key"],
      bindings: [
        ...objects,
        { type: "kv_namespace", name: "OAUTH_KV", namespace_id: kv },
        { type: "plain_text", name: "HYPHA_RELEASE", text: release.release },
        { type: "plain_text", name: "HYPHA_BUILD", text: attempt },
      ],
    }),
  );
  form.set("index.js", new File([bytes], "index.js", { type: "application/javascript+module" }));
  // Inheritance uses the latest upload, which may differ from the serving Worker after a rollback.
  await latest(before.version);
  requireState(active() && (await current()).id === before.id && active());
  const uploaded = await api<{ id: string }>("/versions?bindings_inherit=strict", form);
  requireState(uploaded.id && uploaded.id !== before.version);
  const staged = await bindings(uploaded.id, 2);
  requireState(
    unchanged(rows) === unchanged(staged) &&
      variable(staged, "HYPHA_RELEASE") === release.release &&
      variable(staged, "HYPHA_BUILD") === attempt,
  );
  await latest(uploaded.id);
  requireState((await current()).id === before.id && active());
  await api(
    "/deployments",
    JSON.stringify({
      strategy: "percentage",
      versions: [{ version_id: uploaded.id, percentage: 100 }],
      annotations: { "workers/message": "Hypha hub " + release.release },
      code_update_strategy: { mode: "immediate" },
    }),
  );
}
