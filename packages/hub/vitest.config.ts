import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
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
