// The release an agent says it runs, as the hub shows it beside the agent's name.
import { describe, expect, it } from "vitest";
import { older, said, shown } from "../src/release";

describe("the release an agent says it runs", () => {
  it("is read from its card only when it is written as a release", () => {
    expect(said({ version: "0.11.1" })).toBe("0.11.1");
    expect(said({ version: "0.11.1+checkout" })).toBe("0.11.1+checkout");
    expect(said({ version: "1.0.0-beta.2" })).toBe("1.0.0-beta.2");
    // A card is its agent's own words: anything else is not shown to a person as a release.
    for (const not of [undefined, 11, "", "latest", "0.11", "0.11.1 <!channel>", "0.11.1+" + "x".repeat(40)])
      expect(said({ version: not })).toBeNull();
    expect(said({})).toBeNull();
  });

  it("is older than the hub's by its three numbers alone", () => {
    expect(older("0.10.1", "0.11.0")).toBe(true);
    expect(older("0.9.9", "0.10.0")).toBe(true); // by number, not by letter
    expect(older("0.11.0", "0.11.0")).toBe(false);
    expect(older("0.11.0+checkout", "0.11.0")).toBe(false);
    expect(older("0.11.1", "0.11.0")).toBe(false); // a host moves before its hub does
    expect(older("1.0.0", "0.11.0")).toBe(false);
  });

  it("is shown as it is, and marked when it is older than the hub", () => {
    expect(shown({ version: "0.11.1" }, "0.11.1")).toBe("0.11.1");
    expect(shown({ version: "0.10.1" }, "0.11.1")).toBe("0.10.1, older than the hub");
    expect(shown({}, "0.11.1")).toBe("");
    expect(shown({ version: "soon" }, "0.11.1")).toBe("");
  });

  it("marks a newer host release using only the three numbers", () => {
    expect(shown({ version: "0.14.1" }, "0.13.9")).toBe("0.14.1, newer than the hub");
    expect(shown({ version: "0.10.0-rc.1" }, "0.9.9+checkout")).toBe("0.10.0-rc.1, newer than the hub");
    expect(shown({ version: "0.011.1" }, "0.11.0")).toBe("0.011.1, newer than the hub");
    expect(shown({ version: "0.11.0+checkout" }, "0.11.0-rc.1")).toBe("0.11.0+checkout");
  });
});
