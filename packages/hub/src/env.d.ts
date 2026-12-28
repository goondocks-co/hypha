declare namespace Cloudflare {
  interface Env {
    /** Secrets, set with `wrangler secret put`. Without them the hub runs with no Slack. */
    SLACK_SIGNING_SECRET?: string;
    SLACK_BOT_TOKEN?: string;
    /** The Slack app's client id and secret, for signing in through a browser. Without them only sign-in by code works. */
    SLACK_CLIENT_ID?: string;
    SLACK_CLIENT_SECRET?: string;
    /** Where Slack's Web API is, when it is not `https://slack.com/api`: a stand-in for trying things out with no Slack (scripts/second-person.ts). */
    SLACK_API?: string;
    /** The slash command's name in this deployment, when it is not `/hypha`. */
    SLASH_COMMAND?: string;
    /** The model Hypha's own agent answers with, when it is not the one in own.ts; `off` when nobody here may have it. */
    AGENT_MODEL?: string;
    /** A stand-in for those models, for trying things out (scripts/stage.ts). */
    AI_API?: string;
    /** The operators: Slack member IDs, separated by commas or spaces. They may take back anyone's sign-ins. */
    OPERATORS?: string;
    HYPHA_ACCOUNT_ID?: string;
    HYPHA_WORKER_NAME?: string;
    /** Account-owned Editor token restricted to this Worker. */
    UPDATE_TOKEN?: string;
    DEPLOY_HOOK?: string;
    AUTO_UPDATE?: string;
    HYPHA_ORIGIN?: string;
    HYPHA_BUILD?: string;
    HYPHA_RELEASE?: string;
  }
}

interface Env extends Cloudflare.Env {}
