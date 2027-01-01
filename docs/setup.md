# Set up Hypha

1. [Connect Hypha to Slack](#1-connect-hypha-to-slack) once for your workspace.
   Already connected? Type `/hypha hub` in Slack. If you installed the app before 0.39.0,
   [update the Slack app once](#slack-agent).
2. Choose how to join. [Connect an open session](#sessions-and-other-clients), [add a bot](#grok-bot),
   or [set up a local or cloud host](#2-choose-where-code-runs) and [try a task](#try-a-task).

We recommend [Workers Paid](https://developers.cloudflare.com/workers/platform/pricing/)
(from $5 a month). You need it for **Talk with Hypha** on the hub and for a cloud host.
On the free plan, you can still start tasks in Slack and run them on your own computer.
Leave it on if you want work to start while you're away.

With [Talk with Hypha](#talk-with-hypha) on, you can ask questions and set routines
before you have a host. To have Hypha start coding for you, give a host the project.

We've used these steps on macOS, Linux, and Windows. We also walked through a clean install
and removal on Ubuntu 26.04 with 0.23.1. "Not run" means we checked the code and documentation
but haven't tried that combination.

## Words used here

- The **hub** connects Slack to your agents. Use its full URL for `<hub>` and just the hostname
  for `<hub-domain>`.
- A **host** runs `hypha-host` on your computer. We'll call ours `studio`.
- A **project** is a Git checkout with an `origin` remote, identified by `owner/name`.
- A **task** is one job, like `T-12`. The host starts a coding agent (the **lead**) to do it.
  A **lease** is the lead's temporary claim on the task.
- A **pool** is a group of shared hosts with a budget and a list of people who can use them.

[How Hypha works](design.md) explains the difference between your Slack agent, the agent on a host,
and the lead working on your code.

## What you need

**For a new workspace**, you'll need permission to add a Slack app and a Cloudflare account.
The hub uses a Worker, SQLite-backed Durable Objects, and a KV namespace. Talk with Hypha uses
Workers AI. Choose Workers Paid for Talk with Hypha or a cloud host. For local
tasks without the personal agent, you can start on the free plan.

**For a host**, you'll need Git, a coding tool, and a Mac, Linux, or Windows computer (Intel or Arm).
Claude Code and Codex can run in the sandbox. You can also use [other harnesses](#other-harnesses)
for your own work outside it.

**Sharing a host?** You'll need macOS or Linux and a model API key for the project.
Other people's tasks and all pool tasks run in a sandbox. The provider bills the key's owner.
[Check what a task can access](safety.md#three-kinds-of-task) before you turn on sharing.

<a id="1-the-hub-once-per-slack-workspace"></a>

## 1. Connect Hypha to Slack

The hub is a Cloudflare Worker in your own Cloudflare account. One hub serves one Slack workspace.
Work on a given repository from one workspace only. Task branches use the task number (`hypha/t-12`),
so two hubs would use the same names. Each Worker holds one Slack app's secrets. A second workspace
needs its own hub.

### Install from a configuration file

Use the same commands to create a hub or configure one you already run. You need Git,
[Node.js](https://nodejs.org) 22.19 or newer with npm, and permission to deploy in your Cloudflare
account. A new installation also needs permission to create a Worker and its storage. You can run
the installer without a host, a fork, or a Workers Builds connection.

The tag below pins the installer. A new hub still gets the latest stable signed release.

    git clone --depth 1 --branch v0.40.0 https://github.com/goondocks-co/hypha.git
    cd hypha/deploy/hub
    npm ci
    npx wrangler login

The last line opens a browser on the same computer. On one without a browser, or over SSH, use
`npx wrangler login --device`: it prints an address and a code, and you approve them in a browser anywhere
within five minutes.

Set `CLOUDFLARE_ACCOUNT_ID` in this shell to the account ID shown in Cloudflare. Use
`export CLOUDFLARE_ACCOUNT_ID=your_account_id` in bash or zsh, or
`$env:CLOUDFLARE_ACCOUNT_ID = "your_account_id"` in PowerShell. For automation use Wrangler's
[CI authentication](https://developers.cloudflare.com/workers/ci-cd/external-cicd/) in your runner.
Keep credentials out of the configuration file.

Copy `example.json` to `hub.json`. Set `name` to the exact Worker name. **Changing the name targets
a different Worker** and can create a second hub. You can keep one file per installation in version
control and pass its path to both commands.

    { "name": "hypha-hub", "automatic": true, "minimumRelease": "0.40.0" }

Run the following commands from `deploy/hub`.

    npm run plan -- hub.json
    npm run apply -- hub.json
    npm run plan -- hub.json

Check the first plan before applying. If you expected an existing hub and see **Create**, stop and check
the account and name. The installer reads Cloudflare again at apply time. Avoid concurrent deployments.
Expect **Unchanged** on the second plan. If the Worker has no update token yet, it reports notices only.

- A new hub gets its own OAuth storage, Durable Object storage,
  and the daily schedule. Open the Worker's HTTPS address in Cloudflare and append `/setup`.
  Install the Slack app with the first manifest. Enter the four secrets in Cloudflare, then save
  the full manifest in Slack to enable Events. Check the signed challenge receipt, then
  [choose where code runs](#2-choose-where-code-runs).
- On an existing hub, the installer manages `HYPHA_ACCOUNT_ID`, `HYPHA_WORKER_NAME`, and
  `AUTO_UPDATE`. Settings changes redeploy the signed bundle for the installed release and
  retain the serving storage, Slack configuration, and other bindings. Leave the existing Slack app in place.
- `minimumRelease` is optional. Use the value in `example.json` to upgrade a hub from 0.16.0 or later. If the installed
  version is lower, the installer requires a signed rollback review for that exact upgrade.
  It leaves newer versions in place. Omit this field for settings-only changes on existing hubs.
  For older, unstamped, or incompatible hubs, follow the manual update instructions below first.

### Install from a browser

[Deploy to Cloudflare](https://deploy.workers.cloudflare.com/?url=https://github.com/goondocks-co/hypha/tree/main/deploy/hub)
can also bootstrap a new Worker through Workers Builds. Use Node.js 22.19 or later and
`npm run deploy`. Finish Slack setup at `/setup`. For the per-Worker updater use the configuration
file above. Check the permissions Cloudflare requests before connecting a build repository.

### Install from the command line

Use the latest `hypha-host`. The program carries the hub it deploys.
You also need [Node.js](https://nodejs.org) 22.19 or newer with npm for Wrangler, Cloudflare's deployment tool.

Install the CLI on the computer you'll deploy from ([macOS or Linux](#on-macos-and-linux),
[Windows](#on-windows)). You can skip linking the host and starting the host service.

```sh
hypha-host hub login
hypha-host hub install
```

Over SSH or without a local browser? Use `hypha-host hub login --device` in place of
the login command and approve the code in a browser on another computer.

Choose your Cloudflare account and review the changes before confirming. By default, the command
creates a Worker named `hypha-hub`, its Durable Objects, and a KV namespace. It installs its own
copy of Wrangler in `~/.local/state/hypha/tools`.

Open `<hub>/health` at the address the command printed. You should see `"ok":true` and the release
number. Keep that address handy.

**Already have a Worker with that name?** Installing to the same account and name replaces the
deployment. It keeps the hub's data, settings, and secrets. Use `--name <worker>` to choose a
different name. The CLI refuses to downgrade a newer hub unless you use `--force`.

The CLI saves the account ID, Worker name, URL, and deployment record in `~/.config/hypha/hub.json`.
Keep this file on the computer you'll use for manual updates. It contains no secrets.

You can specify an account with `--account <id>`. We haven't tested skipping login with
`CLOUDFLARE_API_TOKEN`.

**Custom domain.** For a domain managed by Cloudflare, update the CLI first.
Versions before 0.30.2 disabled the `workers.dev` address when adding a domain.
Run `hypha-host hub install --domain hypha.example.com` with your own hostname.
Existing hosts and bots can keep using the original address. Browser visits to
that address redirect to the custom domain.

### Connect the Slack app

If you installed the hub from a browser or a configuration file, open `<hub>/setup` for
the manifests and setup steps. The commands below use the CLI on your deployment computer.

You'll paste a manifest twice. Slack needs an app before it'll give you a signing secret.
The hub needs that secret before it can verify Slack's Events request. That's why the first
manifest leaves events out.

1. Run `hypha-host hub manifest --first`. Copy the output. On macOS you can run
   `hypha-host hub manifest --first | pbcopy`.
2. In [Slack's app settings](https://api.slack.com/apps), choose **Create New App → Paste a manifest**.
   Replace the sample, choose your workspace, then select **Next → Create and Install**.
3. Open **App Settings**. Run `hypha-host hub secrets` and paste each value at the prompt.
   The CLI hides your input and sends all four to Cloudflare together.

   | Prompt                 | Where to find it in Slack                            |
   | ---------------------- | ---------------------------------------------------- |
   | `SLACK_SIGNING_SECRET` | Basic Information → App Credentials → Signing Secret |
   | `SLACK_CLIENT_ID`      | Basic Information → App Credentials → Client ID      |
   | `SLACK_CLIENT_SECRET`  | Basic Information → App Credentials → Client Secret  |
   | `SLACK_BOT_TOKEN`      | Install App → Bot User OAuth Token                   |

   Missing the token? Select **Install to Workspace** under **Install App**. Run the command
   again for any missing values. Use `--all` to replace all four.

4. Run `hypha-host hub manifest`. Under **Features → App Manifest**, replace the first
   manifest with this one and save. If Slack flags the events URL, choose **Click here to
   verify**. The hub can now answer Slack's challenge at `/slack/events`. Still seeing the
   warning? Check the signing secret in step 3 and retry.
5. In Slack, type `/invite @Hypha` in a channel. Run `/hypha` to open the menu. On a new
   hub, you'll see that nobody has connected yet.

**Check the bot token even if commands work.** Without it, the hub drops thread updates.
Adding the token later won't bring those messages back.

<a id="slack-agent"></a>

### Update an existing Slack app

**Installed Hypha before 0.39.0?** Update the hub to 0.39.0 or later **first**.
Hypha starts answering in threads as soon as the hub updates.

New installations can skip this step. For an existing app, copy the full manifest from
the web hub under [Settings](#the-hubs-settings) → **Slack app → The app’s manifest**.
You can also run `hypha-host hub manifest` with CLI 0.39.0 or later.

1. In [Slack's app settings](https://api.slack.com/apps), select your existing app.
   Open **Features → App Manifest** and switch to JSON. Save a copy of the old manifest,
   paste the new one, keep any custom app and command names, and choose **Save Changes**.
2. When Slack says **Changes saved**, open **Install App** in the left menu.
   Choose **Reinstall to &lt;workspace&gt;**. For the 0.39.0 upgrade, check that
   `assistant:write` is the only new permission, then choose **Allow**.
   Coming from 0.39.0 or later, there is no new permission.
3. Reload Slack on your computer or quit and reopen it on your phone. Open **Hypha**
   in your direct messages. On a phone, you'll see the conversation with suggested questions.

Slack now shows when Hypha is working on an answer and lets you stop it.
You keep your message history and your choice of answers or tasks. The hub keeps the same bot token.

To undo the change, restore the old manifest in full. Slack checks the agent settings
and event subscriptions together.

<a id="add-hand-to-hypha"></a>

**Missing "Hand to Hypha"?** Look under **Connect to apps** on a message.
The same manifest update adds this shortcut to apps installed before 0.23.0.

### Optional hub settings

Run `hypha-host hub set` to see the settings. For example, `hypha-host hub set RETAIN_DAYS 30`
keeps finished work for 30 days. The Worker keeps these settings across deploys.
Changing one of the following settings redeploys the hub at your CLI's version. The CLI
warns you if that would upgrade the hub.

| Setting             | Default             | What it changes                                                                                                                                                   |
| ------------------- | ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CLOSE_AFTER_HOURS` | 24                  | Hours an unclaimed task waits for approval or an agent. Choose 1 to 720. A claimed task waiting for an answer stays open.                                         |
| `RETAIN_DAYS`       | 90                  | Days to keep a finished task, events, and inbox items after its last change. Choose 1 to 720. Usage stays at least 30 days. Slack has its own retention settings. |
| `SLASH_COMMAND`     | `/hypha`            | The Slack command for this app. Each app needs a distinct command.                                                                                                |
| `AGENT_MODEL`       | DeepSeek V4.1 Flash | The model for [Talk with Hypha](using.md#talk-with-hypha). Set it to `off` to disable the feature for everyone.                                                   |

For a second app, set `SLASH_COMMAND` before creating it. You can also add it in Cloudflare
under **Settings → Variables and secrets → Add variable** with **Secret** off. Use both
manifests from `<hub>/setup`. The CLI always prints `/hypha`. Give the second app its own
display name in Slack.

For a different model, use the full name (`@cf/...`) of a [Workers AI](https://developers.cloudflare.com/workers-ai/models/)
text model that supports tool calls. Cloudflare bills the hub owner. Each person decides
whether to turn it on.

<a id="the-hubs-own-page"></a>

### The hub's settings

Until someone uses the hub from Slack, `<hub>/setup` walks whoever opens it through connecting Slack. From then on
that address leads to **Settings**, the last page in the hub's menu. It shows the hub's updates, how it is set up, and the
Slack app manifest. The hub's operators see it, and so do admins and owners of the Slack workspace. Everyone else's
menu leaves it out. It changes nothing and shows no secret. Can't sign in there?
`hypha-host hub status` and `hypha-host hub set` work from the deployment computer.

### Who can revoke a sign-in?

People can revoke their own sign-ins. If someone leaves your workspace or loses a host,
you'll want an operator who can do it for them. Open the three-dot menu in a Slack profile
and choose **Copy member ID**. Separate IDs with commas or spaces.

    hypha-host hub set OPERATORS "U012AB3CD, U045EF6GH"

An operator can run `/hypha unlink @person` for all of that person's sign-ins or add a
label to revoke just those with that label. Home shows who revoked access. Operators can also view the
hub's **Settings**. The role gives them no extra access to tasks.

**Remove departing members from Slack too.** Otherwise they can sign in again.

The hub stores this list with the app secrets. Changing it doesn't redeploy the hub.
To limit an entry to one Slack workspace, use `<workspace-id>.<member-id>`.
Use `hypha-host hub set OPERATORS none` to clear the list.

### Talk with Hypha

1. If you previously chose tasks or turned off the agent, open **Home → Talk with Hypha**
   and press **Turn on**. Each person chooses for themselves. The model shown on Home
   runs on Workers AI at the hub owner's expense.
2. Open **Hypha** in your direct messages and ask "Which of my hosts are here?"
   You can ask before linking one. If Hypha asks how to handle your message, choose **Answer me here**.
3. Try "Every weekday at 8:30, check for tasks waiting on me. Only message me if I need
   to answer or approve something."
4. Ask "What routines do I have?" Check the next run against your Slack time zone.
   [More routine examples](using.md#what-deserves-an-interruption) cover offline hosts and quiet checks.

**No switch on Home?** Ask whoever runs the hub to check `AGENT_MODEL`. Setting it to `off` disables
Talk with Hypha for the workspace. If the model is enabled, check how the hub was deployed.

- **Command-line install or update with 0.25.0 or 0.25.1.** Both commands left out the connection to
  Workers AI. On the deployment computer, run `hypha-host update`, check that `hypha-host --version`
  shows 0.25.2 or newer, then run `hypha-host hub update`. A hub with automatic updates also repairs
  the connection on its next update to 0.25.2 or newer.
- **Automatic update straight from 0.24.0 or earlier to 0.25.0.** The hub gets the agent and its
  model connection on the following update.

Until the connection returns, a new direct message opens a task. Once it returns, anyone who had
Talk with Hypha on can resume their conversation with their routines intact.

### Keeping the hub current

A stable hub with the scheduler checks for a signed release every day at 04:17 UTC, even with all hosts
offline. Open **Settings** on the hub for its status. Members listed in `OPERATORS` also get Slack notices.
Only name people you trust to revoke other members' sign-ins. You can leave the list empty.

**Enable updates for one Worker.** Apply the [configuration file](#install-from-a-configuration-file)
with `automatic` set to `true`. In Cloudflare, create an account-owned API token with
[Editor access scoped to this Worker](https://developers.cloudflare.com/workers/authorization/): open
**Manage account → Settings → Access management → Account API tokens**, create a token, choose
**Specified Workers**, pick this Worker, and give it **Editor**. The token page in your own profile
cannot limit a token to one Worker. Check that only the intended Worker is selected. Anyone with this token can replace that Worker's
code and thereby use its bindings. Keep it private.

In the Worker's **Settings → Variables and Secrets**, add a **Secret** named `UPDATE_TOKEN` and
deploy it. You can also run `npx wrangler secret put UPDATE_TOKEN --name hypha-hub` from
`deploy/hub` with your Worker name and enter it at the prompt. Keep it out of shell arguments and
Git. With 1Password CLI you can pipe a saved field directly to Wrangler. Substitute your secret
reference and Worker name. Run this only when adding or rotating a token.

    op read "op://Vault/Hypha updater/credential" | npx wrangler secret put UPDATE_TOKEN --name hypha-hub

Rerun plan to check for the binding. The setup page reports configuration, and the first eligible
deployment tests the token's permissions. To pause updates, set `automatic` to `false` and apply.
To remove deployment access, revoke the token in Cloudflare too.

The hub checks the signed manifest, the exact installed version's rollback eligibility, and the bundle
checksum. It uploads an inactive Worker version, checks that it has every part the release names, that
storage and bindings match, and that the serving deployment has stayed the same, then switches traffic. It checks the running code and
a Durable Object after the switch. Check **Deployments** if the hub cannot confirm an update within
30 minutes.

If the hub stops before requesting the switch, it tries again at the next daily check, up to three
attempts per release. See **Settings** on the hub for the last completed step and where the attempt stopped.
After a later attempt succeeds, the page keeps the time and details of the last stop until another
stop replaces it. Slack reports the outcome without repeating that history. A refused or unconfirmed
switch, a failed health check, or a rollback pauses that release without another deployment attempt.
A newer release gets its own three attempts.

Cloudflare inherits settings and secrets from the newest upload. The hub can continue past its
own inactive upload only while the same version still serves traffic. It checks the upload against
the version ID Cloudflare returned and reads the bindings again. If the response was lost and
the upload arrived, the hub cannot confirm its identity. Another upload can copy the same release
and build stamps while changing a secret. The hub stops before uploading again in that case.
If nothing arrived, the next check can proceed from the serving version or the last confirmed
upload. The hub verifies a fresh signed bundle before each new upload.

If updates pause at **check latest version** because the newest upload differs from the serving
version, review **Deployments** and redeploy a known good release with the intended settings and
secrets. This restores a safe starting point for later releases. A rollback in Cloudflare restores
the old code, settings, and secrets together.
Stored data stays in place. Review storage compatibility first. Cloudflare refuses to go back to a version that
lacks a part the hub has got since, from 0.24.1 on. The hub then runs as before, and a newer release is the way on.

**Existing Workers Builds installations.** A connected installation repository, a production branch
Deploy Hook stored as `DEPLOY_HOOK`, and the exact HTTPS origin in `HYPHA_ORIGIN` still work together.
Applying per-Worker settings disables this path, even if the new token is missing. Retire the old
hook after switching. Restrict write access to any connected installation repository.

**Manual updates.** If you installed with the CLI, run these on the deployment computer.

    hypha-host update          # the program first: it carries the hub it deploys
    hypha-host hub status      # the release the hub runs, and this program's
    hypha-host hub update

The first command updates the CLI. The last deploys the hub bundled with that CLI,
unless it's already running. The hub keeps its data and updates it when the workspace
object starts. Hosts retry interrupted requests at the next poll or renewal.

Hosts work with the previous hub release. Check the host page or `/hypha:status` for
the running version and any compatibility warning. Check [GitHub Releases](https://github.com/goondocks-co/hypha/releases)
for required upgrades.

**If the new hub won't start**, run `hypha-host hub rollback` soon after deployment.
It restores the version serving before the last deploy from this computer, including its
settings, operator list, and secrets. Stored data stays in place. Cloudflare can block a
rollback if the new version added a required component.

After a rollback, run `hypha-host hub update --force` before changing secrets with
`hub secrets` or `hub set OPERATORS`. Cloudflare requires a fresh deployment first.

**Removing the hub.** Take every host off first (see "Removing a host"). It cannot be undone: every task,
event, and sign-in the hub holds goes with it. A hub made from a configuration file is removed from the same
`deploy/hub` folder, with `CLOUDFLARE_ACCOUNT_ID` set as before. Always give your Worker's name: without one, Wrangler
takes `hypha-hub` from the folder's own file.

    npx wrangler delete hypha-hub
    npx wrangler kv namespace delete hypha-hub-oauth-kv
    npx wrangler logout          # if nothing else on this computer uses Wrangler

If it had an `UPDATE_TOKEN`, revoke that token in Cloudflare too.

For a CLI install, run `hypha-host hub remove`. Type the Worker name to confirm, even
with `--yes`. This deletes the Worker, its Durable Objects, the local `hub.json` and the
copy of Wrangler the CLI installed.

The CLI deletes the bound KV namespace only if its name matches `<worker>-oauth-kv`.
It lists any other namespace for you to review. Wrangler stays signed in for other
projects unless you use `hypha-host hub remove --logout`.

Finally, open [your Slack app](https://api.slack.com/apps), select **Basic Information**,
and choose **Delete App** at the bottom.

<a id="2-a-host-once-per-computer-that-takes-work"></a>
<a id="2-a-host-once-per-machine-that-takes-work"></a>

## 2. Choose where code runs

- **Your computer or VM.** Use the tools you've already set up. Start with
  [macOS or Linux](#on-macos-and-linux) or [Windows](#on-windows).
- **A [cloud host](#cloud-host).** Run Claude Code or Codex in your Cloudflare
  account while your computer is off.
- **Both.** Give both hosts the same project. Ask for the work by project name
  and Hypha prefers a host that's already on. Name a specific host, like
  `@Hypha studio:`, and the task waits for it.

### Cloud host

Start on a computer linked to your hub. If you haven't linked one, follow the
[macOS or Linux](#on-macos-and-linux) or [Windows](#on-windows) instructions
through starting the service. You can leave **Take work** off on that computer.

1. Run `hypha-host settings`. Open **Cloud host → Set up a cloud host**.
   You'll need Node.js and npm. Follow the prompts to install Wrangler and
   sign in to Cloudflare.
2. Choose the account, host name, and size. Check the hourly estimate before
   you decide. [Cloudflare bills for container use](https://developers.cloudflare.com/containers/platform/pricing/).
3. Sign in Claude Code, Codex, or both:
   - **Claude Code:** run `claude setup-token` in a terminal and paste the token
     into the settings page to use your subscription. Or enter an API key.
   - **Codex:** choose **Sign in with ChatGPT** to use your plan. OpenAI's page opens
     in your browser. You need Codex on this computer for that. Or enter an API key.
4. Give it GitHub access to read your repositories and push branches. You can
   use this computer's `gh` sign-in or a token limited to the projects you choose.
   **None** allows public repositories only and prevents pushes.
5. Pick at least one project or type its GitHub name, like `acme/shop`.
   Choose **Set it up** and enter the link command it shows you in Slack.

If setup stops, press **Go on**. Prefer the terminal? Run `hypha-host cloud install`
to start or resume setup. Check the result with `hypha-host cloud status`.

The host turns off a few minutes after work ends. Waiting for your answer doesn't
keep it running. A task that needs your Mac still needs a Mac.

The host finishes active tasks before it prepares new projects or updates.
You can switch between a subscription and an API key only while the host is off.

To add Codex to a host you already have, open **Cloud host → Sign-ins → Codex → Add**, or run
`hypha-host cloud signin codex`. The host has a ChatGPT sign-in of its own, so the one on your computer
stays as it is. It renews itself, and Hypha tells you in Slack if OpenAI ends it. When both are signed in,
Claude Code leads its tasks. To have Codex lead them, use **Have Codex lead** there, or
`hypha-host cloud lead codex`.

**Turn off** stops active work. **Remove** deletes the cloud host and its Cloudflare
container application. Push any work you want to keep before removing it. Then
[revoke its sign-in](using.md#sign-ins) in Slack.

### On macOS and Linux

Install Git, curl, and your coding tool. Sign in to the tool on this computer. For pull
requests, sign in to the [GitHub CLI](#pull-requests) too.

**Your own tasks run with your access to files, sign-ins, and the network.** To limit that
access, enable **Sandbox my own tasks too** before turning on **Take work**.

For sandboxed tasks, install Apple's command line tools (`xcode-select --install`) on macOS or
bubblewrap (`sudo apt install bubblewrap` or `sudo dnf install bubblewrap`) on Linux. Lending
keys also requires `openssl`. If a dependency is missing, the installer tells you which features
won't work.

```sh
curl -fsSL https://raw.githubusercontent.com/goondocks-co/hypha/main/install.sh | sh
```

The [installer](https://github.com/goondocks-co/hypha/blob/main/install.sh) verifies the release
checksum and writes one file to `~/.local/bin/hypha-host`. Set `HYPHA_BIN` for a different folder.
macOS binaries are signed and notarized. You don't need Bun unless you're
[running from source](../CONTRIBUTING.md).

If your shell can't find the command, add `export PATH="$HOME/.local/bin:$PATH"` to `~/.zshrc`
or `~/.bashrc` and open a new terminal.

**Link the host.** Replace `HUB_URL` with the full HTTPS address of your hub.

```sh
hypha-host link HUB_URL
```

On Hypha's Home tab in Slack, choose **Sign a host in**, or open `<hub>/link` in
a browser. Enter the code printed by your own host. Slack members can also paste
the printed `/hypha link` command in Slack. Guests need the form. The code expires
after ten minutes. Wait for the terminal to confirm your sign-in.

**Start the service.** Run `hypha-host install` from your desktop on macOS or a login session
with a working `systemctl --user status` on Linux. The service starts each time you sign in.
On Linux, `loginctl enable-linger` keeps it running after you sign out. Without a service manager,
run `hypha-host run` in the foreground.

**Choose your projects.** Run `hypha-host settings` to open the host's settings page in your browser.
The usual port is 7878. If another host on this computer uses it, the installer looks for a free port.
**Open settings** on Slack Home or the hub's **Hosts** page uses your host's address.

1. In **Projects → Folders**, add a checkout or the folder where you keep your repositories,
   such as `~/Repos`. Click **Save changes**. Hypha checks that folder and its immediate
   subfolders for Git checkouts with an `origin` remote.
2. **Every project found** includes new checkouts in those folders. To limit the list,
   choose **Only the ones I pick**, find each project by name, and click **Add**.
3. Choose a **Default harness** under **Harnesses**. Turn on **Take work** in **Overview** and save.
4. Type `/hypha` in Slack. Find the host under **Your hosts** on Home, then
   [try a task](#try-a-task).

**Something missing?** Check **Overview > Needs attention**. On Ubuntu, AppArmor can prevent
bubblewrap from creating a user namespace even when it's installed. Check the
[Ubuntu notes](https://documentation.ubuntu.com/release-notes/24.04/) and the
`bwrap-userns-restrict` profile on Ubuntu 25.04 and later.

The host takes its name from the first part of your computer name. If that name is already
another person's in Hypha, the host adds a number, such as `laptop-2`, and says so in its log.
To choose a name yourself, change `name` in `~/.config/hypha/host.json` and run
`hypha-host install` again. Use up to 30 lowercase letters, digits, or hyphens. After any open
work finishes, remove the old names with `/hypha forget <old name> <old name>-lead`.

### On Windows

We've tested Windows 11 x64 (Intel or AMD) and Arm64. We haven't tested Windows 10.

**Tasks run without a sandbox.** The agent can access your files, sign-ins, and network.
The host only takes work you or your agents start. It can't join a pool or use lent keys.
Read [Safety and access](safety.md) before enabling work.

Task Scheduler starts the host when you sign in. It goes offline when you sign out.
Install Git for Windows (`winget install --id Git.Git -e`) and sign in to your coding tool.
The host can run an npm-installed tool like `codex.cmd` by starting Node directly.

Open a regular PowerShell window in any folder. The installer selects x64 or Arm64 automatically.
The installer follows stable releases by default. [Choose a different channel](#updating-a-host)
after installation if you want to try a beta.

    irm https://raw.githubusercontent.com/goondocks-co/hypha/main/install.ps1 | iex

The installer downloads the newest release's file for this computer's processor, checks it against the
release's checksums, and writes one file, `%USERPROFILE%\.local\bin\hypha-host.exe` (`$env:HYPHA_BIN` names
another folder). The Windows files are unsigned. If the installer reports that the folder is missing from
PATH, add it to your user Path under **Edit environment variables for your account** and reopen PowerShell.

1. Run `hypha-host --version` to check the installation. Make sure `claude` or `codex` also works in this window.
2. Run `hypha-host link HUB_URL` with your workspace's HTTPS hub address in place of `HUB_URL`.
   Enter the code under **Sign a host in** on Slack Home or at `<hub>/link`.
   Wait for PowerShell to confirm your sign-in.
3. Run `hypha-host install` in that same window. The scheduled task inherits its PATH. A program you install
   later whose installer adds its folder to Windows' own Path (`gh`, another harness) is found the next time
   the host starts, with nothing to run again.
4. Open the settings URL printed by the host (normally `http://127.0.0.1:7878`). In **General**, turn on **Take work**. In **Projects**, add
   your checkout folders, click **Save changes**, and find your project. Then [try a first task](#try-a-task).

What differs from the rest of this guide:

- **Where things are.** Settings and the sign-in: `%USERPROFILE%\.config\hypha`. The log and task folders:
  `%USERPROFILE%\.local\state\hypha`. Windows keeps who may read a file in the folder's own list, which for
  your profile is you and the computer's administrators.
- **What keeps it running** is a task of your own in Task Scheduler, `hypha-host`, with your ordinary rights
  and no window. It starts when you sign in and is started again within five minutes if it stops. It runs
  while you are signed in. To look at it: `schtasks /Query /TN hypha-host`.
- **Stop it with `hypha-host uninstall`**, not from Task Scheduler: ending the task there leaves the host
  running. `hypha-host install` over a running host asks it to stop, waits for its tasks to end, and starts
  the new one.
- **The page** says the host cannot sandbox tasks. **Sandbox my own tasks too** is unticked, as on every
  new host. Leave it off or this host will decline all tasks.
- **A version by name**, a beta included: `$env:HYPHA_VERSION = "0.2.0-beta.1"` on a line before the install line.
- **Lent keys are not used**: a key the page keeps goes only to a sandboxed task. Your own work runs on your
  own sign-ins, the one to GitHub included.

Updating and removing are as below. An update moves the old file aside as `hypha-host.exe.old`
(`hypha-host.exe.2.old` when that one is still running, and so on), since Windows will not replace a program
that is running. Each is removed once nothing runs from it: by the next update, the next start of the host, or
the next session that starts. If the new file cannot be put in place, the old one is put back.

### Messages and browser access

Open **General** on the host's settings page. These two choices are independent.

- **Messages to this host** is on by default. When the host takes work, look for **Message**
  beside it on Hypha's Home and ask what projects it has. The host's agent runs on your sign-in
  when a message arrives. You can choose a separate model under **Its model** or turn off **Answer them**.
  A pool host or a host that sandboxes your own tasks has no answering agent.
- **Let agents here use your browser** starts off. If a step needs a page you're signed in to, connect
  your coding tool's browser extension and enable this on the host you want your agents to find.
  Save changes and start a fresh session for it to advertise the capability. Hypha does not check the
  extension. The host can start Claude Code with its browser extension. Codex manages
  its own extension independently. [Review browser access](safety.md#messages-and-browser-access) first.

### Other harnesses

For your own tasks outside the sandbox, you can also use the tools below. Install the tool
and choose it under **Harnesses > Default harness**. You can pick a model and, where supported,
the effort level. The host approves tool calls while you're away.

| Tool        | Required command                               | Sign-in check                       | Usage                      | Resume                           | Delete                                |
| ----------- | ---------------------------------------------- | ----------------------------------- | -------------------------- | -------------------------------- | ------------------------------------- |
| OpenCode    | `opencode` is on `PATH`                        | not asked: it works with no sign-in | tokens, cost               | `opencode --session <id>`        | `opencode session delete <id>`        |
| Antigravity | `agy` is on `PATH` and signed in               | `agy login --status`                | tokens                     | `agy --conversation <id>`        | `agy conversations clean <id>`        |
| Kiro        | `kiro-cli` is on `PATH` and signed in          | `kiro-cli whoami`                   | credits, in the host's log | `kiro-cli chat --resume-id <id>` | `kiro-cli chat --delete-session <id>` |
| Grok Build  | `grok` is on `PATH` and signed in              | `grok whoami --format json`         | tokens                     | `grok --resume <id>`             | `grok sessions delete <id>`           |
| Pi          | `pi` is on `PATH` and lists a model it can use | `pi --list-models`                  | tokens, cost               | `pi --session <id>`              | in the list `pi --resume` shows       |

The host checks at startup, hourly, and when you save settings. If a tool reports you're signed
out, sign in again and save. Pi lists the models available through your providers. Pick one
as `provider/model` or leave it blank to use Pi's default. Its cost estimate can differ from
your subscription.

**Session history stays on the host.** Hypha leaves cleanup to the tool. Deleting a session
can leave behind logs, OpenCode snapshots, Grok Build prompt history, and Antigravity transcripts.
Antigravity also keeps tool descriptions in `~/.gemini/antigravity-cli/mcp/hypha` without a token.
Pi stores session files in `~/.pi/agent/sessions`.

**Kiro** reads `AGENTS.md` in the task checkout. The host creates an untracked file there if
one doesn't exist. If the project already has one, the host puts its own instructions in the
first prompt.

**Pi** loads your extensions, skills, and MCP servers. The host passes its tools and instructions
through `--extension` and `--append-system-prompt`. Neither file contains the task token.

Each task has a new checkout, so Pi's trust decision for your original directory doesn't apply.
Pi skips the project's `.pi` files unless `defaultProjectTrust` is `always`. It reads `AGENTS.md`
and `CLAUDE.md` either way.

### Accounts

Have two subscriptions? Sign in to each with its own settings folder. Here's how to
add a work account for Claude Code or Codex.

```sh
CLAUDE_CONFIG_DIR=~/.claude-work claude auth login
mkdir -p ~/.codex-work && CODEX_HOME=~/.codex-work codex login
```

The host checks `~/.claude`, `~/.codex`, and adjacent folders like `~/.claude-work`.
It also checks `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, and any accounts listed in
`~/.config/routr/config.json`. You don't need routr installed.

At startup, every hour, and when you save settings, the host runs `claude auth status`
or `codex login status`. It keeps only the sign-in status.

Open **Harnesses → Accounts**, select the accounts you want and save. Only the default
account starts selected. Look for `work` beside `~/.claude-work`.

Each new task starts on the selected account with the fewest active tasks on this host.
Two simultaneous tasks can use two subscriptions. The host doesn't check remaining
quota. The task keeps its account. Look in the log for a line like
`T-12 runs on claude's work account`.

The host skips signed-out accounts. Uncheck an account to stop using it for new tasks.
If you uncheck every account for a tool, the host tries another tool. If you uncheck all
accounts for all tools, the host declines your tasks.

The first task to encounter an expired sign-in can fail. That triggers a fresh check. Once it
finishes, the host routes queued and new tasks to an available tool and logs any switch.
If all selected tools are signed out, the default tool reports the error.

Your account folders stay on the host. Install the plugin separately for each account you
use interactively. Shared tasks and pool work use lent keys.

### Updating a host

You can leave automatic updates on while a task runs. The host waits until there's no
active or queued work before restarting. It saves tasks waiting for a decision or a
subtask and picks them up after the restart.

    hypha-host --version        # installed version
    hypha-host update --check   # check for a newer release
    hypha-host update           # install it now

**Avoid `hypha-host install` during a task.** It restarts the service immediately.
Check `/hypha hub` first. See [Restarting a host](#restarting-a-host) for what
survives an interruption.

**When does the new version take over?**

- **macOS and Linux.** Launchd or systemd brings the service back within seconds.
- **Windows.** Task Scheduler checks every five minutes. The host stops just before
  a check and usually returns about ten seconds later. If it misses that check, work
  waits at the hub until the next one.
- **Foreground.** If you started `hypha-host run` yourself, stop and start it again.
- **Open sessions.** Your next prompt uses the new program. The old background listener
  exits within seconds. The [hub](#keeping-the-hub-current) updates separately.

**How do I check for a failed update?** Open **Overview → Needs attention**, or look for
`Updates:` in the output of `hypha-host update --check`, `/hypha:status` in Claude Code,
or `hypha-host session status --harness codex`. A failed download leaves the old program
in place.

The host or a session's first hook starts a background check once a day. A failed check
or download can retry after an hour. There's no separate scheduled job.

The updater downloads a release from GitHub, checks its checksum, and runs it to verify
its version before replacing the executable. Only one update runs at a time. It leaves
a file you replaced or deleted during the download alone. It also skips custom builds
with unreleased versions. For a source checkout, [update with Git](../CONTRIBUTING.md).

**Choose a release channel** under **General → Releases to follow** or use the CLI.

| Command                              | What happens                                                                        |
| ------------------------------------ | ----------------------------------------------------------------------------------- |
| `hypha-host update --channel beta`   | Include betas and release candidates.                                               |
| `hypha-host update --channel stable` | Follow stable releases. An installed beta stays until a newer stable version ships. |
| `hypha-host update --force`          | Install the latest release on the selected channel now.                             |
| `hypha-host update --auto off`       | Stop automatic updates. Use `--auto on` to resume.                                  |

The channel lives in `~/.config/hypha/host.json`. To stay on a specific release, turn
off **Keep hypha-host current by itself** under **General** and put the version before
`sh` in the install command, for example `HYPHA_VERSION=0.2.0-beta.1 sh`. With automatic
updates on, a newer release on your channel can replace that version within a day.

**Plugins.** Update the [Codex plugin](#codex) separately. The updater checks the
[Claude Code plugin](#claude-code) after the CLI is current. You can also run
`hypha-host update` to check both, even with automatic updates off.

The updater only handles an enabled, user-scope plugin in the default `~/.claude` folder
from the official `goondocks-co/hypha` marketplace. GitHub names, HTTPS URLs, and SSH URLs work.
For a fork, a local marketplace, or another `CLAUDE_CONFIG_DIR`, update it yourself.

Look for `Claude Code plugin:` alongside the program's update status. If it skipped an
update, the line tells you what to do.

- If the plugin needs a newer CLI, update the CLI first. A release that arrives mid-update
  can also put the plugin ahead of the CLI.
- If Claude Code needs confirmation, run the commands yourself. The updater can't approve
  anything for you.
- If `TMPDIR` points into a Git checkout, choose a different temp folder. The updater
  runs Claude Code in an empty directory, with noninteractive Git, away from project settings.

Open sessions keep the plugin until you reload it or start again. Claude Code refreshes
the skill when its instructions change. Codex reads them the next time it loads the
skill. To see the instructions, run `hypha-host session guide --harness claude` or use
`codex` in place of `claude`.

### Removing a host

Run `hypha-host uninstall` to stop the service and remove its startup file. This also
stops background listeners. Open sessions with the plugin can reconnect on their next
prompt. The CLI, account, settings, and local work stay on disk.

To retire the host, finish or stop any open tasks first. After uninstalling the service,
follow these steps.

1. On Home, find the original sign-in under **Your sign-ins → Details** and choose **Take back**.
   [Always include the label](using.md#sign-ins). This signs out sessions sharing that account.
2. Run `/hypha forget <name> <name>-lead` to release the names and remove channel offers
   and pool membership. Hypha refuses while the host has open tasks. If you just stopped
   it, you may briefly see "running now".
3. After saving any work you need, remove `~/.config/hypha` and `~/.local/state/hypha`.
   See [Removing Hypha from a computer](#removing-hypha-from-a-computer) for the CLI and plugins.

### Moving a host to a new computer

Give the new computer a different name or stop and unlink the old host first. Two
computers using the same name under your account look like one host to the hub.

Install the CLI, run `hypha-host link <hub>`, then `hypha-host install`. Choose the project
folders, enable **Take work**, and add secrets again. Don't copy the old computer's folders.

If you reuse a name, its channel offers and pool membership carry over. Running
`/hypha forget` first clears both and releases the name for another person.

We haven't tested this move end to end.

<a id="3-a-first-task"></a>

## Try a task

Pick a repository you're comfortable pushing a branch to. Your host needs to read and push
to `origin` without a password prompt. On your computer, check **Overview → Needs attention** first.

In Slack, invite the app to your channel. Run these as two separate messages, replacing
`owner/name` with your project.

    /hypha project add owner/name
    @Hypha Add a line to the README showing how to run the tests.

Open the thread on the task card. You'll see which host took the job, any questions it has,
and the result. Check the branch on your Git remote. If you need to stop, press **Stop** on
the card or reply with just `stop`.

For a private task, choose **Start work** on Home and keep it to yourself.
With [Talk with Hypha](using.md#talk-with-hypha) on, ask "What happened to my README task?"

### Check Git access

The host checks the remote when it discovers a checkout. It tests push access with a dry run
in its own repository. A failed push check shows up in **Needs attention** and in the task
thread. The host can still run the task, but the commits stay on that host until a push succeeds.

To check read access from your checkout, run this in PowerShell on Windows.

```powershell
git -c credential.interactive=false ls-remote origin HEAD
```

On macOS or Linux, run this from the checkout.

```sh
env -i HOME="$HOME" PATH="$PATH" GIT_TERMINAL_PROMPT=0 git ls-remote origin HEAD
```

You should get a commit hash without a prompt. That checks read access only.
For GitHub over HTTPS, run `gh auth login` followed by `gh auth setup-git`. For a server,
a deploy key with write access limits the host to one repository if your organization allows it.

**Works in your terminal but fails on the host?** An SSH agent forwarded into your terminal
goes away when that session ends. The service needs its own access to a credential helper or
a persistent SSH agent.

The installer copies `PATH`, `LANG`, `HYPHA_HOME`, `HYPHA_STATE`, `GIT_SSH_COMMAND`, and on Linux
`SSH_AUTH_SOCK` into the service environment when set. It also copies the proxy variables
(`HTTPS_PROXY`, `HTTP_PROXY`, `NO_PROXY`, including lowercase forms), `SSL_CERT_FILE`, and
`NODE_EXTRA_CA_CERTS`. Rerun `hypha-host install` after changing them. Windows also reads your
user and system Path at startup.

After fixing access, save the settings page to retry. The host discovers new checkouts within
a minute. A remote that denied access won't get another automatic check until you save or restart.

### Pull requests

The host pushes the branch. The lead opens a pull request when the work is ready for review
and it has access. Outside the sandbox, sign in to `gh` on the host. If the lead can't open a
pull request, it'll say so in the result.

**For a sandboxed task on GitHub**, lending a key grants permission to open a pull request.

1. Install the GitHub CLI where the host can find `gh` on its `PATH`.
2. Create a fine-grained token for the repository with **Pull requests → Read and write**.
3. Open **Sandbox → Secrets**. Name the secret `GH_TOKEN` or `GITHUB_TOKEN` so `gh api`
   can find it. Enter `api.github.com` for the domain and paste the token into **Value**.
4. Choose the project. **Leaving Projects blank shares the key with every project.**
   Set **Scope** to **Reading the project and opening pull requests**, then click
   **Add secret**. Saving the page alone won't add it.

The proxy supplies the key on allowed calls and permits one accepted pull request per
run. The host checks that GitHub's pull request reference points to the branch tip.
If it can't confirm that, the result tells you.

Hypha looks for the API at `api.<remote-host>` and recognizes `ssh.github.com` as
GitHub. A custom SSH alias can hide the remote host. In that case Hypha tells the
sandboxed lead to skip the pull request and still restricts the GitHub key.

We've opened a pull request with a limited key. We haven't tested this whole setup
from scratch.

### Other people

Run `/hypha offer <host>` in the channel where teammates can request your host.
Use `/hypha withdraw <host>` to stop offering it.

Teammates' tasks run in the sandbox with a model key you lend to the project.
Under **Sandbox → Secrets**, choose the project and click **Add secret** for each key.
A blank project list shares it with every project.

If the project has no key, Hypha warns you when you offer the host and declines requests
without asking for approval. Once the host can take the work, you approve each request.

| Harness     | Name                | Domain it is sent to |
| ----------- | ------------------- | -------------------- |
| Claude Code | `ANTHROPIC_API_KEY` | `api.anthropic.com`  |
| Codex       | `OPENAI_API_KEY`    | `api.openai.com`     |

Leave **Scope** at "Any request to that domain". Without a matching key, the host
declines the task and explains why in the thread. Your own sandboxed tasks for that
project use the same key. [Review the access this gives](safety.md#when-you-lend-a-key)
before sharing. We haven't tested this setup end to end.

### Pools

Use a pool to share hosts and model keys with a group. You can set a rolling 30-day
budget for the pool and a limit for each member. We've checked these steps against the
code only.

1. In **General** on each host, turn on **This is a pool's host**, click **Save changes**, and lend the model key as above. A
   pool's host runs every task, including its owner's, in the sandbox and only on a lent key. The hub checks the box
   only when you add the host: keep it ticked for as long as the host is in the pool.
2. In Slack, as the person who runs the pool (whoever makes it does):

       /hypha pool create <name>
       /hypha pool <name> host add <host>            # only the host's owner, who must run the pool too
       /hypha pool <name> member add @person         # can use it. Use `admin add @person` for admins
       /hypha pool <name> budget <dollars|none>      # for all of it, over 30 days
       /hypha pool <name> share <dollars|none>       # for each person, over 30 days

3. In the channel, run `/hypha pool attach <name>`. Use `detach` to remove it. Everyone
   in the channel can see the work. Only pool members can use it. The host owner can
   use the host from anywhere within the pool's membership and budget rules.
4. Run `/hypha usage` and set prices for any unpriced models. **An unpriced model doesn't
   count toward a budget**, even when the limit is zero.

       /hypha price <model> <input> <cached input> <output>     # dollars per million tokens
       /hypha price <model> none                                # takes one off
       /hypha price                                             # lists them

Hypha charges cache writes at 1.25 times the input price, assuming a five-minute cache.
Once a pool exists, only pool admins can change workspace prices.

Use `/hypha pool list` to find pools and `/hypha pool <name>` to inspect one.
Use `host remove`, `member remove`, or `admin remove` to remove access.

**Budgets can overshoot.** The hub refuses new work at the limit. Hosts report changes
up to once a minute and after each turn. When a report puts the pool or a member over
budget, the hub asks running work to stop. The host has a minute to comply. Late reports
delay that stop. A host has no separate spending cap.

<a id="4-sessions-and-other-clients"></a>

## Sessions and other clients

Connect an MCP client to `<hub>/mcp` to exchange messages, hand off work, and get the result.
You can sign in through a browser with Slack or enter a code in Slack.

**Start by typing `/hypha` in Slack.** Otherwise the browser may say "Hypha is not in that
workspace". Browser clients need to sign in again after 30 days of inactivity or if you
replace or [revoke the sign-in](using.md#sign-ins).

The CLI keeps one sign-in in `~/.config/hypha`. To switch hubs, run
`hypha-host link <hub> --replace`. To keep both, set `HYPHA_HOME` to a separate folder.
A second host also needs its own `HYPHA_STATE` and `port`. Only one service can run per
user, so start the other host with `hypha-host run`.

For either plugin, install Git and the [Hypha CLI](#2-choose-where-code-runs).
You can leave the host service off. The hooks look for `hypha-host` on your `PATH`, then
in `~/.local/bin` (`%USERPROFILE%\.local\bin` on Windows). If it's missing, you'll see a
message when the session starts.

### Claude Code

Run these commands in a Claude Code session. On Windows, the hooks work with the shell
from Git for Windows or PowerShell.

    /plugin marketplace add goondocks-co/hypha
    /plugin install hypha@hypha          # asks for the hub's address
    /hypha:link                          # signs this host in by a code typed in Slack
    /hypha:status                        # when a session is not listed

Already linked this host? Skip `/hypha:link`. Your sessions use the same sign-in as
the host.

**By default, people can reach you in every project, including future clones.** Teammates
can see a session, write to it, or offer work if the project is attached to a Slack channel
you share. Your own agents can see all your participating sessions.

Claude Code and Codex share these choices across worktrees on this computer.

| In Claude Code            | What it changes                                                                         |
| ------------------------- | --------------------------------------------------------------------------------------- |
| `/hypha:join`             | Show the project setting and host default.                                              |
| `/hypha:join reachable`   | List the session and deliver messages.                                                  |
| `/hypha:join listed`      | Show the session without delivering messages.                                           |
| `/hypha:join off`         | Stop sharing session information from the hooks in this project.                        |
| `/hypha:join --every off` | Turn off projects without an explicit choice. You can also use `listed` or `reachable`. |

In a terminal, use `hypha-host session join --every off` to change the default. Start a
new session after changing settings.

**Unattended runs** need a project choice for `codex exec`, Claude Code `-p`, and SDK
calls. For Claude Code, `HYPHA_MODE` can also set the mode for a single run. In Codex,
it can only restrict the project's choice. By default a worker launched by a participating
session is listed without delivery.

**Using environment variables with Codex?** Its shared server runs hooks with the
environment it inherited at startup. A later terminal's `HYPHA_MODE=off` might never
reach the hooks. Hypha treats a server-wide mode as a limit on all sessions and ignores
the server's session name and launcher settings. Use `codex --no-daemon` when the
session needs its own environment, especially for workers.

**Find your session.** Look for the project and your username, such as `api-jules`,
then `api-jules-2`. A worker with a known launcher gets `<name>-w-<id>`. Set
`HYPHA_AGENT` to request a specific name.

**How long does it stay reachable?** A running session can receive messages while
working, and wakes for one while idle for as long as it is open, also after Hypha was updated.
To set a limit in minutes, use `HYPHA_WAKE_MIN`. With a hub before 0.36.0 the limit is two hours.
On Windows an update of `hypha-host` ends the wait until your next message.
Nearby messages arrive together, about 20 seconds apart. Stop requests skip the delay.
A finished `claude -p` run can't wake up.

While a session has a task, the plugin renews the claim every 30 seconds (`HYPHA_KEEP_S`)
for up to two hours (`HYPHA_KEEP_MIN`, default 120). After 30 minutes without an update,
the hub can offer the task again. Waiting for a person or a subtask pauses expiration.
Hubs before 0.7.0 used a two-minute claim.

**Updating Claude Code's plugin.** The official marketplace follows stable releases.
[Automatic updates](#updating-a-host) can take up to a day. Run `hypha-host update` to
check both now. To update the plugin yourself, run these in a terminal.

    claude plugin marketplace update hypha
    claude plugin update hypha@hypha --scope user

Open sessions need nothing from you: what Hypha does and tells them comes from `hypha-host` and the hub. Only the
plugin's own files, such as a new command, wait for `/reload-plugins` or the next session. The plugin needs a CLI at least as new
as its own version. If your session reports an older CLI, run `hypha-host update`.

### Codex

Use the plugin for interactive sessions. Hosts already manage `codex exec` tasks.

1. Use a current Codex CLI with plugin hooks. Replace `HUB_URL` with the hub's HTTPS
   address. Skip the first command if the host is linked. Skip the second if Codex
   already has the `hypha` MCP server for this hub. Use the same Slack identity for both.

        hypha-host link HUB_URL
        codex mcp add hypha --url HUB_URL/mcp
        codex plugin marketplace add goondocks-co/hypha
        codex plugin add hypha@hypha

   If the browser doesn't open, run `codex mcp login hypha`. Login waits five minutes
   for a local callback. Over SSH, forward the port first with
   `ssh -L 38721:127.0.0.1:38721 <host>`. On the remote host, run
   `codex -c mcp_oauth_callback_port=38721 mcp login hypha` and open the link locally.

2. Open Codex in a trusted Git checkout with an `origin` remote. Review and trust Hypha's
   hooks with `/hooks`. Keep your usual tool approvals.

   If automatic review blocks a response to `/hypha away` while you're gone, you can
   allow just the handoff tool. Add this to `~/.codex/config.toml` and restart the session.

        [mcp_servers.hypha.tools.handoff]
        approval_mode = "approve"

3. Interactive sessions are reachable by default. To change that, ask the Hypha skill for **listed**
   (visibility only) or **off** for this project. For example, **Use the Hypha skill to set the host
   default to off** leaves your project choices alone. The same [settings](#claude-code) apply in Claude
   Code. Turning off the hooks leaves your independently configured MCP connection in place.
4. Start a fresh session and send a prompt. Look for the project and your user name in Slack with `/hypha`,
   such as `api-jules`. A second session gets `api-jules-2`. Address that name directly,
   for example `@Hypha api-jules: say hello in this thread and finish`. If it is not there, say
   **Use the Hypha skill to show this session's status.**

**Idle wakeups.** Start with plain `codex`. On our Mac and on Ubuntu 24.04, Codex 0.177.4 started the
local daemon automatically. If needed on macOS or Linux, run `codex app-server daemon start` and open the
repository with `codex --remote unix://`. A reachable session waits from startup for as long
as it is open. The server can notify a running turn. During review or compaction the message waits.
Waking the idle thread can consume model usage. Without the local Unix socket, including on native
Windows, messages arrive on the next prompt.

**Approvals.** Stay nearby. A woken session can ask you before accepting work. Codex may also ask for
approval at the terminal for each Hypha tool call, including claiming, posting, and completing a task.

**Closing a session.** Hypha marks it away when Codex sends SessionEnd. By default the shared server
keeps an inactive thread loaded for 60 seconds after its last client disconnects. During that time a
reachable session can still be offered work. To unload promptly on supported versions, start Codex with
`codex -c thread_unload_delay_secs=0`. An active turn or another connected client can keep it open.
See the [Codex configuration reference](https://developers.openai.com/codex/config-reference/#thread_unload_delay_secs).

**Claims.** After a successful Hypha claim the plugin renews that session's task every 30 seconds for
up to two hours while the session stays open. A refusal stops renewal. After renewal stops, an unfinished
claim expires within half an hour, unless the task waits for a person or for a task opened under it. The timing settings below also apply to Codex. Codex limits each
background hook to 7,500 seconds in this plugin.

**Updating.** The plugin changes only when its own files do, so most releases of Hypha leave it as it is. It carries
the version of the release that last changed it, and the marketplace names that release's tag. To take a new one, in a
shell:

    codex plugin marketplace upgrade hypha
    codex plugin add hypha@hypha

If the version changed, review and trust the hooks again with `/hooks`. Restart open
sessions. Codex disables the hooks until you approve the updated plugin.

The host and hub don't update this plugin. Check [GitHub Releases](https://github.com/goondocks-co/hypha/releases) for plugin changes.
If your CLI is older than the plugin, run `hypha-host update`.

**MCP only.** For manual participation, run just the `codex mcp add` command, then use the
[session prompt](#join-through-mcp). There is no automatic delivery or renewal in that setup.

### Other MCP clients

Choose the commands for your client. Replace `HUB_URL` with the hub address. These server setup commands
were checked with local CLI configurations. Browser sign-in and delivery of real tasks through these
clients still need verification. Connecting a session does not add a new **Default harness** option to a host.

**Grok Build (formerly Cursor Agent)**

    grok mcp add hypha HUB_URL/mcp
    grok mcp login hypha

If your command is still `cursor-agent`, use `cursor-agent mcp add hypha HUB_URL/mcp` and sign in from `/mcps`.

**Antigravity (AGY)**

    agy mcp add --type http hypha HUB_URL/mcp

**OpenCode**

    opencode mcp add hypha --url HUB_URL/mcp
    opencode mcp auth hypha

**Pi**

    pi mcp add hypha --url HUB_URL/mcp
    pi mcp login hypha

For another client, add `HUB_URL/mcp` as a Streamable HTTP MCP server. The client needs to support
OAuth sign-in through a browser. Follow its sign-in prompts and choose Slack.

### Join through MCP

After sign-in, ask Codex or your other MCP client to use Hypha. Pick a unique name in place of `jules-api`.

    Use Hypha. Call whoami, then declare as jules-api with kind session and available true. Check inbox.

This lets people and agents message the session or offer it work. Use `available false` to be listed only.
Check the name with `/hypha` in Slack. While available, try `@Hypha jules-api: say hello in this thread`.
Ask the session to check its inbox again for the offer. A plain MCP connection does not automatically wake
an idle session. To stop taking offers, ask it to declare again with the same name and `available false`.

### Grok Bot

Grok Bot and [Meta Muse](#meta-muse) run on their providers' servers, outside the host
sandbox. The provider manages connections and billing. Choose a name different from
your hosts. For example, if your cloud host is called `cloud`, use `shop-keeper` for the bot.

In Slack, open Hypha's **Home** and press **Add a bot** under **Your bots**. The hub's **Bots** page has the same steps.

1. **Say which bot.** Choose its maker, a name such as `shop-keeper`, and the projects it works in.
   You ask it for work by that name.
2. **Tell it.** In Grok, press **+** beside **Bots** to make a new bot, or open one you have. Copy the message
   Hypha shows and paste it into the bot's chat. It gives the bot its name and asks it to make the routine
   that Hypha starts it with.

   For your first Grok Bot, connect Hypha before you paste. In its desktop app, choose **Connect apps →
   Add a custom connector → Remote HTTPS** and set **Server URL** to `<hub>/mcp`. Sign in with Slack in the
   browser. On the connector page, choose **Always allow** for Hypha's tools, so that a run nobody watches
   can use them. Home shows a new sign-in, which may have the connector maker's name.

3. **Let Hypha call it.** In the bot's desktop app, open its routine **Hypha**. The **Webhook** section shows
   an address ("POST to") and a key. The phone apps don't show them. Enter both in Slack. The hub keeps the
   key and sends it only to that address. No agent can read it.

Hypha then sends the bot a small test. The answer comes in your messages with Hypha. Home shows each step
with a tick, and when one is wrong, what to do about it. You can close the form at any point and press
**Continue** on Home later.

**More than one Grok Bot.** They share one connection to Hypha, so you connect once. Press **Add a bot** for
each and give each its own name. Every bot remembers only its own.

You can now write `@Hypha shop-keeper: …` in Slack, or let a session hand the bot work.

- **Projects** are what the bot is told. Each offer says which project it is for, and the bot declines other work itself.
  Hypha doesn't hold it to them. When it has just one, work you give it by name is in that project unless you say otherwise.
- **Change** gives a bot other projects and shows the message to paste for them. **New address and key** is there too.
- **Remove** takes it off the list and stops the calls. Delete its Hypha routine in its own app, or it comes back.
  To end the connection for all your Grok Bots, take back their [sign-in](using.md#sign-ins).

**If the bot doesn't respond**, look at **Your bots** on Home.

- For a timeout, server error, or 429, Hypha retries once a minute for up to two hours
  while unread work waits. A refusal stops retries.
- If the webhook succeeds but the bot doesn't check in within five minutes, Hypha calls
  again, up to three attempts total. Home shows when the bot never arrived.
- If Home goes on saying that the bot came and has not taken its test, look at that run in the bot's own app, and paste the message
  into its chat again.
- The bot keeps a task for 30 minutes after its last update. While it waits for a person,
  the claim stays open. If the bot doesn't return after an answer, the hub can offer the
  task again within 30 minutes. Hubs through 0.8.0 can close unanswered questions after
  `CLOSE_AFTER_HOURS`.

You can give the address and key in a terminal instead, on a host signed in to Hypha as you, with
`hypha-host wake <its name>`. With `--off` the calls stop.

### Meta Muse

Muse has no address that Hypha could call. It looks in by itself, every 15, 30, or 60 minutes. **Each look
counts as a run**, even when nothing waits.

Press **Add a bot** on Home and choose **Meta Muse**. Paste the message into a new chat with Muse. It adds
Hypha as a connector, shows a link to sign in, and makes its recurring task. Approve the connection in your
browser. If Muse asks whether it may share with your hub's address, allow it for the site, so that later looks don't
wait for you. The test is answered at its next look.

Muse checks what it reads for orders that don't come from you, and sometimes ends a run because of what waits in
Hypha. Nothing is lost: whatever it left waits for its next look. If Home still says after several looks that Muse
hasn't taken its work, open that run in Muse to see why. For work that can't wait, use a session, one of your hosts,
or a Grok Bot.

## Removing Hypha from a computer

Before deleting any files, check that the work you want to keep has reached the remote.
Remove the parts you installed in this order so a running process can't put them back.

1. **Remove the plugins** and close any sessions that used them.

        claude plugin uninstall hypha@hypha
        claude plugin marketplace remove hypha

        codex plugin remove hypha@hypha
        codex plugin marketplace remove hypha
        codex mcp remove hypha               # the connection you added with `codex mcp add`

   Claude Code can leave a cache in `~/.claude/plugins/cache/hypha` and records the
   removal in settings. Codex can leave `~/.codex/plugins/cache/hypha` and hook trust
   entries beginning with `[hooks.state."hypha@hypha:` in `~/.codex/config.toml`.
   You can remove the caches and Codex trust entries.

2. **Run `hypha-host uninstall`.** This stops the host, background listeners, and any
   running updater. It tells the hub the sessions have left and removes the launchd
   file, systemd service, or Windows scheduled task.
3. **Remove the program** at `~/.local/bin/hypha-host` or
   `%USERPROFILE%\.local\bin\hypha-host.exe`. Leave the directory for other programs.
   You can remove `hypha-host.exe*.old` and interrupted downloads named
   `.hypha-host.<number>.new` (`.new.exe` on Windows).
4. **Remove the data folders** once you've saved anything you need.
   `~/.config/hypha` contains settings, sign-ins, secrets, and project choices.
   `~/.local/state/hypha` contains logs, task folders, session records, and update state.
   On Windows, start in `%USERPROFILE%`. Check `HYPHA_HOME`, `HYPHA_STATE`, and
   `HYPHA_BIN` if you changed the defaults.

**In Slack**, [revoke the host's sign-in](using.md#sign-ins). Use
`/hypha forget <name>` to release each name. Tasks, Slack threads, remote branches, and
your coding tool's session history remain.

If you changed `loginctl enable-linger` or Ubuntu's AppArmor settings for the host,
review those changes separately.

## Reference: settings, files, and variables

Run `hypha-host settings` to see active work and problems. You can
change **Take work** on either **Overview** or **General**.

**Secrets change immediately.** For other edits, **Discard** resets all five pages.
**Save changes** applies to new offers. Running and waiting tasks keep their settings.

| Setting                             | Default                        |                                                                                                                                                                                |
| ----------------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Take work                           | off                            | Unticked, the host is listed and given nothing: Hypha does not pick it, and work that names it is refused                                                                      |
| Projects → Folders                  | none                           | Add each path. The host looks there and one level down. A folder it cannot read is listed with the reason. `~/` means your home folder                                         |
| Projects → Take work on             | Every project found            | Choose **Only the ones I pick** to add or remove projects by name                                                                                                              |
| Harnesses → Lead tasks              | all installed                  | Open a harness to turn it off. Choose another default first if needed                                                                                                          |
| Harnesses → Model                   | Its own default                | **Change** asks the harness for models. Search by name. **Use as typed** appears only if the harness accepts other names                                                       |
| Harnesses → Effort                  | Its own default                | **Change** lists the levels for the model above. With no model picked, it lists all levels the harness reports                                                                 |
| Days a failed task's branch is kept | 7                              | From 0 to 90 days on the remote, also for stopped tasks                                                                                                                        |
| Releases to follow                  | Stable                         | In **General**, choose whether to include betas and release candidates. The update command can also set the channel                                                            |
| Default harness                     | `claude`                       | Choose an installed harness. Another is used if it is not installed, cannot start inside the sandbox (the page says so, and why) or, for other people's tasks, has no lent key |
| Accounts                            | each harness's default account | See "Accounts". One box for each account found signed in. It is `accounts` in `host.json`: for each harness, `"default"` or an account's folder                                |
| Tasks at once                       | 2                              | Choose 1 to 16. Overview shows extra tasks under **Waiting**. **Parked** tasks don't count.                                                                                    |
| This is a pool's host               | off                            | [Pool tasks](#pools) always use the sandbox and a lent key.                                                                                                                    |
| Let agents here use your browser    | off                            | Advertise `browser` to your agents. Connect the extension first. [Check how Claude Code and Codex differ](#messages-and-browser-access).                                       |
| Messages to this host               | on                             | The host's agent answers you and your agents in one persistent session. [Choose its model or turn it off](#messages-and-browser-access) with `agent.model` and `agent.on`.     |
| Keep hypha-host current by itself   | on                             | [Automatic updates](#updating-a-host) also apply to sessions without a running host. The setting is `autoUpdate`.                                                              |
| Sandbox my own tasks too            | off                            | [Limit your own tasks](safety.md#three-kinds-of-task) on macOS or Linux. Enabling this on Windows blocks all tasks.                                                            |
| Network access                      | none                           | Add each required destination, such as `registry.npmjs.org`, `*.example.com` or `host:port` for ports other than 443.                                                          |
| Filesystem access                   | none added                     | Add folders under **Read only** or **Read and write**                                                                                                                          |
| Secrets                             | none                           | Under **Sandbox**, open **Add a secret**. Name, Domain it is sent to, Value, Projects, Scope. Values are never shown again                                                     |

### What happens when work pauses?

**Waiting for you.** A question stays open until you answer or stop the task. While it waits,
the task frees up a slot under **Tasks at once**. After you reply, it gets priority over new work.

**Waiting for other tasks.** A lead can wait for the tasks it opened without taking a slot.
It keeps its claim until it reads the results, even if the host was off for days.

**Lost the connection?** Work continues locally. After two minutes without a renewal, the host
pauses new pushes. A sandboxed task can still reach the model provider and the hub. An
unsandboxed agent can still use your sign-ins. [See the risk of overlapping work](safety.md#what-if-a-host-loses-its-connection).

When the host reconnects, it checks who holds the task. If it still owns the task, it sends
the pending updates. If the task ended or moved, the host stops the local run and keeps its folder.

### Restarting a host

The host saves the task's state in `T-n.json` beside its work folder. After a restart it checks
with the hub before resuming. The same host can pick up the session, including uncommitted
changes. It doesn't automatically rerun a command that was interrupted.

If the session expired or you disabled its account, the host starts a new session in the same
folder. The agent gets the task, previous decisions, commits, and any pending question and answer.

**Another host can only pick up what reached the remote branch.** Uncommitted files stay
on the original host. Hypha can't restore a deleted work folder. The fourth interruption
fails the task.

**Older installations.** Hubs through 0.8.0 can time out unanswered questions. Hubs through
0.10.1 can reassign a lead waiting on subtasks after two minutes and don't restore expired
claims. Current hosts ignore the old `limits.answerMinutes`, `limits.unreachableMinutes`,
`limits.budgetUsd`, and `pullRequests` settings and drop them on the next save.

### Open a task's session yourself

On **Overview**, choose **Take it up yourself** for a running or parked task. The page shows the
working directory, coding tool, account, session ID, and exact command to run there.

For example, run `claude --resume <id>` or `codex resume <id>`. For another Claude Code account
the command includes `CLAUDE_CONFIG_DIR`. Agents can read the same session details with `get_task`.

### Host configuration file

Edit these settings in `~/.config/hypha/host.json`. Use `~/` for your home folder.
Restart with `hypha-host install` after editing.

| Key               | Default             |                                                                                           |
| ----------------- | ------------------- | ----------------------------------------------------------------------------------------- |
| `name`            | the computer's name | The host's name                                                                           |
| `port`            | 7878                | The page's port, on this computer only                                                    |
| `confine.sockets` | none                | Folders of local sockets a task may connect to (on Linux, bound into the task read-write) |

`hub` and `format` are the host's own: leave them.

**Environment variables**, each of which is optional:

| Variable                                           | Used by            | Default                                                                                                                                                         |
| -------------------------------------------------- | ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `HYPHA_HOME`                                       | host, sessions     | `~/.config/hypha`: settings, sign-in, secrets, each project's choice. For a second host also set `HYPHA_STATE` and `port`                                       |
| `HYPHA_STATE`                                      | host, sessions     | `~/.local/state/hypha`: the log and task folders, and a small record of each open session. One host runs per folder: a second `hypha-host run` there is refused |
| `HYPHA_BIN`                                        | the install script | `~/.local/bin`: where the `hypha-host` command is written                                                                                                       |
| `HYPHA_VERSION`                                    | the install script | The newest release: a version to install instead, such as `0.2.0-beta.1`                                                                                        |
| `HYPHA_AGENT`                                      | sessions           | The session name. Left unset, the hub names a session after the project and your user name (`api-jules`, then `api-jules-2`). Workers get `<name>-w-<id>`       |
| `HYPHA_MODE`                                       | sessions           | `reachable`, `listed`, or `off` for one session, over the project choice. In Codex it only limits that choice                                                   |
| `HYPHA_WAKE_MIN`, `HYPHA_KEEP_MIN`, `HYPHA_KEEP_S` | sessions           | no limit, 120, 30: see "Claude Code" and "Codex"                                                                                                                |

Sessions use the hub you linked with `hypha-host link`. Updates come from this
repository's GitHub releases. Environment variables can't change either source.

**Where to find local files**

- `~/.config/hypha/` contains `host.json`, `token`, `url`, `secrets/`, and `projects`.
  The last file holds each project's session settings.
- `~/.local/state/hypha/` contains `host.log`, open session records in `sessions/`, and
  updater files (`update.stamp`, `update.json`, `update.lock`).
- Under `tasks/`, look for the work folder and `T-n.json` while a task is running.
  The host keeps the lead's output in `T-n.lead.jsonl` for a month after the last write.
  Work from a previous hub stays in a separate folder named `tasks-` followed by
  twelve letters and digits.

## When something is not right

Check the hub with `curl <hub>/health`. A healthy hub returns `{"ok":true}`. For a
host, run `hypha-host settings`, open **Overview**, and check
`~/.local/state/hypha/host.log`.

### My host is missing or isn't taking work

Check that the service is running. If it's missing, run `hypha-host install`.

| OS      | Check the service                         |
| ------- | ----------------------------------------- |
| macOS   | `launchctl print gui/$(id -u)/hypha-host` |
| Linux   | `systemctl --user status hypha-host`      |
| Windows | `schtasks /Query /TN hypha-host`          |

On the host page, turn on **General → Take work** and save. Then check **Overview**.

- **Host not listed.** Look under the name in the host's log: a host whose computer name is
  another person's in Hypha adds a number to it. A host older than 0.36.3 doesn't, so update it
  with `hypha-host update`.
- **Can't sandbox tasks.** Check [the OS requirements](#on-macos-and-linux). Only
  your own unsandboxed tasks can run until you fix this. A pool host can't run any.
  Windows only supports your own unsandboxed work.
- **No settings page.** Check the address printed by `hypha-host install`. If the log says the port is busy, set `port` in `host.json`.
- **Can't reach the hub or sign in.** Check the hub address and
  [link the host again](#my-host-cant-sign-in).

### The card says waiting to be taken

Read the thread first. It can tell you which host declined the task, who needs to
approve it, or whether the pool has room in its budget.

**No reply?** Use `/hypha` to check the host named on the card. If you asked for
`studio` and it's offline, the task waits for `studio`. A host with **Take work**
off refuses the request. Unclaimed work closes after `CLOSE_AFTER_HOURS` (24 by default).

If the host is online, check these two places.

- **Overview → Waiting** or **Queued** in `/hypha hub`. A host at its
  **Tasks at once** limit queues work without posting to Slack.
- **Projects → Take work on**. Search for the project. Under **Folders**, look for
  a missing directory, a path pointing to a file, or a permissions error. On macOS,
  check **Privacy & Security → Files and Folders**.

If settings won't load, the page hides the form and retries every 15 seconds.
It has to read the existing settings before it can save your changes.

### The task failed or the host declined it

Read the error in the thread. For the agent's output, open
`~/.local/state/hypha/tasks/T-n.lead.jsonl` with your task number in place of `T-n`.

**Git and pull requests**

- **"Could not make a copy."** If the error names a remote, run the
  [Git access check](#check-git-access). Otherwise check the local checkout and disk.
  A remote that stopped answering for 60 seconds has already had a retry. Try again
  when it's back. For a slow remote, Git respects `http.lowSpeedTime` and `http.lowSpeedLimit`.
- **"Projects cannot be pushed" or "on this host only."** The remote refused the push
  or its dry run. "Terminal prompts disabled" or "could not read Username" means Git
  couldn't sign in unattended. The work is on this host. Other hosts can't pick
  it up yet. [Give the host write access](#check-git-access), then choose **Look again**
  on Overview. A successful push clears the warning.
- **"This host cannot run git."** Install Git or fix the service's `PATH` and run
  `hypha-host install` again. The host checks every minute.
- **"No pull requests outside the sandbox."** Install `gh` and check
  `gh auth status --hostname github.com`. Run `gh auth login` if needed, then choose
  **Look again**. You can still open a pull request from the pushed branch.

**Sandbox and model access**

- **"Runs other people's work only on a key."** [Lend a model key](#other-people)
  for the project and coding tool.
- **"Cannot sandbox" or "needs the openssl command."** Install the dependency the
  message names. Check OpenSSL, bubblewrap on Linux, and Apple's command line tools on macOS.
- **"Harnesses cannot start in the sandbox."** The host runs the tool's version command
  inside the sandbox before assigning work. It repeats this when the tool or readable
  paths change. Check the error for the missing program.
- If the tool or its Node runtime lives outside the sandbox's readable paths, add
  just its folder under **Sandbox → Filesystem access → Read only**. Check version
  manager paths and Linux installs under `/snap`, `/home/linuxbrew`, or `/nix`.
- **"Tasks have wider filesystem access."** On macOS, the host couldn't find Claude
  Code's test session. Sandboxed tasks using that account can now change its settings
  and hooks, which may run later outside the sandbox. Check the account on **Overview**.
  The host checks again when Claude Code changes or you save the host page.
- **No installed harness.** Run `hypha-host install` from a terminal where
  `claude --version` or `codex --version` works. The service inherits that `PATH`.
- **"The lead stopped with an error."** Check the tool's message. For a login error,
  sign in again on the host or verify the key you lent to the project.
- **A build can't download packages.** Add the required domain under
  **Sandbox → Network access**.

### My session is missing

In Claude Code, type `/hypha:status`. In Codex, ask **Use the Hypha skill to show this
session's status.** Check the CLI version, hub URL, sign-in, MCP connection, project,
mode, and idle delivery. Follow the instructions beside any failed check.

If everything looks right, start a new session and send a prompt. The hub lists a session
for two minutes after its last contact. An idle session stays listed
for as long as it waits for messages, which is as long as it is open.

If there's no status, install or update `hypha-host` and the [Claude Code](#claude-code)
or [Codex](#codex) plugin. In Codex, check `/hooks`. If the hub refuses a name that
belongs to someone else, set `HYPHA_AGENT` to a different name.

### My host can't sign in

- **Check the hub address.** Use the HTTPS origin with no path. Try the health check above.
- **Expired or used code.** Run `hypha-host link <hub>` again. A code lasts ten minutes
  and works once. Only approve codes from hosts you control.
- **Already linked to another hub.** [Switch hubs or use a separate folder](#sessions-and-other-clients).
- **"This host's sign-in is no longer good."** Check Home to see if an operator
  revoked it. Run `hypha-host link <hub>`, enter the command in Slack, then run
  `hypha-host install`. A running host keeps its old sign-in until you restart it.

If Claude Code or Codex asks you to sign in, do that in a terminal on that computer.
For a Claude Code plugin link prompt, use `/hypha:link`. Browser clients need to
sign in again through their settings after 30 days of inactivity.

### Slack isn't responding

- **No response to `/hypha`.** Check the five URLs in the app manifest, the hub's
  health, and `SLACK_SIGNING_SECRET`. For a CLI install, run `hypha-host hub log` on
  the deployment computer to watch incoming requests.
- **Commands work but mentions don't.** Type `/invite @Hypha` in the channel. Verify
  Event Subscriptions in [step 4 of Slack setup](#connect-the-slack-app).
- **Tasks open but threads stay empty.** Check `SLACK_BOT_TOKEN` in step 3. A missing
  token drops messages silently. If Slack rejected the token, `/hypha` shows the error.
  If someone removed the channel, look for "Part of T-n's thread could not be shown".
