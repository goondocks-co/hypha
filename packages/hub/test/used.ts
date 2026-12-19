// A Hub writes nothing until Slack has spoken for its workspace (hub.ts): an object opened by a name nobody
// has vouched for has no tables. The tests that reach into an object's tables stand for workspaces where
// Hypha is in use, so they start from one that has been set up, as Slack's first word sets a real one up.
import { runInDurableObject } from "cloudflare:test";
import type { Hub } from "../src/hub";

export async function used(hub: DurableObjectStub<Hub>): Promise<DurableObjectStub<Hub>> {
  await runInDurableObject(hub, (obj) => (Reflect.get(obj, "begin") as () => Promise<void>).call(obj));
  return hub;
}
