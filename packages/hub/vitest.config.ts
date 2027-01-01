import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { readFileSync } from "node:fs";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // The first test of a file also starts its Worker, which takes a slow machine more than the usual 5 seconds.
  test: { testTimeout: 20_000 },
  plugins: [
    // Wrangler brings a file in as its text where the import says so. Vite does not know that.
    {
      name: "text",
      enforce: "pre",
      load: (id) => (id.endsWith(".md") ? `export default ${JSON.stringify(readFileSync(id, "utf8"))}` : null),
    },
    cloudflareTest({
      remoteBindings: false, // no test asks a real model
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          SLACK_SIGNING_SECRET: "made-up-signing-secret",
          SLACK_CLIENT_ID: "made-up-client-id",
          SLACK_CLIENT_SECRET: "made-up-client-secret",
          OPERATORS: "TPIPE.UPIPE",
        },
      },
    }),
  ],
});
