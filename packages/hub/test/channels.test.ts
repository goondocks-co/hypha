// What is attached to a channel, and who Slack says is in it.
import { describe, expect, it } from "vitest";
import * as channels from "../src/channels";
import { PROJECT, WORKSPACE, world } from "./sharing";

describe("a channel's projects", () => {
  it("are attached and taken off there, and the only one is what work there is for", () =>
    world(async ({ c, cmd, host, say }) => {
      host("U1", "host-a", { projects: [PROJECT, "acme/site"] });
      expect(cmd("U1", "D1", `project add ${PROJECT}`)).toContain("Type this in the channel it is about");
      expect(cmd("U1", "C1", "project add not-a-project")).toContain("`/hypha project add owner/name`");
      expect(cmd("U1", "C1", `project add ${PROJECT}`)).toBe(
        "`acme/app` is attached here. Work opened in this channel is for `acme/app` unless it says otherwise.",
      );
      expect((await say("U1", "C1", "fix the build")).project).toBe(PROJECT);
      expect((await say("U1", "C2", "fix the build")).project).toBeNull(); // another channel has nothing attached

      expect(cmd("U1", "C1", "project add Acme/Site")).toContain("With more than one, work must say which it is for.");
      expect(cmd("U1", "C1", `project add ${PROJECT.toUpperCase()}`)).toContain(
        "Projects here: `Acme/Site`, `acme/app`",
      ); // the same one twice is one
      expect((await say("U1", "C1", "fix the build")).project).toBeNull();
      expect((await say("U1", "C1", "fix the build in acme/site.")).project).toBe("Acme/Site"); // named in the ask
      expect(cmd("U1", "C1", "project remove acme/site")).toContain("Work opened in this channel is for `acme/app`");
      expect(channels.projects(c, "C1")).toEqual([PROJECT]);
      expect(cmd("U1", "C1", "here")).toContain("Projects: `acme/app`");
    }));
});

describe("offering a host", () => {
  it("is the owner's to do, in a channel, for a host that is not a pool's", () =>
    world(async ({ c, cmd, host }) => {
      host("U1", "host-a");
      host("UP", "pool-1", { pool: true });
      expect(cmd("U2", "C1", "offer host-a")).toBe("`host-a` is <@U1>'s. Only they can offer it.");
      expect(cmd("U2", "C1", "withdraw host-a")).toBe("`host-a` is <@U1>'s. Only they can withdraw it.");
      expect(cmd("U1", "C1", "offer nothing-here")).toBe("There is no host named `nothing-here`.");
      expect(cmd("U1", "D1", "offer host-a")).toContain("Type this in the channel it is about");
      expect(cmd("U1", "C1", "offer host-a everyone")).toContain("say only `guests`, `outside`, both or neither");
      expect(channels.offered(c, "C1")).toEqual([]);

      expect(cmd("U1", "C1", "offer host-a")).toContain(
        "guests and people from outside the workspace excepted. Nothing runs until you say yes to each request.",
      );
      expect(channels.offered(c, "C1")).toEqual([{ host: "host-a", guests: false, outside: false }]);
      expect(cmd("U1", "C1", "offer host-a guests")).toContain("guests of the workspace too");
      expect(channels.offeredIn(c, "C1", "host-a")).toEqual({ host: "host-a", guests: true, outside: false });
      expect(channels.offered(c, "C2")).toEqual([]); // offered where it was offered, nowhere else
      expect(cmd("U2", "C1", "here")).toContain("Hosts offered to the people here: `host-a` (<@U1>'s, guests too)");
      expect(cmd("U1", "C1", "withdraw host-a")).toContain("no longer offered here");
      expect(channels.offered(c, "C1")).toEqual([]);

      // A pool's host is reached through the pool, and a host that joins one is offered nowhere.
      cmd("U1", "C1", "offer host-a");
      cmd("UP", "C1", "pool create team");
      cmd("UP", "C1", "pool team host add pool-1");
      expect(cmd("UP", "C1", "offer pool-1")).toBe(
        "`pool-1` is in pool `team`. A pool's host is reached through the pool: `/hypha pool attach team`.",
      );
    }));
});

describe("who is in a channel", () => {
  it("explains when a host refusal relies on an incomplete member list", () =>
    world(async ({ c }) => {
      await channels.learn(
        c,
        async (method) =>
          method === "conversations.members"
            ? { ok: true, members: ["U1"], response_metadata: { next_cursor: "more" } }
            : { ok: true, user: { team_id: WORKSPACE } },
        WORKSPACE,
        "C1",
        "U2",
      );
      const host = { host: "host-a", guests: false, outside: false };
      expect(channels.inChannel(c, "C1", "U1")).toBe(true);
      expect(channels.refusal(c, "C1", "U2", host)).toContain("could read only the first 30 pages of channel members");
    }));
  it("is read from Slack a page at a time, and kept only briefly", () =>
    world(async ({ c, clock, slackSays }) => {
      slackSays.members.C1 = ["U1", "U2", "U3", "U4", "U5"];
      slackSays.users.U5 = { real_name: "Made Up" };
      const asks = async () => {
        slackSays.asked.length = 0;
        await channels.learn(c, read, WORKSPACE, "C1", "U5");
        return [...slackSays.asked];
      };
      const read: channels.Read = async (method, p) => {
        slackSays.asked.push(`${method}${p.cursor ? ` from ${p.cursor}` : ""}`);
        if (method === "users.info")
          return { ok: true, user: { id: p.user, team_id: WORKSPACE, ...slackSays.users[p.user!] } };
        const all = slackSays.members[p.channel!]!,
          from = Number(p.cursor ?? 0);
        return {
          ok: true,
          members: all.slice(from, from + 2),
          response_metadata: { next_cursor: from + 2 < all.length ? String(from + 2) : "" },
        };
      };
      expect(channels.inChannel(c, "C1", "U5")).toBe(false); // not read yet: not known, so no
      expect(await asks()).toEqual([
        "conversations.members",
        "conversations.members from 2",
        "conversations.members from 4",
        "users.info",
      ]);
      expect([channels.inChannel(c, "C1", "U5"), channels.inChannel(c, "C1", "U9"), channels.kind(c, "U5")]).toEqual([
        true,
        false,
        "member",
      ]);
      expect(await asks()).toEqual([]); // still fresh

      // Someone leaves. The old reading is believed for five minutes and no longer.
      slackSays.members.C1 = ["U1", "U2"];
      clock.at += channels.MEMBERS_FRESH_MS + 1;
      expect(channels.inChannel(c, "C1", "U5")).toBe(false); // gone stale: not known
      expect(await asks()).toEqual(["conversations.members"]);
      expect(channels.inChannel(c, "C1", "U5")).toBe(false);
      clock.at += channels.PERSON_FRESH_MS;
      expect(channels.kind(c, "U5")).toBeNull();
    }));

  it("counts what Slack did not confirm as no, and tells a member from a guest from someone outside", () =>
    world(async ({ c, slackSays }) => {
      const offer = { host: "host-a", guests: false, outside: false };
      const read =
        (down = false): channels.Read =>
        async (method, p) => {
          if (down) return { ok: false, error: "ratelimited" };
          return method === "users.info"
            ? { ok: true, user: { id: p.user, team_id: WORKSPACE, ...slackSays.users[p.user!] } }
            : { ok: true, members: slackSays.members[p.channel!] ?? [], response_metadata: { next_cursor: "" } };
        };
      slackSays.members.C1 = ["U2", "UG", "UX", "UB", "UGONE"];
      slackSays.users = {
        U2: {},
        UG: { is_restricted: true },
        UX: { team_id: "T9OTHER" },
        UB: { is_bot: true },
        UGONE: { deleted: true },
      };

      await channels.learn(c, read(true), WORKSPACE, "C1", "U2");
      expect(channels.refusal(c, "C1", "U2", offer)).toBe(
        "Slack did not confirm that <@U2> is in <#C1>, and `host-a` is offered only to the people in it.",
      );
      for (const u of ["U2", "UG", "UX", "UB", "UGONE", "U7"]) await channels.learn(c, read(), WORKSPACE, "C1", u);
      expect(["U2", "UG", "UX", "UB", "UGONE"].map((u) => channels.kind(c, u))).toEqual([
        "member",
        "guest",
        "outside",
        "outside",
        "outside",
      ]);
      expect(channels.refusal(c, "C1", "U2", offer)).toBeNull();
      expect(channels.refusal(c, "C1", "U7", offer)).toContain("Slack did not confirm that <@U7> is in <#C1>"); // a member of the workspace, not of the channel
      expect(channels.refusal(c, "C1", "UG", offer)).toBe(
        "<@UG> is a guest in this workspace, and `host-a` is not offered to guests.",
      );
      expect(channels.refusal(c, "C1", "UX", offer)).toBe(
        "<@UX> is from outside this workspace, and `host-a` is not offered to people outside it.",
      );
      // The owner may let them in, each kind by name.
      expect(channels.refusal(c, "C1", "UG", { ...offer, guests: true })).toBeNull();
      expect(channels.refusal(c, "C1", "UX", { ...offer, guests: true })).toContain("from outside this workspace");
      expect(channels.refusal(c, "C1", "UX", { ...offer, outside: true })).toBeNull();
    }));
});
