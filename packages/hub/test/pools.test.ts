// Pools as the people who run them see them: what they are made of, and who may change what.
import { describe, expect, it } from "vitest";
import { sawPerson } from "../src/people";
import * as pools from "../src/pools";
import { world } from "./sharing";

describe("a pool", () => {
  it("is made by anyone, who then runs it, and is changed only by the people who run it", () =>
    world(async ({ c, cmd }) => {
      expect(cmd("U1", "C1", "pool list")).toContain("There are no pools yet");
      expect(cmd("U1", "C1", "pool create Bad_Name")).toContain("A pool's name is");
      expect(cmd("U1", "C1", "pool create list")).toBe("`list` cannot be a pool's name.");
      expect(cmd("UP", "C1", "pool create team")).toContain(
        "Made pool `team`. You run it.\n*Pool `team`*\nRun by: <@UP>\nMay use it: the people who run it and nobody else",
      );
      expect(cmd("U1", "C1", "pool create team")).toBe("There is already a pool named `team`.");
      expect(cmd("U1", "C1", "pool list")).toBe("Pools: `team`");
      expect(cmd("U1", "C1", "pool nothing")).toContain("There is no pool named `nothing`.");

      // Anyone may look. Only the people who run it change it, attach it or take it away.
      expect(cmd("U2", "C1", "pool team")).toContain(
        "Budget, 30 days: none set, $0.00 used\nEach person's share: no limit",
      );
      for (const change of ["budget 50", "share 5", "member add <@U2>", "admin add <@U2>", "host add pool-1"])
        expect(cmd("U2", "C1", `pool team ${change}`)).toBe("Only the people who run `team` can change it.");
      for (const op of ["attach", "detach"])
        expect(cmd("U2", "C1", `pool ${op} team`)).toBe(
          "Only the people who run `team` can attach it to a channel or take it away.",
        );
      expect(cmd("UP", "D1", "pool attach team")).toBe("Type this in the channel the pool is for.");

      expect(cmd("UP", "C1", "pool team budget $50")).toContain("Budget, 30 days: $0.00 of $50.00 used");
      expect(cmd("UP", "C1", "pool team share 5.50")).toContain("Each person's share: $5.50");
      expect(cmd("UP", "C1", "pool team budget none")).toContain("Budget, 30 days: none set");
      expect(cmd("UP", "C1", "pool team budget lots")).toContain("`/hypha pool create <name>`"); // not understood: the help
      expect(cmd("UP", "C1", "pool attach team")).toContain(
        "Pool `team` is attached here. People on its list who open work in this channel can use it",
      );
      expect(cmd("UP", "C2", "pool attach team")).toContain("is attached here");
      expect(cmd("UP", "C1", "pool team")).toContain("Attached to: <#C1>, <#C2>");
      expect([pools.attached(c, "C1"), pools.attached(c, "C3")]).toEqual([["team"], []]);
      expect(cmd("UP", "C2", "pool detach team")).toBe("Pool `team` is no longer attached here.");
      expect(pools.isAttached(c, "C2", "team")).toBe(false);
    }));

  it("takes a host only from the person who set it up, who must run the pool, and only one set up as a pool's", () =>
    world(async ({ c, cmd, host }) => {
      host("UP", "pool-1", { pool: true });
      host("UP", "own-p");
      host("U1", "host-a", { pool: true });
      cmd("UP", "C1", "pool create team");
      cmd("U1", "C1", "pool create lab");
      expect(cmd("UP", "C1", "pool team host add nothing-here")).toBe("There is no host named `nothing-here`.");
      expect(cmd("UP", "C1", "pool team host add host-a")).toBe(
        "`host-a` was set up by <@U1>. Only they can put it in a pool, and they must run the pool too.",
      );
      expect(cmd("UP", "C1", "pool team host add own-p")).toContain(
        "`own-p` is set up as yours: it runs on your own sign-ins and keys.",
      );
      expect(pools.of(c, "own-p")).toBeUndefined();
      expect(cmd("UP", "C1", "pool team host add pool-1")).toContain("Hosts: `pool-1`");
      expect(pools.of(c, "pool-1")).toBe("team");
      // A host is in one pool.
      cmd("U1", "C1", "pool lab admin add <@UP>");
      expect(cmd("UP", "C1", "pool lab host add pool-1")).toBe(
        "`pool-1` is already in pool `team`. A host is in one pool.",
      );
      expect(cmd("UP", "C1", "pool team host remove pool-1")).toContain("Hosts: none");
      expect(cmd("UP", "C1", "pool lab host add pool-1")).toContain("Hosts: `pool-1`");
    }));

  it("keeps its own list of who may use it, and always someone to run it", () =>
    world(async ({ c, cmd }) => {
      cmd("UP", "C1", "pool create team");
      sawPerson(c, "U2", "Ann Example");
      expect(cmd("UP", "C1", "pool team member add @nobody-known")).toContain("I do not know who `@nobody-known` is.");
      expect(cmd("UP", "C1", "pool team member add <@U2|ann>")).toContain("May use it: the people who run it, <@U2>");
      expect(cmd("UP", "C1", "pool team member add U3")).toContain("<@U2>, <@U3>");
      cmd("UP", "C1", "pool team member remove @Ann Example"); // by the name Hypha knows
      expect([
        pools.onList(c, "team", "UP"),
        pools.onList(c, "team", "U2"),
        pools.onList(c, "team", "U3"),
        pools.onList(c, "team", "U9"),
      ]).toEqual([true, false, true, false]);

      // A second person to run it: they can change it, and they are on its list.
      expect(cmd("UP", "C1", "pool team admin remove <@UP>")).toBe(
        "`team` needs someone to run it. Add another person first.",
      );
      expect(cmd("UP", "C1", "pool team admin add <@U3>")).toContain("Run by: <@U3>, <@UP>");
      expect(cmd("U3", "C1", "pool team budget 20")).toContain("of $20.00 used");
      expect(cmd("UP", "C1", "pool team member remove <@U3>")).toBe(
        "<@U3> runs `team`. `/hypha pool team admin remove <@U3>` takes them off.",
      );
      expect(cmd("U3", "C1", "pool team admin remove <@UP>")).toContain("Run by: <@U3>\n");
      expect([pools.runs(c, "team", "UP"), pools.onList(c, "team", "UP")]).toEqual([false, false]); // off the list altogether
      expect(cmd("UP", "C1", "pool team budget 1")).toBe("Only the people who run `team` can change it.");
      expect(cmd("U3", "C1", "pool team admin remove <@U3>")).toBe(
        "`team` needs someone to run it. Add another person first.",
      );
    }));

  it("lets only the people who run a pool change the price list, once there is a pool", () =>
    world(async ({ c, cmd }) => {
      expect(cmd("U1", "C1", "price model-x 3 0.3 15")).toContain(
        "• `model-x`: $3 in, $0.3 cached, $15 out, per million tokens",
      );
      cmd("UP", "C1", "pool create team");
      expect(cmd("U1", "C1", "price model-x 0 0 0")).toBe(
        "Only the people who run a pool can change the price list: every pool's budget is counted with it.",
      );
      expect(cmd("U1", "C1", "price model-x none")).toContain("Only the people who run a pool");
      expect(cmd("U1", "C1", "price")).toContain("$3 in"); // anyone may read it
      expect(cmd("UP", "C1", "price model-x 4 0.4 20")).toContain("$4 in, $0.4 cached, $20 out");
      expect(cmd("UP", "C1", "price model-x none")).toBe("No prices are set.");
      expect(cmd("UP", "C1", "price model-x cheap")).toContain("in dollars per million tokens");
      expect(pools.mayPrice(c, "U1")).toBe(false);
    }));
});
