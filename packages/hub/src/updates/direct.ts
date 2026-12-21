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

export type Step =
  | "preflight"
  | "read deployment"
  | "read bindings"
  | "download"
  | "check latest version"
  | "recheck deployment"
  | "upload"
  | "read upload"
  | "check bindings"
  | "check latest upload"
  | "check deployment"
  | "switch"
  | "health";

type Upload = { serving: string; build: string; release: string; id?: string };
// Keep the last confirmed upload until we know whether its replacement was created.
export type Uploads = { confirmed?: Upload; pending?: Upload };
export type Checkpoint = (step: Step, upload?: Upload) => void;

export class DeploymentError extends Error {
  constructor(readonly code: number | "mismatch" | "expired" | "refused") {
    super("Cannot confirm the hub deployment.");
  }
}

function requireState(value: unknown): asserts value {
  if (!value) throw new DeploymentError("mismatch");
}

function variable(rows: Binding[], name: string) {
  return rows.find((b) => b.name === name && b.type === "plain_text")?.text;
}

// JSON object order has no meaning, but array order and nested null values matter.
function canonical(_key: string, value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

// Compare binding identities, never secret contents. Only the two deployment stamps may change.
function unchanged(rows: Binding[]) {
  return JSON.stringify(
    rows
      .filter((b) => b.name !== "HYPHA_RELEASE" && b.name !== "HYPHA_BUILD")
      .map((b) => [b.name, b.type, b.text, b.json, b.namespace_id, b.class_name])
      .map((row) => JSON.stringify(row, canonical))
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
  progress: Checkpoint = () => {},
  prior: Uploads = {},
) {
  const { account, name, token } = target;
  const root = "https://api.cloudflare.com/client/v4/accounts/" + account + "/workers/scripts/" + name;
  function begin(step: Step, upload?: Upload) {
    // Record the boundary before I/O can interrupt this invocation.
    // Do not mark a write as requested if its deadline has already passed.
    const write = step === "switch" || step === "upload";
    if (write) requireActive();
    progress(step, upload);
    if (!write) requireActive();
  }
  function requireActive() {
    if (!active()) throw new DeploymentError("expired");
  }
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
      requireActive();
      return api<T>(path, undefined, retries - 1);
    }
    if (!r.ok) throw new DeploymentError(r.status);
    const data = await r.json<{ success: boolean; result: T }>();
    if (data.success === false) throw new DeploymentError("refused");
    requireState(data.success === true && data.result);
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
  async function newest() {
    const { items } = await api<{ items: { id: string }[] }>("/versions");
    const id = items[0]?.id;
    requireState(id);
    return id;
  }
  async function latest(id: string, previous?: string, retries = 2): Promise<void> {
    const head = await newest();
    // Only the known predecessor can be a lagging list. Another upload is a conflict.
    if (previous && head === previous && retries > 0) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      requireActive();
      return latest(id, previous, retries - 1);
    }
    requireState(head === id);
  }

  begin("preflight");
  requireState(compatible(release) && newer(release.release, from) && release.rollbackFrom.includes(from));
  begin("read deployment");
  const before = await current();
  async function recheck() {
    const now = await current();
    requireState(now.id === before.id && now.version === before.version);
  }
  begin("read bindings");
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
  begin("download");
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
  begin("check latest version");
  const source = await newest();
  if (source !== before.version) {
    // A lost upload response leaves only the private build stamp to identify the new version.
    const receipt = prior.confirmed?.id === source ? prior.confirmed : prior.pending;
    requireState(receipt && receipt.serving === before.version && (!receipt.id || receipt.id === source));
    const leftover = await bindings(source);
    requireState(
      variable(leftover, "HYPHA_BUILD") === receipt.build &&
        variable(leftover, "HYPHA_RELEASE") === receipt.release &&
        unchanged(leftover) === unchanged(rows),
    );
    if (!receipt.id) progress("check latest version", { ...receipt, id: source });
    await latest(source);
  }
  begin("recheck deployment");
  await recheck();
  const receipt = { serving: before.version, build: attempt, release: release.release };
  begin("upload", receipt);
  const uploaded = await api<{ id: string }>("/versions?bindings_inherit=strict", form);
  requireState(uploaded.id && uploaded.id !== before.version);
  begin("read upload", { ...receipt, id: uploaded.id });
  const staged = await bindings(uploaded.id, 2);
  begin("check bindings");
  requireState(
    unchanged(rows) === unchanged(staged) &&
      variable(staged, "HYPHA_RELEASE") === release.release &&
      variable(staged, "HYPHA_BUILD") === attempt,
  );
  begin("check latest upload");
  await latest(uploaded.id, source);
  begin("check deployment");
  await recheck();
  begin("switch");
  await api(
    "/deployments",
    JSON.stringify({
      strategy: "percentage",
      versions: [{ version_id: uploaded.id, percentage: 100 }],
      annotations: { "workers/message": "Hypha hub " + release.release },
      code_update_strategy: { mode: "immediate" },
    }),
  );
  progress("health");
}
