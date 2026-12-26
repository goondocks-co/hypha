// What people attach to a channel and offer in it, and the pools they run: who may change what.
import { expect, it } from "vitest";
import * as channels from "../src/channels";
import * as pools from "../src/pools";
import { PROJECT, world } from "./sharing";

it("takes the project of a channel for work opened there, unless there are several and the work names none", () =>
  world(async ({ cmd, host, say }) => {
    host("U1", "host-a", { projects: [PROJECT, "acme/site"] });
    cmd("U1", "C1", `project add ${PROJECT}`);
    expect((await say("U1", "C1", "fix the build")).project).toBe(PROJECT);
    expect((await say("U1", "C2", "fix the build")).project).toBeNull();
    cmd("U1", "C1", "project add acme/site");
    expect((await say("U1", "C1", "fix the build")).project).toBeNull();
    expect((await say("U1", "C1", "fix the build in acme/site.")).project).toBe("acme/site");
    cmd("U1", "C1", "project remove acme/site");
    expect((await say("U1", "C1", "fix the build")).project).toBe(PROJECT);
  }));

it("lets only its owner offer a host or withdraw it, and only in the channel where they say so", () =>
  world(async ({ c, cmd, host }) => {
    host("U1", "host-a");
    host("UP", "pool-1", { pool: true });
    expect(cmd("U2", "C1", "offer host-a")).toContain("Only they can offer it");
    cmd("U1", "D1", "offer host-a");
    expect(channels.offered(c, "C1")).toEqual([]);
    cmd("U1", "C1", "offer host-a guests");
    cmd("U2", "C1", "withdraw host-a");
    expect(channels.offered(c, "C1")).toEqual([{ host: "host-a", guests: true, outside: false }]);
    expect(channels.offered(c, "C2")).toEqual([]);
    cmd("U1", "C1", "withdraw host-a");
    expect(channels.offered(c, "C1")).toEqual([]);
    // A pool's host is reached through the pool alone.
    cmd("UP", "C1", "pool create team");
    cmd("UP", "C1", "pool team host add pool-1");
    cmd("UP", "C1", "offer pool-1");
    expect(channels.offered(c, "C1")).toEqual([]);
  }));

it("lets only the people who run a pool change it, its list and the prices it is counted by", () =>
  world(async ({ c, cmd }) => {
    cmd("UP", "C1", "pool create team");
    cmd("UP", "C1", "price model-x 4 0.4 20");
    for (const change of ["budget 50", "share 5", "member add <@U2>", "admin add <@U2>", "host add pool-1"])
      expect(cmd("U2", "C1", `pool team ${change}`)).toContain("Only the people who run");
    cmd("U2", "C1", "pool attach team");
    cmd("U2", "C1", "price model-x 0 0 0");
    expect(cmd("U2", "C1", "price")).toContain("$4 in");
    expect([pools.attached(c, "C1"), pools.onList(c, "team", "U2")]).toEqual([[], false]);

    cmd("UP", "C1", "pool team member add <@U2>");
    cmd("UP", "C1", "pool attach team");
    expect([pools.attached(c, "C1"), pools.attached(c, "C2")]).toEqual([["team"], []]);
    expect([pools.onList(c, "team", "U2"), pools.runs(c, "team", "U2")]).toEqual([true, false]);
    // There is always someone to run it; once another does, the first can be taken off and changes nothing more.
    cmd("UP", "C1", "pool team admin remove <@UP>");
    expect(pools.runs(c, "team", "UP")).toBe(true);
    cmd("UP", "C1", "pool team admin add <@U3>");
    cmd("U3", "C1", "pool team admin remove <@UP>");
    expect(cmd("UP", "C1", "pool team budget 1")).toContain("Only the people who run");
    expect(cmd("U3", "C1", "pool team budget 20")).toContain("of $20.00 used");
  }));

it("takes into a pool only a host set up for one, from the person who set it up", () =>
  world(async ({ c, cmd, host }) => {
    host("UP", "pool-1", { pool: true });
    host("UP", "own-p");
    host("U1", "host-a", { pool: true });
    cmd("UP", "C1", "pool create team");
    for (const name of ["host-a", "own-p"]) {
      cmd("UP", "C1", `pool team host add ${name}`);
      expect(pools.of(c, name)).toBeUndefined();
    }
    cmd("UP", "C1", "pool team host add pool-1");
    expect(pools.of(c, "pool-1")).toBe("team");
  }));
