import pin from "../../../../deploy/hub/public-key.json";
import { discover } from "../../../../deploy/hub/release";
import { operators } from "../people";
import { RELEASE } from "../release";
import { destination, deployDirect } from "./direct";
import { approved, check, type Journal, type Store } from "./manager";

function validOrigin(origin?: string) {
  return !!origin && URL.canParse(origin) && origin.startsWith("https://") && new URL(origin).origin === origin;
}
const hookPattern = /^https:\/\/api\.cloudflare\.com\/client\/v4\/workers\/builds\/deploy_hooks\/[a-zA-Z0-9_-]+$/;

export function installation(env: Env) {
  const direct = !!destination(env);
  const legacy =
    !env.HYPHA_ACCOUNT_ID &&
    !env.HYPHA_WORKER_NAME &&
    !env.UPDATE_TOKEN &&
    validOrigin(env.HYPHA_ORIGIN) &&
    hookPattern.test(env.DEPLOY_HOOK ?? "");
  return {
    direct,
    release: RELEASE,
    build: env.HYPHA_BUILD,
    automatic: (direct || legacy) && (env.AUTO_UPDATE ?? "on") === "on",
  };
}

export async function trigger(hook: string) {
  if (!hookPattern.test(hook)) throw new Error("Expected a Cloudflare Workers Deploy Hook.");
  const r = await fetch(hook, { method: "POST", redirect: "manual", signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error("Build refused.");
  const data = await r.json<{ success: boolean; result?: { build_uuid?: string; already_exists?: boolean } }>();
  const id = data.result?.build_uuid;
  if (!data.success || data.result?.already_exists || typeof id !== "string" || !/^[\da-f-]{36}$/i.test(id))
    throw new Error("No new build.");
  return id;
}

async function notify(env: Env, text: string) {
  if (!env.SLACK_BOT_TOKEN || !env.OPERATORS) return false;
  const post = async (method: string, body: object) => {
    const r = await fetch((env.SLACK_API || "https://slack.com/api") + "/" + method, {
      method: "POST",
      redirect: "manual",
      headers: { authorization: "Bearer " + env.SLACK_BOT_TOKEN, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) return null;
    const data = await r.json<{ ok: boolean; team_id?: string }>();
    return data.ok ? data : null;
  };
  try {
    const team = (await post("auth.test", {}))?.team_id;
    if (!team) return false;
    const recipients = new Set(operators(env.OPERATORS, team));
    for (const channel of recipients) if (!(await post("chat.postMessage", { channel, text }))) return false;
    return recipients.size > 0;
  } catch {
    return false;
  }
}

export function updater(env: Env, storage: DurableObjectStorage) {
  const live = installation(env);
  const target = destination(env);
  const store: Store = {
    read: () => storage.kv.get<Journal>("updates") ?? {},
    save: (j) => storage.kv.put("updates", j),
    wake: (at) => storage.setAlarm(at),
  };
  return {
    inspect(build: string) {
      const j = store.read();
      return build
        ? approved(j, live, build, Date.now())
        : { release: RELEASE, message: j.message ?? "No release check yet." };
    },
    check(daily: boolean) {
      return check(
        store,
        live,
        {
          now: Date.now,
          discover: () => discover(pin),
          trigger: () => trigger(env.DEPLOY_HOOK ?? ""),
          ...(target && {
            deploy: (release, id, active, progress, prior) =>
              deployDirect(target, live.release, release, id, active, fetch, progress, prior),
          }),
          healthy: async () => {
            try {
              return (
                env.HYPHA_RELEASE === RELEASE && (await env.HUB.getByName("update-check").checkRelease()) === RELEASE
              );
            } catch {
              return false;
            }
          },
          notify: (message) => notify(env, message),
        },
        daily,
      );
    },
  };
}
