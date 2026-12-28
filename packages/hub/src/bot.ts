import { DurableObject } from "cloudflare:workers";

// The place of Hypha's own agent, empty in this release. The class is here before the agent is, so that a hub can go back
// to this release from the one that brings it: Cloudflare refuses a version without a class the hub already has.
export class Bot extends DurableObject<Env> {}
