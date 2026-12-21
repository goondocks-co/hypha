import { describe, expect, it } from "bun:test";
import { driverFor } from "../src/drivers";

const read = (harness: string, text: string) => driverFor(harness)!.models!.read(text);

describe("what the harnesses print for their own model lists", () => {
  it("reads Claude's aliases from just the model flag", () => {
    // From Routr's test/harnesses/extra-accounts.test.mjs.
    const help =
      "  --model <model>  an alias for the latest model (e.g. 'm-own')\n  --effort <level>  (low, medium, high)";
    expect(read("claude", help)).toEqual(["m-own"]);
    expect(read("claude", "--model <model>  Choose an exact model name.")).toBeNull();
  });

  it("reads Codex's wrapped or bare lists and leaves hidden models out", () => {
    // From Routr's test/harnesses/inputs.test.mjs.
    const rows = [
      null,
      1,
      "row",
      { slug: 2 },
      { id: false },
      { slug: "hidden", visibility: "hide" },
      { id: "other" },
      { slug: "example", supported_reasoning_levels: [null, false, "", 1, { effort: 7 }, "low", { effort: "high" }] },
    ];
    for (const reply of [rows, { models: rows }])
      expect(read("codex", JSON.stringify(reply))).toEqual(["other", "example"]);
    expect(read("codex", '{"models":{}}')).toBeNull();
    expect(read("codex", '{"models":[]}')).toEqual([]);
  });

  it("reads the rows and default marker from Grok's list", () => {
    // From Routr's test/harnesses/harnesses.test.mjs.
    const list =
      "You are logged in with cursor.com.\n\nDefault model: model-a.7\n\nAvailable models:\n  - default\n  * model-a.7 (default)\n  - model-a.6\n  - other_model-2p5-fast\n";
    expect(read("grok", list)).toEqual(["default", "model-a.7", "model-a.6", "other_model-2p5-fast"]);
    expect(read("grok", "model-a - Model A\nmodel-b - Model B (default)\n")).toBeNull();
  });

  it("reads Antigravity's ids before the tab", () => {
    // From Routr's test/usage/usage.test.mjs.
    expect(
      read("antigravity", "Fetching available models...\ngemini-3.8-flash-high\tGemini 3.8 Flash (High)\n"),
    ).toEqual(["gemini-3.8-flash-high"]);
    expect(
      read(
        "antigravity",
        "Fetching available models...\nError: Please sign in to view available models. Launch the CLI without arguments to sign in.\n",
      ),
    ).toBeNull();
  });

  it("reads Kiro's ids and skips rows with no string id", () => {
    // From Routr's test/harnesses/inputs.test.mjs.
    const models = [null, false, "row", { model_id: 42 }, { model_id: "first" }, {}, { model_id: "second" }];
    expect(read("kiro", JSON.stringify({ models }))).toEqual(["first", "second"]);
    for (const text of ["null", "not JSON", '{"models":"wrong"}']) expect(read("kiro", text)).toBeNull();
  });

  it("reads Pi's provider and model together", () => {
    // A sample written here in the layout of the existing Pi sign-in test.
    const list =
      "provider        model               context  max-out\nopenai-codex    gpt-5.6-sol         1.1M     128K\n";
    expect(read("pi", list)).toEqual(["openai-codex/gpt-5.6-sol"]);
    expect(read("pi", "No models available.")).toBeNull();
  });

  it("reads OpenCode's provider/model lines", () => {
    // A sample written here in the layout printed by OpenCode.
    expect(read("opencode", "provider-a/example\nprovider-b/another\n")).toEqual([
      "provider-a/example",
      "provider-b/another",
    ]);
    expect(read("opencode", "Could not fetch a list.")).toBeNull();
  });
});
