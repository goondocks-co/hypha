# Setting Hypha up

**New workspace?** [Install the hub and Slack app](#1-the-hub-once-per-slack-workspace) once.
If your workspace already has Hypha, type `/hypha` in Slack. Ask whoever installed it for the hub
address if you’re connecting a tool or machine.

| What you want to do | Where to start |
|---|---|
| Ask what’s waiting or set a routine | [Turn on Talk with Hypha](#talk-with-hypha) in Slack |
| Run a coding task on a machine you control | [Install a host](#2-a-host-once-per-machine-that-takes-work), then [try a task](#3-a-first-task) |
| Reach a session you already have open | Connect [Claude Code](#claude-code), [Codex](#codex) or [another MCP client](#other-mcp-clients) |
| Send tasks to a bot running on its provider’s machines | [Connect Grok Bot](#grok-bot) |

You can talk to Hypha or connect a session without running a host service. To have Hypha’s own agent
start coding work for you, link a machine and enable the project there.

The steps come from what the people who built Hypha ran on their own macOS, Linux and Windows machines. On 27
December 2026 one of them also followed the guide from a clean start for the hub, the Slack app, a host, a first
task and a Codex session, and then for removing them all: a new Worker, a new Slack app and a new user on Ubuntu 26.04,
with release 0.23.1. What fell short then is corrected here. Nobody new to Hypha has followed it yet. "Not run" means checked against the code and the
platform's documentation only.

## Words used here

- **Hub**: the program in Cloudflare that holds the tasks and talks to Slack. Its address is `<hub>`
  (such as `https://hypha-hub.you.workers.dev`) and its domain name, without `https://`, is `<hub-domain>`.
- **Hypha’s agent** answers your direct messages in Slack when you turn it on. It uses a model in the
  hub’s Cloudflare account. It can start tasks and ask your machines questions.
- **A machine’s agent** answers messages addressed to that machine. It runs on the machine using
  your default coding tool. See [messages and browser access](#messages-and-browser-access).
- **Host**: a machine that takes work, running the `hypha-host` command. It is called by a name, such as
  `studio`.
- **Lead**: the agent a host starts for one task: Claude Code or Codex, or for your own work OpenCode,
  Antigravity, Kiro, Grok Build or Pi ("Other harnesses" in part 2). It is listed in Hypha as
  `<host name>-lead` (cut to 40 characters).
- **Task** and **T-n**: one piece of work. `T-12` is its number, shown at the top of its card in Slack.
- **Project**: a git checkout on a host, named `owner/name`.
- **Lease**: how a host holds a task. It lasts two minutes and the host renews it every 30 seconds. A host that
  goes away stops renewing, and when the lease runs out the task is offered again, up to three times. A host
  that is back first goes on with its task at once, and so does one whose lease ran out while nobody else was
  given the task. Work Hypha placed may go to another host; work that named a host stays with it.
- **Pool**: shared hosts on shared keys, with a budget and a list of who may use them.

## What you need

**For a new workspace**

- **Cloudflare**: an account. The hub uses SQLite-backed Durable Objects and one KV namespace. Cloudflare
  offers both on its free Workers plan at the time of writing; check its current limits. The hub has not
  been run on a particular plan here.
- **Slack**: a workspace where you may add an app. Slack's free plan allows 10 apps; the hub has not been
  run on a free workspace here.

**For machines that take work**

- **A machine for each host**: macOS, Linux or Windows, on an Intel or Arm processor. A Windows host does
  not sandbox tasks, so it takes only its owner's own work: see "On Windows" in part 2.
- **A coding tool** such as Claude Code or Codex, installed and signed in. For your own tasks outside
  the sandbox you can also use [five other harnesses](#other-harnesses).
- **A model API key** from the provider, required for work that is not the owner's own: other people's tasks
  and pools run on a key the host lends, never on the owner's sign-in. A sandboxed task of your own uses
  a lent key if one is available for that harness and project. The provider bills the key's owner.
  The host owner can turn on **Sandbox my own tasks too**. A sandboxed
  task that uses the owner's sign-in reads all of the
  harness's own folders, and writes all of `~/.codex` with Codex; with Claude Code on macOS only its own
  sessions and the sign-in file in `~/.claude`, and all of `~/.claude` on Linux ([safety.md](safety.md) says
  more).

Before you let anyone else's work run on a host, read [safety.md](safety.md).

## 1. The hub, once per Slack workspace

The hub is a Cloudflare Worker in your own Cloudflare account. One hub serves one Slack workspace.
Work on a given repository from one workspace only. Task branches use the task number (`hypha/t-12`),
so two hubs would use the same names. Each Worker holds one Slack app’s secrets. A second workspace
needs its own hub.

### Install from a configuration file

Use the same commands to create a hub or configure one you already run. You need Git,
[Node.js](https://nodejs.org) 22.19 or newer with npm, and permission to deploy in your Cloudflare
account. A new installation also needs permission to create a Worker and its storage. You can run
the installer without a host, a fork or a Workers Builds connection.

    git clone --depth 1 --branch v0.25.2 https://github.com/goondocks-co/hypha.git
    cd hypha/deploy/hub
    npm ci
    npx wrangler login

The last line opens a browser on the same machine. On a machine without one, or over SSH, use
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

    { "name": "hypha-hub", "automatic": true, "minimumRelease": "0.25.2" }

    npm run plan -- hub.json
    npm run apply -- hub.json
    npm run plan -- hub.json

Check the first plan before applying. If you expected an existing hub and see **Create**, stop and check
the account and name. The installer reads Cloudflare again at apply time. Avoid concurrent deployments.
Expect **Unchanged** on the second plan. If the Worker has no update token yet, it reports notices only.

- A new hub gets the latest stable signed release, its own OAuth storage, two Durable Object classes
  and the daily schedule. Open the Worker's HTTPS address in Cloudflare and append `/setup`.
  Install the Slack app with the first manifest. Enter the four secrets in Cloudflare, then save
  the full manifest in Slack to enable Events. Check the signed challenge receipt and continue to part 2.
- On an existing hub, the installer manages `HYPHA_ACCOUNT_ID`, `HYPHA_WORKER_NAME` and
  `AUTO_UPDATE`. Settings changes redeploy the signed bundle for the installed release and
  retain the serving storage, Slack configuration and other bindings. Leave the existing Slack app in place.
- `minimumRelease` is optional. Use the example above to upgrade a hub from 0.16.0 or later. If the installed
  version is lower, the installer requires a signed rollback review for that exact upgrade.
  It leaves newer versions in place. Omit this field for settings-only changes on existing hubs.
  For older, unstamped or incompatible hubs, follow the manual update instructions below first.

### Install from a browser

[Deploy to Cloudflare](https://deploy.workers.cloudflare.com/?url=https://github.com/goondocks-co/hypha/tree/main/deploy/hub)
can also bootstrap a new Worker through Workers Builds. Use Node.js 22.19 or later and
`npm run deploy`. Finish Slack setup at `/setup`. For the per-Worker updater use the configuration
file above. Check the permissions Cloudflare requests before connecting a build repository.

### Install from the command line

Use **`hypha-host` 0.25.2 or newer** for Talk with Hypha. The program carries the hub it deploys.
You also need [Node.js](https://nodejs.org) 22.19 or newer with npm for Wrangler, Cloudflare's deployment tool.

Install the program on the machine you will deploy from, with the install line of part 2
([macOS and Linux](#on-macos-and-linux), [Windows](#on-windows)). That line only puts the program on the
machine; the machine need not take work. Then:

    hypha-host hub login       # opens a browser to sign in to Cloudflare
    hypha-host hub install

`hub install` says what it is about to do and waits for your yes:

- The first time, it installs Wrangler with npm into a folder of Hypha's own
  (`~/.local/state/hypha/tools`): the one version this release's hub was built with. It uses no Wrangler
  that is already on the machine and installs nothing anywhere else. npm and Wrangler keep what they
  always keep in folders of their own: npm its cache, Wrangler its log and your Cloudflare sign-in.
- When your sign-in reaches more than one Cloudflare account it lists them and asks which. `--account <id>`
  names it instead.
- It names the Worker it will create, `hypha-hub` unless `--name <worker>` gives another, and deploys it with
  its Durable Objects and one KV namespace.

`hub login` can be left out if `CLOUDFLARE_API_TOKEN` holds an API token for your account. `--domain <host>`
serves the hub from a domain of yours that Cloudflare manages, in place of the Worker's own address. Not run:
the API token and `--domain`.

It ends with the hub's address, such as `https://hypha-hub.you.workers.dev`. That is `<hub>` below.
`<hub>/health` answers `{"ok":true,"release":"…"}` when the Worker is up, with the release it runs.

On the machine, the command keeps one small file, `~/.config/hypha/hub.json`, readable only by you: the
account's ID, the Worker's name, its address and what was last deployed. It holds no secret. Run manual
updates from the machine that has that file. On any other machine, `hypha-host hub install` with the same
account and name finds the Worker and takes it over: it deploys over it, and the hub's data, settings and
secrets stay. A hub that was deployed from a checkout of this repository is taken over the same way. No command
here puts an older hub over a newer one: when the hub runs a newer release than the program, it says so and
stops (`--force` deploys all the same).

Then the Slack app. The order matters: Slack shows the app's secrets only once the app exists, and the hub
answers Slack's check of the Events address only once it has the app's signing secret. So the app is made
without its events first, and gets them once the hub has the secrets.

1. `hypha-host hub manifest --first` prints the app's manifest with your hub's address in it and without its
   events. Copy what it prints (on macOS, `hypha-host hub manifest --first | pbcopy`).
2. https://api.slack.com/apps → Create New App → Paste a manifest. Paste the copy over the sample, choose
   your workspace under it, Next, then Create and Install. Slack makes the app and installs it to the
   workspace in that one step. Go to App Settings.
3. `hypha-host hub secrets` asks for four of the app's values, one at a time. Nothing you paste is shown, and
   the four go to Cloudflare together, not through a command line:

   - `SLACK_SIGNING_SECRET`: Basic Information → App Credentials → Signing Secret
   - `SLACK_CLIENT_ID`: Basic Information → App Credentials → Client ID
   - `SLACK_CLIENT_SECRET`: Basic Information → App Credentials → Client Secret
   - `SLACK_BOT_TOKEN`: Install App → Bot User OAuth Token

   If Install App shows no token, the app is not installed yet: press Install to Workspace there first. Run
   again, it asks only for the ones the hub does not have; `--all` asks for all four.
4. Give the app its events. `hypha-host hub manifest` prints the whole manifest. In the app's settings, App
   Manifest (under Features): paste it over what is there and press Save Changes. When Slack then says that the
   events address isn't verified, press **Click here to verify** beside it: Slack asks the hub at `/slack/events`
   to answer a challenge, and the hub does now that it has the signing secret. The warning goes away. If it
   stays, check that step 3 ran, then press it again.
5. In Slack, invite the app to a channel: `/invite @Hypha`.

<a id="add-hand-to-hypha"></a>
**An app from before 0.23.0** does not have **Hand to Hypha** in the menu of messages, under **Connect to apps**. Once the hub runs 0.23.0, do step 4
again: paste what `hypha-host hub manifest` prints over what is there and save. It asks for no new permission. If you
gave the app or its command another name, change that in what you paste first.

`/hypha` with nothing after it opens a menu that says nobody is connected yet. The hub is up. Without
`SLACK_BOT_TOKEN` the hub answers commands, but what it would have shown in threads is dropped, and is not
shown later when you set the token.

Optional settings. `hypha-host hub set` shows them; `hypha-host hub set RETAIN_DAYS 30` changes one. The
Worker itself keeps them, through every later deploy. Changing one of these deploys the hub again, at
this program's release, and the command says so first when that also moves the hub to a newer release:

- `CLOSE_AFTER_HOURS`: how long a task may wait for someone to take it or approve it before the hub
  closes it. 24 unless set; 1 to 720. It is for tasks nobody holds. A task that an agent holds and that
  has asked a person a question is not closed by it: it waits until it is answered, or a person stops it.
- `RETAIN_DAYS` sets how long the hub keeps a finished task and its events and inbox items after the
  task's last change. The default is 90 days; 1 to 720. The hub keeps usage for this long or 30 days,
  whichever is longer. The hub clears its own records and the messages stay in Slack.
- `SLASH_COMMAND`: the command's name when it is not `/hypha`. A second app in a workspace that already has one
  needs a command of its own. Set this before you make the app, and take both manifests from `<hub>/setup`:
  they have the command in them (`hypha-host hub manifest` always prints `/hypha`). Without `hypha-host`, add
  it to the Worker in Cloudflare under Settings → Variables and secrets → Add variable, with Secret off. Give the
  second app another name in Slack too, so that people can tell them apart.
- `AGENT_MODEL`: the model behind [Talk with Hypha](using.md#talk-with-hypha), which each person turns on for themselves.
  DeepSeek V4.1 Flash unless set: any text model on [Workers AI](https://developers.cloudflare.com/workers-ai/models/) that can call
  tools, by its full name (`@cf/…`), or `off` so that nobody can turn it on. It is billed to the hub's Cloudflare
  account. In a trial, twenty requests cost about half a cent.

**Operators.** Each person takes back their own sign-ins. For the times they cannot (they have left, or the
machine is lost and they are away), name one or two people who can do it for them:

    hypha-host hub set OPERATORS "U012AB3CD, U045EF6GH"      # Slack member IDs, separated by commas or spaces

A member ID is in a person's Slack profile, under the three dots: Copy member ID. An operator types
`/hypha unlink @person`, which takes back every sign-in of that person's (`/hypha unlink @person <label>`
only the ones with that label), and can do nothing else: no reading anyone's work, no settings. The person's Home tab says who did it, and the hub keeps a line of it.
It keeps nobody out: someone still in the workspace can sign in again, so a person who should not come back
is removed from the Slack workspace, which is where Hypha learns who anyone is. Until the setting names
someone, nobody can take back another person's sign-ins. The hub keeps it the way it keeps the app's
secrets, so setting it deploys nothing. `hypha-host hub set OPERATORS none` names nobody again. A hub that
serves more than one workspace writes `T….U…`, the workspace's ID before the member's.

### Talk with Hypha

1. In Slack, open **Hypha → Home**. Under **Talk with Hypha**, press **Turn on**. Each person chooses
   for themselves. The model shown there runs on Workers AI at the hub owner’s expense.
2. Under **Messages**, ask “Which machines of mine are here?” You can ask this before linking one.
3. Try “Every weekday at 8:30, tell me what needs an answer.” Ask “What routines do I have?” to check
   the schedule. [Using Hypha in Slack](using.md#talk-with-hypha) explains how to change it or clear the conversation.

**No switch on Home?** Ask whoever runs the hub to check `AGENT_MODEL`. Setting it to `off` disables
Talk with Hypha for the workspace. If the model is enabled, check how the hub was deployed.

- **Command-line install or update with 0.25.0 or 0.25.1.** Both commands left out the connection to
  Workers AI. On the deployment machine, run `hypha-host update`, check that `hypha-host --version`
  shows 0.25.2 or newer, then run `hypha-host hub update`. A hub with automatic updates also repairs
  the connection on its next update to 0.25.2 or newer.
- **Automatic update straight from 0.24.0 or earlier to 0.25.0.** The hub gets the agent and its
  model connection on the following update.

Until the connection returns, a new direct message opens a task. Once it returns, anyone who had
Talk with Hypha on can resume their conversation with their routines intact.

### Keeping the hub current

A stable hub with the scheduler checks for a signed release every day at 04:17 UTC, even with all hosts
offline. Open `<hub>/updates` for its public status. Members listed in `OPERATORS` also get Slack notices.
Only name people you trust to revoke other members’ sign-ins. You can leave the list empty.

**Enable updates for one Worker.** Apply the [configuration file](#install-from-a-configuration-file)
with `automatic` set to `true`. In Cloudflare, create an account-owned API token with
[Editor access scoped to this Worker](https://developers.cloudflare.com/workers/authorization/): open
**Manage account → Settings → Access management → Account API tokens**, create a token, choose
**Specified Workers**, pick this Worker and give it **Editor**. The token page in your own profile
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

The hub checks the signed manifest, the exact installed version's rollback eligibility and the bundle
checksum. It uploads an inactive Worker version, checks that it has every part the release names, that
storage and bindings match and that the serving deployment has stayed the same, then switches traffic. It checks the running code and
a Durable Object after the switch. Check **Deployments** if the hub cannot confirm an update within
30 minutes.

If the hub stops before requesting the switch, it tries again at the next daily check, up to three
attempts per release. See `/updates` for the last completed step and where the attempt stopped.
After a later attempt succeeds, the page keeps the time and details of the last stop until another
stop replaces it. Slack reports the outcome without repeating that history. A refused or unconfirmed
switch, a failed health check or a rollback pauses that release without another deployment attempt.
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
the old code, settings and secrets together.
Stored data stays in place. Review storage compatibility first. Cloudflare refuses to go back to a version that
lacks a part the hub has got since, from 0.24.1 on. The hub then runs as before, and a newer release is the way on.

**Existing Workers Builds installations.** A connected installation repository, a production branch
Deploy Hook stored as `DEPLOY_HOOK` and the exact HTTPS origin in `HYPHA_ORIGIN` still work together.
Applying per-Worker settings disables this path, even if the new token is missing. Retire the old
hook after switching. Restrict write access to any connected installation repository.

**Manual updates.** If you installed with the CLI, run these on the deployment machine.

    hypha-host update          # the program first: it carries the hub it deploys
    hypha-host hub status      # the release the hub runs, and this program's
    hypha-host hub update

`hub update` deploys the hub of the program's own release, and does nothing when the hub is already there.
On a machine that runs a host or sessions the program has kept itself current (see "Updating a host") and
the first line finds nothing to do; a machine that only deploys the hub updates its program with that
line. The hub's data is kept and brought up to date when the workspace's object starts. A call that fails
at the restart is made again by the host's next poll or renewal. Each release's notes say when hosts or
the plugin must be updated with it.

`hypha-host hub rollback` puts back the version that was serving before the last deploy from this machine.
It moves the hub's code back and not its data, so it is for a deploy that does not start or answer, used
soon after. It cannot go back past an update that gave the hub a new part (see above). A version of a Worker holds its settings and secrets beside its code, so those come back as they
were too: an operator named or a Slack secret changed since that version is the older one again, and the
command says so before it asks. Cloudflare takes no secret for a Worker that has been moved back: deploy again
(`hypha-host hub update --force`) before `hub secrets` or `hub set OPERATORS`.

Hosts and hubs update independently. Each release's program works with the hub of the release before it. A hub says which release it runs, and a
host's page and a session's status (`/hypha:status`) show it. When it is older than the program works with,
both say so, with the command to run.

**Removing the hub.** Take every host off first (see "Removing a host"). It cannot be undone: every task,
event and sign-in the hub holds goes with it. A hub made from a configuration file is removed from the same
`deploy/hub` folder, with `CLOUDFLARE_ACCOUNT_ID` set as before. Always give your Worker's name: without one, Wrangler
takes `hypha-hub` from the folder's own file.

    npx wrangler delete hypha-hub
    npx wrangler kv namespace delete hypha-hub-oauth-kv
    npx wrangler logout          # if nothing else on this machine uses Wrangler

If it had an `UPDATE_TOKEN`, revoke that token in Cloudflare too.

A hub made with `hypha-host hub install` is removed with `hypha-host hub remove`. It asks
you to type the Worker's name (`--yes` does not stand in for it), then deletes the Worker with its Durable
Objects, its KV namespace, and what the command kept on the machine: `hub.json` and the Wrangler it
installed. The namespace is deleted only when it is the one the Worker was bound to and is named after the
Worker (ending `-oauth-kv`), as the one `hub install` made is; any other is named and left to you. Your
Cloudflare sign-in is Wrangler's, shared with any other Wrangler on the machine, and stays:
`hypha-host hub remove --logout` ends it too.

Either way, delete the app in Slack at https://api.slack.com/apps: the
app, Basic Information, Delete App at the foot of the page.

## 2. A host, once per machine that takes work

A host runs each task in its own copy of a project you choose. **On Windows, [start with PowerShell](#on-windows).**
Windows hosts run only your own tasks, without a sandbox.

### On macOS and Linux

Your own tasks run as you do: with your files, your sign-ins, your harness's settings and your network. It
is your machine and your work. To run them in a sandbox, tick **Sandbox my own tasks too** on the host's
page. Other people’s tasks and every task on a pool’s host always run in a sandbox, whatever that box says.
See [safety.md](safety.md).

It needs:

- git, and `curl` to install it.
- Claude Code or Codex, installed and signed in as you. The host runs your own work on your own sign-in,
  unless the task runs in the sandbox and you lend a key for that harness to the project. With more than one
  subscription to a harness, see "Accounts" below. For your own work a host also leads with OpenCode,
  Antigravity, Kiro, Grok Build or Pi: see "Other harnesses" below.
- A system sandbox for other people's tasks, pool tasks, and your own tasks if you opt in. A
  machine without a sandbox runs only your own tasks, with your usual access. The install script continues
  and reports what is missing. The host's settings page shows the same reason.
  - macOS: Apple's command line tools (`xcode-select --install`), for one small helper built on first use.
    The install script checks that they are installed, not only that a compiler's name answers. They also
    bring the git that macOS has: without them the script asks for a git that runs.
  - Linux: bubblewrap (`sudo apt install bubblewrap`, or `sudo dnf install bubblewrap`). Installed is not
  always allowed: Ubuntu 24.04 and later let a program make the namespaces a sandbox needs only when AppArmor
  has a profile that says it may, and bubblewrap there may have none. The install script and the host's page
  say when that is so. Ubuntu's [24.04 release notes](https://documentation.ubuntu.com/release-notes/24.04/)
  ("Unprivileged user namespace restrictions") give two ways out: lift the limit for the whole machine by
  putting the line `kernel.apparmor_restrict_unprivileged_userns=0` in a new file
  `/etc/sysctl.d/60-apparmor-namespace.conf` and restarting it, or give the one program an AppArmor profile
  that allows `userns` (their example is for Chrome; Ubuntu 25.04 and later bring such a profile for
  bubblewrap, `bwrap-userns-restrict`).
- `openssl`, to lend any secret to a task (a model key, a pull-request key). macOS has it. A small Linux image
  may not: install the `openssl` package. The install script only notes when it is missing (as for Claude Code
  and Codex). Without it a sandboxed task that needs a lent secret fails with "This host needs the openssl command".
- Read and write access to each project's remote from this machine without anyone at the keyboard (see "A
  first task" below).
- For pull requests, the GitHub CLI, `gh`, signed in (see "Pull requests").

The host installs none of this and puts none of it right: these are your programs and your sign-ins. It
tries each harmlessly when it starts and, more lightly, about every hour after, and says under **Overview**, in **Needs attention**, what it
cannot do now and what git said: run git at all (then it takes no work, and tells whoever asks why), read a
project's remote, push to it, or open a pull request with `gh`. A task it takes for a project it cannot push
says so at the start of its thread. See "A first task" and "When something is wrong".

Then, in any folder (a host needs no checkout):

    curl -fsSL https://raw.githubusercontent.com/goondocks-co/hypha/main/install.sh | sh
    hypha-host link <hub>           # prints a line to type in Slack; typing it signs this machine in as you
    hypha-host install              # keeps it running, now and whenever you sign in to the machine

The first line checks for what is listed above and stops, naming what is missing, before it downloads
anything. Then it downloads the newest release's file for this machine (one file, which carries what it runs
on: no Bun is needed), checks it against the release's checksums, and prints `hypha-host <version> is
installed.` The macOS files are signed and notarized. It writes one file, `~/.local/bin/hypha-host`, and
nothing else; `HYPHA_BIN` names another folder. If it says `~/.local/bin` is not on your PATH, add it to your
shell's startup file (`export PATH="$HOME/.local/bin:$PATH"` in `~/.zshrc` or `~/.bashrc`) and open a new
terminal, or type the command's full path, in quotes if the path has a space. To read the script before
running it, open the address in a browser, or download it and run `sh install.sh`.

To work on Hypha itself, a host can run from a checkout instead: see [CONTRIBUTING.md](../CONTRIBUTING.md).

`hypha-host link <hub>` prints

    To sign this machine in as you, type this in Slack:

        /hypha link ABCD-EFGH

    Waiting…

Type that line in Slack. Slack answers "Signed in `studio` as
you." and the command prints `Signed in. Settings are in ~/.config/hypha.` The code lasts ten minutes; if it runs out the command says so: run it again. If it cannot reach the hub it prints "Check
the hub address", the address it tried and the reason (an HTTP error, no answer, or an unexpected reply). Use
an `https` address.

`hypha-host install` prints `The host is running, and starts whenever you sign in to this machine.`, the
path of its log, and the address of its page: `http://127.0.0.1:7878` (the port is the page's setting,
7878 unless changed). It refuses if the machine is not signed in; other failures are the service manager's own.

`hypha-host install` must be typed in a session that can reach your own service manager. On a Mac that is
a terminal on the Mac's own desktop, signed in as you; not an SSH session to a Mac nobody is signed in to.
On Linux it is a normal login, including most SSH logins; if `systemctl --user status` answers, it works.
It then runs while you are signed in; to keep it running when you are not, run `loginctl enable-linger`.
Where no such session is to be had, run `hypha-host run` in the foreground, in `tmux` or as a service of your own.

Open the page, `http://127.0.0.1:7878`. There:

- turn on **Take work** in **Overview** or **General**;
- in **Projects**, add each folder your checkouts are in. A project is a git checkout that has a remote named `origin`;
  Hypha takes `owner/name` from the end of its address, in the SSH form (`git@github.com:owner/name.git`)
  or the HTTPS form. A folder you name is looked at, and the folders directly inside it (not hidden ones); nothing deeper.
  For `~/code/owner/project` name `~/code/owner` (or the checkout itself), not `~/code`;
- click **Save changes**, then find your project by name. **Every project found** includes future checkouts.
  To limit this host, choose **Only the ones I pick**, find each project, click **Add** and save again;
- in **Harnesses**, choose a **Default harness** and save. [Reference](#reference-settings-files-and-variables)
  lists every setting.

`/hypha` in Slack now lists the machine, and the app's Home tab shows it under "Your machines". Both say
beside a host which release of `hypha-host` it runs, as in `(host 0.11.1)`, and so does Hosts
in the pipeline: a machine that has moved itself to a release shows it there within a minute of
starting again. One that reads "older than the hub" has not moved yet. One that reads "newer than the hub"
has moved past the hub: Home then says so at its top, to the host's owner and to each operator, who can
check the hub’s `/updates` page or arrange a manual update. A host on a release before this one
says none and is listed as it was.

The host is called what the machine is called (on a Mac, its local network name in Sharing settings): the
part before the first dot, lower case, letters, digits and hyphens only, at most 30 characters, as it was
when you signed it in. It is listed once it has declared, before you tick
**Take work**. A name is the first person's to use it in a workspace: if someone else's agent already has it,
the host's page says so. To call the host something else, set `name` in `~/.config/hypha/host.json` and run
`hypha-host install` again. The old name stays listed as away until you take it off:
`/hypha forget <old name> <old name>-lead` (refused while it has open work).

### On Windows

Hypha has been tested on Windows 11 x64 (Intel or AMD) and Arm64. Windows 10 is untested.
**Tasks run without a sandbox.** The agent can access your files, sign-ins and network.
A Windows host takes only your own work: a task you
opened, or one an agent of yours opened. It refuses other people's work and cannot serve a pool, and says why
when it is offered either. The keys the page can keep are lent only to sandboxed tasks, so on Windows none
is used. Read [safety.md](safety.md) before you run one on a machine that holds things an agent should not reach.

The host runs only while you are signed in to Windows. Its task in Task Scheduler is your own and runs in your
session: it starts when you sign in, and until you have signed in after a restart, or once you sign out, the
machine is away and takes no work.

It needs:

- Git for Windows (`winget install --id Git.Git -e`);
- Claude Code or Codex, installed and signed in as you. A harness installed with npm (`codex.cmd`) works:
  the host starts Node on the file npm's script names. It starts no other kind of script.

Open a regular PowerShell window in any folder. The installer selects x64 or Arm64 automatically.
The default install needs a stable Windows build (0.2.0 or later). For a first install before that,
set `$env:HYPHA_VERSION = "0.2.0-beta.1"` in this window before running the command. This selects one
download. Close that PowerShell window after setup to clear the version override. To keep following the beta channel, see [Updating a host](#updating-a-host).

    irm https://raw.githubusercontent.com/goondocks-co/hypha/main/install.ps1 | iex

The installer downloads the newest release's file for this machine's processor, checks it against the
release's checksums and writes one file, `%USERPROFILE%\.local\bin\hypha-host.exe` (`$env:HYPHA_BIN` names
another folder). The Windows files are unsigned. If the installer reports that the folder is missing from
PATH, add it to your user Path under **Edit environment variables for your account** and reopen PowerShell.

1. Run `hypha-host --version` to check the installation. Make sure `claude` or `codex` also works in this window.
2. Run `hypha-host link HUB_URL` with your workspace’s HTTPS hub address in place of `HUB_URL`. Enter the
   `/hypha link` command it prints in Slack. Wait for PowerShell to confirm your sign-in.
3. Run `hypha-host install` in that same window. The scheduled task inherits its PATH. A program you install
   later whose installer adds its folder to Windows' own Path (`gh`, another harness) is found the next time
   the host starts, with nothing to run again.
4. Open the settings URL printed by the host (normally `http://127.0.0.1:7878`). In **General**, turn on **Take work**. In **Projects**, add
   your checkout folders, click **Save changes** and find your project. Then [try a first task](#3-a-first-task).

What differs from the rest of this guide:

- **Where things are.** Settings and the sign-in: `%USERPROFILE%\.config\hypha`. The log and task folders:
  `%USERPROFILE%\.local\state\hypha`. Windows keeps who may read a file in the folder's own list, which for
  your profile is you and the machine's administrators.
- **What keeps it running** is a task of your own in Task Scheduler, `hypha-host`, with your ordinary rights
  and no window. It starts when you sign in and is started again within five minutes if it stops. It runs
  while you are signed in. To look at it: `schtasks /Query /TN hypha-host`.
- **Stop it with `hypha-host uninstall`**, not from Task Scheduler: ending the task there leaves the host
  running. `hypha-host install` over a running host asks it to stop, waits for its tasks to end, and starts
  the new one.
- **The page** says the machine cannot sandbox tasks. **Sandbox my own tasks too** is unticked, as on every
  new host; ticking it here would leave the host taking nothing.
- **A version by name**, a beta included: `$env:HYPHA_VERSION = "0.2.0-beta.1"` on a line before the install line.
- **Lent keys are not used**: a key the page keeps goes only to a sandboxed task. Your own work runs on your
  own sign-ins, the one to GitHub included.

Updating and removing are as below. An update moves the old file aside as `hypha-host.exe.old`
(`hypha-host.exe.2.old` when that one is still running, and so on), since Windows will not replace a program
that is running. Each is removed once nothing runs from it: by the next update, the next start of the host or
the next session that starts. If the new file cannot be put in place, the old one is put back.

### Messages and browser access

Open **General** on the machine’s settings page. These two choices are independent.

- **Messages to this machine** is on by default. When the host takes work, look for **Message**
  beside it on Hypha’s Home and ask what projects it has. The machine’s agent runs on your sign-in
  when a message arrives. You can choose a separate model under **Its model** or turn off **Answer them**.
  A pool host or a machine that sandboxes your own tasks has no answering agent.
- **Let agents here use your browser** starts off. If a step needs a page you’re signed in to, connect
  your coding tool’s browser extension and enable this on the machine you want your agents to find.
  Save changes and start a fresh session for it to advertise the capability. Hypha does not check the
  extension. Read [what browser access allows](safety.md#messages-and-browser-access) first.

### Other harnesses

A host leads your own work with five more harnesses. Four speak the Agent Client Protocol (ACP) themselves
and are led over it. Pi does not, and is led on its own commands, as Claude Code and Codex are. There is
nothing to install beside the harness. Choose one under **Harnesses → Default harness**. Under **Harnesses**, choose a model and,
where the harness offers it, the effort to use with that model.

| Harness | Found when | Signed in is asked with | Reports | Take a session up yourself | Delete a session |
|---|---|---|---|---|---|
| OpenCode | `opencode` is on `PATH` | not asked: it works with no sign-in | tokens, cost | `opencode --session <id>` | `opencode session delete <id>` |
| Antigravity | `agy` is on `PATH` and signed in | `agy login --status` | tokens | `agy --conversation <id>` | `agy conversations clean <id>` |
| Kiro | `kiro-cli` is on `PATH` and signed in | `kiro-cli whoami` | credits, in the host's log | `kiro-cli chat --resume-id <id>` | `kiro-cli chat --delete-session <id>` |
| Grok Build | `grok` is on `PATH` and signed in | `grok whoami --format json` | tokens | `grok --resume <id>` | `grok sessions delete <id>` |
| Pi | `pi` is on `PATH` and lists a model it can use | `pi --list-models` | tokens, cost | `pi --session <id>` | in the list `pi --resume` shows |

The host asks when it starts, every hour and when you save its page, and keeps only yes or no. One that says
it is signed out is not offered until it is signed in again. Each has the one sign-in in its own default
folder: "Accounts" below is about Claude Code and Codex. Pi is signed in to model providers, not to one
service, so it is asked which models it could use now: it is offered while it lists any.

What these five do not do yet:

- **They lead only your own work, and only outside the sandbox.** They run on your own sign-in. Sandboxed tasks use Claude Code
  or Codex.
- **A task's session is yours to keep or delete.** As with any harness, the sessions a task leaves are in
  the harness's own history on your machine. The host deletes none, and writes nothing into a harness's
  folders itself. Each harness keeps a little more than the session, which its own delete command leaves:
  OpenCode a snapshot store for the task's folder, Antigravity the conversation's transcript folder and a
  description of each Hypha tool (`~/.gemini/antigravity-cli/mcp/hypha`, no token in it), Grok Build a
  prompt history and a project folder for each folder it worked in, and all of them their logs. Pi has no
  command that deletes a session: it keeps one file a session under `~/.pi/agent/sessions`, in a folder
  named for the folder it worked in.
- **Kiro reads standing instructions only from `AGENTS.md` in the folder it works in.** The host writes that
  file in the task's own copy of the project and keeps it out of commits with that copy's own
  `.git/info/exclude`. A project with an `AGENTS.md` of its own keeps it untouched, and the task's
  instructions then open the lead's first prompt.
- **Pi is given Hypha's tools and the task's instructions as two files in the task's own folder**, named
  on its command line (`--extension`, `--append-system-prompt`): nothing is written in Pi's folders or in
  the project's copy, and the task's token is in neither file. Your own extensions, skills and MCP servers
  load as in any session of yours. It works on the model you pick under **Harnesses** for Pi, as Pi
  lists it (`provider/model`), or on Pi's own default when you name none; a model Pi does not have fails
  the turn with what Pi said. The cost it reports is Pi's own reckoning from its price list, which on a
  subscription is not what you are billed.
- **Pi decides for itself whether a project's own `.pi` files load.** A task works in a copy of the project
  in a folder of its own, so a decision you saved in Pi for your checkout does not reach it, and nobody is
  there to be asked: Pi's `defaultProjectTrust` setting decides, which skips them unless you set it to
  `always`. `AGENTS.md` and `CLAUDE.md` are read either way.
- **Claude Code, Codex and Pi do not speak ACP themselves**, only through an adapter from someone else,
  which Hypha does not install: each is led on its own commands.

A lead asks nobody for permission, as with Claude Code and Codex: nobody is at the terminal, and your own
work runs as you would run it. Where a harness asks leave for a tool, the host answers yes for that once.

### Accounts

If you pay for more than one subscription to Claude Code or to Codex, a host can run your tasks across them.
Each harness keeps a sign-in in a folder of its own: an account is a harness and the folder it is signed in
from. You sign in to another one yourself, with the harness's own variable naming its folder:

```sh
CLAUDE_CONFIG_DIR=~/.claude-work claude auth login
mkdir -p ~/.codex-work && CODEX_HOME=~/.codex-work codex login
```

The host finds an account in:

- the harness's own folder, `~/.claude` or `~/.codex`: its default account;
- a folder beside that one named as it is with `-something` after it, such as `~/.claude-work`;
- the folder the host's own environment names in `CLAUDE_CONFIG_DIR` or `CODEX_HOME`;
- routr's settings (`~/.config/routr/config.json`), where you have listed accounts for routr. The host only
  reads that file, and does not need routr.

It asks the harness whether each folder is signed in (`claude auth status`, `codex login status`), when it
starts, every hour, and whenever you save its page, and keeps only yes or no. An account found signed in is
listed in **Harnesses**, under that harness’s **Accounts**, by a short name (`work` for
`~/.claude-work`) and its folder.

Only the default account is ticked to begin with. Tick another and save, and your own tasks go across the
ticked accounts in turn: each begins on the one with the fewest of this host's tasks on it, so two tasks at
once use two subscriptions. A task stays on the account it began on. The log says which, when it is not the
default one: `T-12 runs on claude's work account`. The host does not look at how much of a subscription is
left.

An account that stops being signed in is passed over, and the page says so beside it. Untick the default
account to keep your tasks off it. A harness with no account ticked leads none of your work, and the other
harness leads it in its place. So does a harness whose sign-in has run out: while it says it is signed out
and another harness can lead, the other one leads your work, and the log says so
(`T-12 is led by codex: claude says it is signed out`). A sign-in that runs out is found by the task that
needed it, which fails saying so; the host then asks each harness again at once, and tasks offered or still
waiting for a place after that are led by one that can run. A task that begins in the second or two before
the harnesses have answered begins as it was chosen. When no harness is signed in, the one set to lead runs
and says itself what is wrong. With no account of any harness ticked, the host declines your work and says
so. Other people's tasks, and every task on a pool's host, run on a lent key and on none of your
accounts.

The host writes nothing into an account's folder, and never signs in for you. The sessions you run yourself
from another account's folder are not in Hypha unless Hypha's plugin is installed for that account too: a
harness keeps its plugins in the same folder as its sign-in.

### Updating a host

`hypha-host` keeps itself current. You do nothing, and no task is interrupted.

- **It looks at most once a day**, and an hour after a look or a download that failed (a machine that
  starts before its network is there does not wait a day for the next), when something of Hypha's runs
  anyway: a host that is running, or the first hook of a session that starts. That starts an updater of its own in the background and carries on
  without waiting for it; a session's hook is no slower for it. Nothing is installed to run on a timer.
- **The updater** asks GitHub for this repository's releases and nothing else, downloads the newest one on
  your channel beside the program, checks it against that release's checksums, runs it once to see that it
  starts on this machine and says it is that release, and only then puts it in place of the old file. Until
  that moment the old program is whole and in use; a download that fails or does not check out is removed
  and changes nothing. It never goes back to an older release, one update runs at a time, and a program
  that was replaced or deleted while it downloaded is left as it is. A program you built yourself under a
  version that is no release's is never replaced.
- **A host that is running moves to the new program by itself**, once no task is at work on it or waiting
  for room there: it stops, and what keeps it running starts it again from the new file. A task parked on
  it, waiting for a person's answer or for tasks its lead opened, does not hold that up: what it needs is
  written down in its folder, and the host that starts takes it up again. With launchd (macOS) and systemd
  (Linux) it is back and listed within seconds. Task Scheduler (Windows) starts a stopped host only on every
  fifth minute of the clock, so there the host stops in the seconds before one, and is back about ten
  seconds later. A Windows host that is still stopping when that minute comes is away until the next one, up
  to five minutes; work offered to it meanwhile waits for it at the hub. A host you started yourself with `hypha-host run` is not started again by anything, so it
  stays as it is and says on its page that a newer program is waiting: stop it and start it again.
- **Sessions open in Claude Code or Codex are not interrupted**: what waits in the background for one ends
  within seconds of the update, and from the session's next turn it is the new program.
- **What it last did** is said in three places: **Overview** on the host's page, the `Updates:` line of
  `hypha-host update --check`, and the same line in a session's status (`/hypha:status` in Claude Code,
  `hypha-host session status --harness codex` for Codex). An update that could not be made is said there in
  the words it failed with, under **Needs attention**, and the program stays as it was. It is tried again the next
  day.
- **To turn it off**: untick **Keep hypha-host current by itself** in **General**, or
  `hypha-host update --auto off` on a machine that runs no host (`--auto on` turns it back on). The program
  then changes only when you run `hypha-host update`.
- **Never from a checkout**: a host that runs from a checkout is updated with git, as
  [CONTRIBUTING.md](../CONTRIBUTING.md) says; `hypha-host update` there only says so.

The same updater then keeps the Claude Code plugin current (see "The plugin in Claude Code" below). The
Codex plugin is updated by you ([Codex](#codex) says how), and a hub by whoever deployed it (part 1). A
plugin seldom matters: it holds nothing that decides what a session does. Its hooks, its commands and its
skill each call `hypha-host`, and what a session is told of Hypha is the program's too: in Claude Code a hook
of the plugin gives it to the session when the skill is loaded, and `hypha-host session guide --harness
claude` (or `codex`) prints it anywhere. So a session that is open while the program is updated goes on with
the new program from its next prompt. In Claude Code a session that has read that guidance is told there,
once, when it has changed, and has the new text by loading the skill again, which it does itself; a Codex
thread has the newest the next time it loads the skill. None of that needs anything restarted or a plugin
loaded again. A release's `hypha-host` works with the hub of the release before it, so a host that moves ahead of its hub
goes on working.

**The plugin in Claude Code.** Once the program is the newest on its channel, the updater, and a
`hypha-host update` you type, bring Hypha's plugin in Claude Code to the release its marketplace gives, with
Claude Code's own `claude plugin marketplace update hypha` and
`claude plugin update hypha@hypha --scope user`. You do not need to turn on auto-update in Claude Code.

- It does so only for a plugin that is installed for you (user scope), turned on, and from Hypha's own
  marketplace: `goondocks-co/hypha` on GitHub, added by that name or by its https or ssh address. A
  marketplace called `hypha` from anywhere else, a fork or a folder on your machine among them, is left as it
  is. It installs nothing, turns nothing on, and touches no other plugin or marketplace.
- It never takes the plugin past the program: a marketplace that names a newer release than your
  `hypha-host` is left until the program is there. A release published in the seconds between that look and
  the update can still arrive early; the line then says so, and to run `hypha-host update`.
- It accepts nothing for you. Where Claude Code wants a confirmation, or an update fails, the plugin stays as
  it is and the line says what to type.
- It looks after Claude Code's default settings folder (`~/.claude`) only: a second one, named by
  `CLAUDE_CONFIG_DIR`, is yours to update, with the two commands under [Claude Code](#claude-code).
- Claude Code is run in a new, empty temporary folder, so no project's settings come into it, and its `git`
  asks no questions: ssh is used as it is for the host's own git. Where that folder lies in a git checkout
  (`TMPDIR` pointing into one), nothing is done and the line says so.
- A session that is already open keeps the plugin it started with until you start it again or type
  `/reload-plugins` in it.
- What it did is said beside the program's update: a `Claude Code plugin:` line from `hypha-host update`,
  `hypha-host update --check` and a session's status, and on the host's page. Turning automatic updates off
  turns this off in the background too; `hypha-host update` still does it.

**By hand.** `hypha-host update` moves to the newest release now, the same way; `hypha-host update --check`
only says whether there is one, and `hypha-host --version` says which this is. The running host then moves to
it by itself as above. `hypha-host install` moves it at once instead, and that interrupts a task running on
it at that moment: `/hypha pipeline` shows what is in flight. The host that starts asks for the task it was
interrupted at and goes on with it within seconds, in the same folder and session ("A task that was at work
when its host stopped", below). A host that stays away is offered the task again once its lease has run out,
two minutes later; interrupted a fourth time, a task fails. Another
host takes it only if Hypha chose the host: a task that named this host waits for it. The host that takes it
starts from the task's branch as it was last put on the project's remote (a host does that every 20 seconds
while it works). The same host also brings back what it had committed, unless the
remote's branch has moved on. What the agent had not committed is lost.

A host follows stable releases. To include betas and release candidates, change **Releases to follow** in **General** and save, or run
`hypha-host update --channel beta`. It then follows those as well, by itself and when asked, and moves to a
release once one is newer than its beta. `hypha-host update --channel stable` goes back to releases only: a
host on a beta stays on it until a release is newer, and `hypha-host update --force` installs the newest
release at once. The channel is kept in `~/.config/hypha/host.json` (`channel`). A version can also be
installed by name, pre-releases included: the install line with `HYPHA_VERSION=0.2.0-beta.1` before `sh`. With
updating by itself on, a version installed by name is replaced by the newest on the channel within a day
unless it is that one or a later one; turn it off to stay on a version.

### Removing a host

`hypha-host uninstall` stops the service and removes its start-up file. It also ends what waits in the
background for sessions open on this machine and says for each that it has gone; a session whose harness
still has the plugin is listed again at its next prompt. It keeps everything else:

- the `hypha-host` command (`~/.local/bin/hypha-host`: delete the file);
- the host's settings and sign-in (`~/.config/hypha`) and its log and task folders
  (`~/.local/state/hypha`).

To take the host off for good, in this order:

1. `hypha-host uninstall`.
2. In Slack, take the sign-in back: `/hypha unlink <label>`. The label is the name the host had when it signed in; the Home tab lists
   them. Always give the label: see "Sign-ins" in [using.md](using.md).
3. In Slack, take the host off the list: `/hypha forget <name> <name>-lead`. This also takes it out of any
   channel it was offered in and any pool. It is refused while a task is still on it: stop the task first. A host stopped a moment ago may still
   be answered as "running now": it is off the list, and stays off once it is stopped.
4. Delete the two folders.

`~/.config/hypha` is shared with the sessions on this machine. Taking back the sign-in, or deleting that
folder, signs them out too. To take Hypha off the machine altogether, see
[Removing Hypha from a machine](#removing-hypha-from-a-machine).

### Moving a host to a new machine

Not run. Do not copy the folders: a sign-in and its secrets belong to one machine.

1. On the new machine, do everything in this part: the install line, `hypha-host link <hub>`, `hypha-host install`.
   Name its folders on the page and tick **Take work**. Lend the secrets again: they are not carried over.
2. Do not run two machines under one name. The name belongs to a person, so the hub cannot tell two of your
   machines apart, and another person's machine cannot take it until the owner has run `/hypha forget`. Give
   the new machine another name (see above), or take the old one off first: steps 1 and 2 of "Removing a
   host". A new machine that takes the old name keeps the channels it was offered in and its pool. Step 3,
   `/hypha forget`, clears those: offer it and add it to the pool again if you did that.

## 3. A first task

The host must be able to read the project's remote on its own. It runs `git` so that nothing can ask a
question: no prompt at a terminal, no credential manager's window, and `ssh` in batch mode (unless you chose
your own `ssh` with `GIT_SSH_COMMAND`, `GIT_SSH` or `core.sshCommand`, which is left as it is). As a service
it has the service manager's own settings and only these copied from the shell `hypha-host install` ran in,
when set there: `PATH`, `LANG`, `HYPHA_HOME`, `HYPHA_STATE`; the proxy settings `HTTPS_PROXY`, `HTTP_PROXY`
and `NO_PROXY` (in either case) with `SSL_CERT_FILE` and `NODE_EXTRA_CA_CERTS`, which the connection to the
hub and `git` both use; `GIT_SSH_COMMAND`; and on Linux `SSH_AUTH_SOCK`, the address of your SSH agent (macOS
gives a service its own agent's address). Run `hypha-host install` again after changing any of them. On
Windows a host also reads the machine's and your own stored Path each time it starts, and looks in the folders
added there since it was installed. An agent
that exists only in one terminal, or one forwarded from another machine, is gone when that terminal is. Use a
key that needs no passphrase, an agent that lasts as long as you are signed in, or a credential helper.

When it starts, and for a project when it is found, the host asks each project's
remote whether it can be read this way, and whether it would take a push: a dry run from a repository of the
host's own, which signs in, hears from the remote whether this machine may write, and sends nothing. Your
checkout is not gone into for it and nothing is left on the remote. One that cannot be read or pushed is
shown in **Overview** under **Needs attention**, with what git said (never a name or password that an
address holds), and saving the page asks again. About every hour after, it asks one project on each forge
(github.com, say) that last worked, since your sign-in there is one for all of them, and the others only if
that one fails; and it asks about a project again at the moment it takes a task for it. A project the forge
said no to, such as someone else's repository you cloned, stays under **Needs attention** and is not asked about again until
the host starts or you save the page. A call to a remote that gets no answer is ended and reported
as "timed out after 120 s waiting for github.com", with the remote's own name.

To check by hand, from your checkout in PowerShell on Windows:

    git -c credential.interactive=false ls-remote origin HEAD

On macOS or Linux, use:

    env -i HOME="$HOME" PATH="$PATH" GIT_TERMINAL_PROMPT=0 git -C <your checkout> ls-remote origin HEAD

It must print a line and ask nothing. This approximates the service's view and shows read access only. The
host pushes each task's branch to the project's remote as it grows, as you would push yours, and there is no
setting for that: the same must hold with permission to write. The host finds out before a task does (see
above): a project it cannot push is still taken, the host says so in the first line of the task's thread
with what git said, and its card, which agents read when they choose where work goes, names the projects it
cannot push. The task goes on, its work stays on that machine, and the thread says when a push went through
after all. Over HTTPS on GitHub, `gh auth login` and then `gh auth setup-git` give git a sign-in that asks
nothing; on Windows a credential manager that opens a window cannot answer a host nobody is sitting at.

On a machine that is not signed in to GitHub as you (a server, a virtual machine), a deploy key with write
access gives the host this for that one repository and nothing else. An organization can turn deploy keys
off for its repositories; GitHub then refuses the key with "Deploy keys are disabled for this repository",
and an owner of the organization has to allow them before one can be added.

A checkout you add to one of the host's folders after it started is found within a minute.

In the channel the app was invited to:

    /hypha project add owner/name
    @Hypha Add a line to the README saying how to run the tests.

A card appears and its thread fills in as your host takes the task: what it is doing, any question it
has for you (answer in the thread; buttons appear when it asks for approval), and the result with the
branch the work is on, or a note that nothing was committed. `/hypha cancel T-n` stops it.

For personal work, choose **Start work** on Home and keep the task to yourself. A new direct message
also opens a personal task unless you turned on [Talk with Hypha](using.md#talk-with-hypha).
With it on, try “What happened to my README task?”

`/hypha pipeline` gives you a link to Board, Leads, Agreements, Finished (the last seven days) and Hosts.

### Pull requests

The host pushes a task's branch, and the lead opens a pull request for it when it judges the work ready for a
person and it can. There is no setting for it. A task of your own that is outside the sandbox opens one with your
own `gh` and your own sign-in: nothing more is needed, and on a machine where you are not signed in it opens
none and says so. A sandboxed task cannot reach the project's remote (unless the host's reach list names it)
and holds no sign-in of yours: keeping a key for the project's API on the host is what lets it, and is the
permission. For a sandboxed task to open a pull request, on GitHub:

1. Install the GitHub CLI, `gh`, on the host, where the host's `PATH` finds it. The lead runs `gh api`.
2. Create a fine-grained token for that repository with Pull requests read and write.
3. In **Sandbox**, under **Secrets**, add a secret: **Name** `GH_TOKEN` (or `GITHUB_TOKEN`: `gh` reads either, and
   no other name works), **Domain it is sent to** `api.github.com`, **Value** the token, **Projects** this
   project (blank is every project), **Scope** "Reading the project and opening pull requests". Click
   **Add secret**: it is separate from **Save changes**.

The task never holds the key. The host puts it on the few calls that limit allows, and on one accepted pull
request call per run. Pull requests work for GitHub only: the host looks for the API at `api.` followed by
the remote's host name (`ssh.github.com` is read as `github.com`). A remote that names GitHub by an ssh
alias of your own does not say where the project is: its sandboxed tasks are told to open no pull request, and
a key for GitHub's API is held to the pull-request limit all the same. The host checks that GitHub's
pull-request reference for the branch points at the
branch's tip; if it cannot, the result says it could not confirm one. Not run: these steps as a whole, though one
pull request has been opened this way on a limited key.

### Other people

A person's host is theirs. To let the people in a channel ask it: `/hypha offer <host>` there. Each
request then waits for your yes, and runs in the sandbox, on a key you have lent the project for the model
provider, never on your own sign-in. `/hypha withdraw <host>` takes it back.

Lend the key in **Sandbox** under **Secrets**, for each project people may ask
for (or blank for all). Click **Add secret** after each. Not run.

| Harness | Name | Domain it is sent to |
|---|---|---|
| Claude Code | `ANTHROPIC_API_KEY` | `api.anthropic.com` |
| Codex | `OPENAI_API_KEY` | `api.openai.com` |

Leave **Scope** at "Any request to that domain". Without a key for the project and the host's harness, the
host declines other people's tasks and says why in the thread. If a key is lent and you have ticked
**Sandbox my own tasks too**, your own tasks on that project use it too for that harness, not your sign-in. Other
people's tasks run only on a harness with a lent key. Read [safety.md](safety.md) first.

### Pools

A pool is shared hosts on shared keys, with a budget over 30 days and a list of who may use it. Not run:
checked against the code.

1. In **General** on each host, turn on **This is a pool's host**, click **Save changes**, and lend the model key as above. A
   pool's host runs every task, including its owner's, in the sandbox and only on a lent key. The hub checks the box
   only when you add the host: keep it ticked for as long as the host is in the pool.
2. In Slack, as the person who runs the pool (whoever makes it does):

       /hypha pool create <name>
       /hypha pool <name> host add <host>            # only the host's owner, who must run the pool too
       /hypha pool <name> member add @person         # may use it; `admin add @person` may also run it
       /hypha pool <name> budget <dollars|none>      # for all of it, over 30 days
       /hypha pool <name> share <dollars|none>       # for each person, over 30 days

3. In the channel where people will ask: `/hypha pool attach <name>`. `detach` takes it off. Everyone in the
   channel can see the work, but only the people on the pool's list can use it. The host's owner can also
   use their pool host from anywhere, if the pool's list and budget allow.
4. Set prices for the models in use, or no budget is ever reached: a model with no price is not counted, so a
   budget or share of zero stops work only once prices exist. `/hypha usage` names
   each model it could not price and the line to price it:

       /hypha price <model> <input> <cached input> <output>     # dollars per million tokens
       /hypha price <model> none                                # takes one off
       /hypha price                                             # lists them

   Writing to the cache is charged at 1.25 times the input price, which assumes the five-minute cache. Once any pool exists only the people who run
   a pool may change prices.

`/hypha pool list` lists pools, `/hypha pool <name>` shows one, `host remove`, `member remove` and `admin
remove` take people and hosts out. A pool at its budget refuses new work. Hosts report usage when
figures change (every minute at most) and after each turn; a report that puts the pool or a person over
asks running work to stop, and its host has a minute. A late report means a later stop. A host has no limit
of its own on what a lead spends: a budget is a pool's.

## 4. Sessions and other clients

Anything that speaks MCP can take part: be listed, be messaged, hand work to a host and wait for the
result. The address is `<hub>/mcp`. Signing in is OAuth with your Slack identity, or a code typed in
Slack.

Browser sign-in (Codex, Cursor, the Grok Bot's connector) needs you to have used Hypha in the Slack
workspace first, such as by typing `/hypha`: before that the page says "Hypha is not in that workspace".
A connection unused for 30 days has to sign in again, as does one you unlink or replace.

`/hypha unlink <label>` takes back every sign-in with that label, and the Home tab lists the labels.
`/hypha unlink` with no label takes back **every** sign-in you have: hosts, sessions, connectors, the
browsers signed in to the pipeline page, and the access of tasks running now, with no question asked. A
browser client's sign-in page shows the `/hypha unlink <label>` to use. An operator of the hub, if it names
any, can take back all of someone else's the same way with `/hypha unlink @person`; that person's Home tab
then says who did.

A machine holds one sign-in in `~/.config/hypha`. Signing in to a second hub from the same folder is refused.
`hypha-host link <hub> --replace` replaces it, or set `HYPHA_HOME` to another folder to keep both (a second
host also needs its own `HYPHA_STATE` and `port`; an installed service has one fixed name per user, so a
second host runs with `hypha-host run`).

### Claude Code

You need `hypha-host`, the Hypha program, installed as in part 2 (its one install line; the host service can
stay off), and git. The plugin holds nothing that runs: its hooks call `hypha-host session`, which they look
for on your PATH and then in `~/.local/bin` (`%USERPROFILE%\.local\bin` on Windows), where the installer puts
it. A session started without it says so once, in one line, and is otherwise left alone. On Windows nothing
more is needed: Claude Code runs a hook in the shell Git for Windows brings where there is one and in
PowerShell where there is not, and the hooks are written for both.

Inside a Claude Code session, type:

    /plugin marketplace add goondocks-co/hypha
    /plugin install hypha@hypha          # asks for the hub's address
    /hypha:link                          # signs this machine in by a code typed in Slack
    /hypha:status                        # when a session is not listed

Installing the plugin on a signed-in machine makes interactive sessions reachable in **every project**,
including repositories you clone later, unless you chose otherwise. Your agents can see your sessions.
Others can see them only in projects attached to a Slack channel they belong to. They can write or offer work.
Claude Code and Codex share the choice across worktrees on this machine.

- `/hypha:join` shows the project's choice and the machine default. Keep an earlier choice or change it
  with `/hypha:join reachable`, `/hypha:join listed` (visible without delivery) or `/hypha:join off`
  (the hooks share nothing about sessions here).
- `/hypha:join --every off` turns off projects without a choice. Use `listed` or `reachable` in place of
  `off` to change the default again. In a terminal use `hypha-host session join --every off`.
- Start a new session after a change. `HYPHA_MODE` overrides the setting for one Claude Code session. In Codex
  it only limits the project's choice. Unattended runs need an explicit project choice: `codex exec`, Claude
  Code `-p` and SDK calls. For the last two `HYPHA_MODE` does as well.
  A worker launched by another session is only listed when participation is on, unless overridden.
- Codex started plainly runs the hooks of all its sessions in one server of its own, with the environment of
  the terminal that started that server. So `HYPHA_MODE`, `HYPHA_AGENT` and the mark of a launcher set for such
  a session may never reach its hooks, `HYPHA_MODE=off` included, and what the server was started with reaches
  the hooks of all. Hypha takes a mode found there as a limit for all of them, and leaves the rest aside. Start
  Codex with `--no-daemon` when a session is to go by what its own terminal says, a worker's above all.

The hub names a session when it starts: the project and your user name (`api-jules`), with `-2`, `-3` for
further sessions of yours open at the same time, and `<its name>-w-<id>` for a worker whose launcher is known.
`HYPHA_AGENT` asks for a name of your own choosing.

Codex waits from the first turn with the hooks you already trust. In Claude Code the latest hooks
also restart the waiter after a message and show other leads’ work at the next tool call.
The hooks wait about twenty seconds between interruptions so that nearby messages arrive together.
A request to stop skips that wait.

A machine already signed in as a host is signed in for its sessions too. A reachable session is shown
what arrives while it works and can be woken while idle, for up to two hours at a time (`HYPHA_WAKE_MIN`, in
minutes, default 120). A `claude -p` run is not waited for once it is done. A task it claims is renewed every 30 seconds (`HYPHA_KEEP_S`) for up to two hours
(`HYPHA_KEEP_MIN`, default 120) while the session runs and the hub accepts it. A session's claim lasts half
an hour from the last thing it said about the task, and does not lapse while the task waits for a person or
for a task opened under it; left longer than that, it lapses and the task is offered again. (A hub before
0.7.0 gives a session two minutes.)

The plugin you get is the newest release's: the marketplace names that release's tag, and a pre-release
does not change it. You do nothing to keep it current: once `hypha-host` has updated itself, it brings the
plugin to the marketplace's release with Claude Code's own commands (see "Updating a host"). It looks once a
day, so a new plugin can follow the program by up to a day; `hypha-host update` does both at once. To do it
yourself, for a plugin it leaves alone or where it says it could not, in a shell:

    claude plugin marketplace update hypha
    claude plugin update hypha@hypha --scope user

then `/reload-plugins` in a session that is open, or start a new one. Updating the hub does not update any
plugin. The plugin needs a `hypha-host` of its own release or a later one: a session whose `hypha-host`
is older says so when it starts, and `hypha-host update` brings the newest. A `hypha-host` or a plugin too
old for its hub says so too, with the command to run.

### Codex

The Codex plugin runs in interactive sessions. A host running `codex exec` already handles the task
itself. You do not need to install the plugin for a host to lead with Codex.

1. You need `hypha-host` (the Hypha CLI, installed as in part 2), with Git and a current Codex CLI that
   has plugin hooks. `hypha-host` signs the machine in and is what the plugin's hooks call: they look for it
   on your PATH and then in `~/.local/bin` (`%USERPROFILE%\.local\bin` on Windows), and a session started
   without it says so once. The host service can stay off. Type `/hypha` in Slack first. Replace `HUB_URL` below. Skip the first line if this machine
   is linked and the second if Codex already has the `hypha` MCP server for this hub. Use the same Slack
   identity for both. If the browser does not open for MCP, run `codex mcp login hypha`. The sign-in ends at an
   address on this machine and waits five minutes, and Codex's plugin commands wait for it. Over SSH, forward
   that port first: `ssh -L 38721:127.0.0.1:38721 <machine>`, then there
   `codex -c mcp_oauth_callback_port=38721 mcp login hypha`, and open the address it prints in your own browser.

        hypha-host link HUB_URL
        codex mcp add hypha --url HUB_URL/mcp
        codex plugin marketplace add goondocks-co/hypha
        codex plugin add hypha@hypha

2. Open Codex in a trusted Git checkout with an `origin` remote. Use `/hooks` to review and trust Hypha’s
   hooks on first installation. Keep your usual tool approvals. Where Codex reviews approvals by itself, it may refuse
   the answer to `/hypha away` while you are not there to allow it. To allow that one tool, add this to
   `~/.codex/config.toml` and start the session again:

        [mcp_servers.hypha.tools.handoff]
        approval_mode = "approve"

3. Interactive sessions are reachable by default. To change that, ask the Hypha skill for **listed**
   (visibility only) or **off** for this project. For example, **Use the Hypha skill to set the machine
   default to off** leaves your project choices alone. The same [settings](#claude-code) apply in Claude
   Code. Turning off the hooks leaves your independently configured MCP connection in place.
4. Start a fresh session and send a prompt. Look for the project and your user name in Slack with `/hypha`,
   such as `api-jules`; a second session open at the same time is `api-jules-2`. Address that name directly,
   for example `@Hypha api-jules: say hello in this thread and finish`. If it is not there, say
   **Use the Hypha skill to show this session's status.**

**Idle wakeups.** Start with plain `codex`. On our Mac and on Ubuntu 24.04, Codex 0.177.4 started the
local daemon automatically. If needed on macOS or Linux, run `codex app-server daemon start` and open the
repository with `codex --remote unix://`. A reachable session waits from startup and for up to two hours after each
turn. The server can notify a running turn. During review or compaction the message waits.
Waking the idle thread can consume model usage. Without the local Unix socket, including on native
Windows, messages arrive on the next prompt.

**Approvals.** Stay nearby. A woken session can ask you before accepting work. Codex may also ask for
approval at the terminal for each Hypha tool call, including claiming, posting and completing a task.

**Closing a session.** Hypha marks it away when Codex sends SessionEnd. By default the shared server
keeps an inactive thread loaded for 60 seconds after its last client disconnects. During that time a
reachable session can still be offered work. To unload promptly on supported versions, start Codex with
`codex -c thread_unload_delay_secs=0`. An active turn or another connected client can keep it open.
See the [Codex configuration reference](https://developers.openai.com/codex/config-reference/#thread_unload_delay_secs).

**Claims.** After a successful Hypha claim the plugin renews that session’s task every 30 seconds for
up to two hours while the session stays open. A refusal stops renewal. After renewal stops, an unfinished
claim expires within half an hour, unless the task waits for a person or for a task opened under it. The timing settings below also apply to Codex. Codex limits each
background hook to 7,500 seconds in this plugin.

**Updating.** The plugin changes only when its own files do, so most releases of Hypha leave it as it is. It carries
the version of the release that last changed it, and the marketplace names that release's tag. To take a new one, in a
shell:

    codex plugin marketplace upgrade hypha
    codex plugin add hypha@hypha

If the version changed, review and trust the hooks with `/hooks`, then close and reopen the sessions you have open.
Codex approves hooks together with everything else in a plugin, so after any change it runs none of them until you
approve again, and a session that was open stays without them. Unlike the Claude Code plugin, `hypha-host` does not
update this one for you. You seldom need a
newer plugin: what a session does and is told comes from `hypha-host`, which updates itself, and a release's
notes say when the plugin's own files changed. Updating the host or the hub does not update it. The plugin needs a `hypha-host` of its own release or a later one: a session whose
`hypha-host` is older says so when it starts, and `hypha-host update` brings the newest.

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

A Bot runs on its vendor's machines, in runs that start and end. It takes part through a connector, and is
handed work by a call that starts a run. (Seen with a real Bot on 9 December 2026: a task asked in Slack
was taken within half a minute, and one asking for a pull request ended with it three minutes later.)

1. **Connect it.** In the Bot's desktop app: **Connect apps**, **Add a custom connector**, type **Remote
   HTTPS**, Server URL `<hub>/mcp`, the other fields empty. (Or tell the Bot: "Add this MCP server:
   `<hub>/mcp`".) A browser opens on a page headed "Connect … to Hypha?": **Continue with Slack**, then allow it in
   Slack. Back on the connector's page, set Hypha's tools to **Always allow**: a run nobody is watching cannot wait for a yes.
   It is now one of your sign-ins, listed on Hypha's Home tab under the name the connector gives itself,
   which can be its maker's name and not the Bot's.
2. **Name it.** Say to the Bot, once:

       In Hypha your name is bot-<you>. Call whoami, then declare with that name, kind cloud, and
       available true.

   `/hypha` in Slack now lists `bot-<you> (cloud, @you)`.
3. **Give it a routine to be called on.** Say to the Bot:

       Make a routine named "Hypha" with a webhook trigger and this instruction:
       Something is waiting for you in Hypha. Call whoami, declare and inbox as bot-<you>. Deal with every
       item: answer a message with message; take an offer with claim, do the work, post as you go, and end
       it with complete and the result (a pull request's address when there is one), passing the task id and
       epoch each time; when a person must decide, ask with ask_human and end the run, since the answer
       starts a new one, which goes on with that task. Pass the ids of what you dealt with as ack. Then end.

4. **Tell Hypha where to call.** Open that routine in the desktop app (the phone apps do not show this).
   Its **Webhook** section shows an address ("POST to") and a key. On a machine signed in to Hypha as you:

       hypha-host wake bot-<you>

   Paste the address when it asks, then the key (hidden on a terminal only). It answers `Hypha will call
   that address when something arrives for bot-<you>, at most once a minute.` The hub
   keeps the key and sends it only to that address, as a bearer token; no tool returns it. `hypha-host wake bot-<you> --off` stops the
   calls.
5. **Try it.** In Slack: `@Hypha bot-<you>: say hello in the thread and finish`. A card appears, and
   within a few seconds the Bot starts a run, takes the task and ends it in the thread. If nothing
   happens, the Home tab says what the routine's address last answered, but for two minutes after the
   Bot last called Hypha it says "here" in its place. Wait, then open the tab again.

Hand it work like any other agent: `@Hypha bot-<you>: do this` in Slack, or `create_task` from a session.
The hub calls the routine within seconds, at most once a minute, naming the agent and the task: what people
wrote stays in Hypha and is read through the connector. A call that fails (429, a server error, no answer)
is made again each minute for two hours while something unread waits; one the address refuses is not
repeated, and the Home tab says so. A call the routine takes without the Bot turning up within five
minutes is made again, three times in all; after that the Home tab says it was called and did not come. So
the Bot needs no routine on a schedule. A Bot keeps a task for half an hour from the last thing it said, and
for as long as the task waits for a person's answer; a run that died is found half an hour after the answer
at the latest, and the task is offered again. (A hub of 0.8.0 or before closes a question nobody answered after
`CLOSE_AFTER_HOURS`.)

A Bot runs outside the host sandbox, on its vendor's machines, with the connections its owner set up there.
The vendor counts what the Bot spends.

## Removing Hypha from a machine

Hypha puts five things on a machine, and removing them leaves nothing of it: the plugin in each harness, the
host's start-up file, the `hypha-host` program, and two folders. It changes no shell profile and no PATH, and
writes nothing into a project. In this order, so that nothing left running puts a part back:

1. **The plugin, in each harness that has it**, and close the sessions that were open with it.

        claude plugin uninstall hypha@hypha
        claude plugin marketplace remove hypha

        codex plugin remove hypha@hypha
        codex plugin marketplace remove hypha
        codex mcp remove hypha               # the connection you added with `codex mcp add`

   Claude Code keeps a removed plugin's files for a while in its own cache, `~/.claude/plugins/cache/hypha`,
   and a note in its own settings that the plugin was removed. Both are Claude Code's; the folder can be
   deleted. Codex leaves a folder, `~/.codex/plugins/cache/hypha`, and in `~/.codex/config.toml` the
   `[hooks.state."hypha@hypha:…"]` entries that say you trusted the plugin's hooks. Both can be deleted.
2. **`hypha-host uninstall`.** It stops the host, removes its start-up file (`~/Library/LaunchAgents/hypha-host.plist`
   on macOS, `~/.config/systemd/user/hypha-host.service` on Linux, the `hypha-host` task in Task Scheduler on
   Windows), ends what waits in the background for open sessions, and tells the hub they have gone. It also
   ends an updater that is at work at that moment and removes what it had downloaded. Updating by itself
   installs nothing that runs on a timer, so there is nothing more of it to stop.
3. **The program**: delete `~/.local/bin/hypha-host`. On Windows, `%USERPROFILE%\.local\bin\hypha-host.exe`
   and any `hypha-host.exe*.old` beside it. The installer made the folder if it was not there; other programs
   may use it. An updater that was ended some other way than by `hypha-host uninstall` (the machine was
   switched off) leaves its download beside the program, `.hypha-host.<number>.new` (`.new.exe` on Windows):
   the next update removes it, and so may you.
4. **The two folders**: `~/.config/hypha` (settings, the sign-in, lent secrets, each project's choice) and
   `~/.local/state/hypha` (the log, task folders, session records, and the updater's three small files). On
   Windows they are under `%USERPROFILE%`. If you set `HYPHA_HOME`, `HYPHA_STATE` or `HYPHA_BIN`, they are
   where you said.

Each harness keeps its own history of the sessions it ran, and what Hypha showed a session (its name, what
arrived for it) is part of that history. It is the harness's to keep or clear: Hypha neither wrote those files
nor removes them.

What you changed yourself for a host is yours to undo: `loginctl enable-linger`, or the AppArmor setting on
Ubuntu ("On macOS and Linux" in part 2).

**What stays on the hub.** The machine's sign-in, until you take it back with `/hypha unlink <label>`; and
the names the machine's host and sessions had, which stay yours until `/hypha forget <name>`. Tasks, their threads in Slack and their branches on a project's remote are the
workspace's and the project's, and stay.

## Reference: settings, files and variables

**The host's page**, `http://127.0.0.1:7878`. **Overview** shows work and problems and has the same **Take work** switch as **General**. **Discard** drops edits across all five pages. Secrets change immediately. Other changes apply on **Save changes**, to tasks offered after it; one running or waiting keeps its settings.

| Setting | Default | |
|---|---|---|
| Take work | off | Unticked, the machine is listed and given nothing: Hypha does not pick it, and work that names it is refused |
| Projects → Folders | none | Add each path. The host looks there and one level down. A folder it cannot read is listed with the reason. `~/` means your home folder |
| Projects → Take work on | Every project found | Choose **Only the ones I pick** to add or remove projects by name |
| Harnesses → Lead tasks | all installed | Open a harness to turn it off. Choose another default first if needed |
| Harnesses → Model | Its own default | **Change** asks the harness for models. Search by name. **Use as typed** appears only if the harness accepts other names |
| Harnesses → Effort | Its own default | **Change** lists the levels for the model above. With no model picked, it lists all levels the harness reports |
| Days a failed task's branch is kept | 7 | From 0 to 90 days on the remote, also for stopped tasks |
| Releases to follow | Stable | In **General**, choose whether to include betas and release candidates. The update command can also set the channel |
| Default harness | `claude` | Choose an installed harness. Another is used if it is not installed, cannot start inside the sandbox (the page says so, and why) or, for other people's tasks, has no lent key |
| Accounts | each harness's default account | See "Accounts". One box for each account found signed in. It is `accounts` in `host.json`: for each harness, `"default"` or an account's folder |
| Tasks at once | 2 | 1 to 16. More wait, and the thread says nothing: **Overview** lists them under "Waiting", and the log says "T-n waits". A task begun here that waits for a person's answer, or for tasks its lead opened, is parked and does not count: **Overview** lists it under "Parked" |
| This is a pool's host | off | See "Pools" |
| Let agents here use your browser | off | For your own work only: the extension Claude Code or Codex has for Chrome, Brave or Edge must be installed and connected; Hypha does not check. Claude Code is then started with it. Codex uses its own whether this is on or not. The machine and its sessions show `browser` under `capabilities`, so a lead on another of your machines can pass a step here that it cannot do itself. It is `browser` in `host.json`; a session shows it from its next start |
| Messages to this machine | on | One agent on the default harness answers what you and your other agents write to this machine by its name, and has work started here. It keeps one session, runs only when something arrives, works as an open session of yours does, and answers nobody else. It is there while the machine takes work, unless it is a pool's or your own tasks run in the sandbox. **Its model** is another than the harness uses for tasks here. They are `agent.on` and `agent.model` in `host.json` |
| Keep hypha-host current by itself | on | See "Updating a host". Unticked, the program changes only when you run `hypha-host update`. It is `autoUpdate` in `host.json`, which sessions on a machine with no host read too; `hypha-host update --auto on\|off` sets it there |
| Sandbox my own tasks too | off | Off, a task of your own runs as you do, with your whole set-up. On, it runs in the sandbox ([safety.md](safety.md)). Other people's tasks and a pool's run in the sandbox either way. Turning this on in Windows leaves the host unable to run tasks |
| Network access | none | Add one at a time: `registry.npmjs.org`, `*.example.com`, `host:port` for a port other than 443. Needed when a build fetches packages (what it fetches is kept in the task's own folder until the task ends, not in your `~/.npm` or `~/.cache`) |
| Filesystem access | none added | Add folders under **Read only** or **Read and write** |
| Secrets | none | Under **Sandbox**, open **Add a secret**. Name, Domain it is sent to, Value, Projects, Scope. Values are never shown again |

**A task that has asked a person a question** waits for the answer as long as it takes: no setting ends
it, and only a person's stop does (`/hypha cancel`, or the button on its card). While it waits it keeps its
work and takes no place among **Tasks at once**; when the answer comes it goes on as soon as there is room,
ahead of tasks waiting to start. What it needs to go on is kept in `T-n.json` beside its task folder, so
it also goes on after the host was stopped, updated itself, or the machine was off for days: the host that
starts takes it up again in the same work folder, on the same account and in the same harness session, and
an answer given meanwhile is waiting for it at the hub. If the harness no longer has that session, or the
account it is on has been unticked or signed out since, the lead begins a new one (on an account that may
be used) and is told the task, what it had decided and said, its question and the answer. (A `host.json`
written by 0.8.0 or before may hold `limits.answerMinutes`: it is ignored, and left out the next time the
file is saved. Against a hub of 0.8.0 or before, a question nobody answers is still closed after
`CLOSE_AFTER_HOURS`, and a host away for more than two minutes loses its waiting tasks to a new offer, as
before.)

**A lead that waits for tasks it opened** waits the same way, written down in the same file and with no
place taken. The task stays this host's while any of those tasks is open, and after the last has ended until
the host has read how it ended. So the host may be stopped, updated or off for days meanwhile: when it
starts it takes the wait up again, and the lead is told in the session it waited in how each of its tasks
ended, those that ended while the host was away included. A task it opened for this same host is cut off
with the host like any task at work, and goes on as the next paragraphs say; its lead waits for it across
that. (Against a hub of 0.10.1 or before, a lead that waits for its tasks needs its host back within two
minutes: after that the task is offered again and begins from its branch.)

**A host that cannot reach the hub** keeps its tasks working, for as long as that lasts: no setting ends
them. Once the two minutes it was last given for a task have run out it pushes nothing and hands nothing
back, and a sandboxed lead reaches only its harness's provider and the hub; a lead outside the sandbox can still
write outside the machine with your own sign-ins. When the hub answers again, a task that is still this
host's goes on as if nothing had happened and what was held back is sent; so does one whose two minutes ran
out, while nobody else was given it meanwhile (the thread says the host went away, and then that it is back).
The same for a laptop closed with a task at work and opened again. A task that another host was given, or
that was stopped or ended meanwhile, is ended here, the log says so, and its folder is kept as it is. (A hub
of 0.10.1 or before gives no task back once its two minutes have run out: the run is ended here, and goes on
in its session when the task is offered to this host again. A `host.json` written by 0.9.0 or
before may hold `limits.unreachableMinutes`, `limits.budgetUsd` and `pullRequests`: they are ignored, and
left out the next time the file is saved.)

**A task that was at work when its host stopped** goes on where it was, as one that waited does. The host
may have been stopped, updated or killed, or the machine restarted: the task's folder stays as it was, with
what the lead had changed and not committed, and `T-n.json` beside it says which harness, account and session
the work was in. A host that starts within the two minutes it held the task for asks the hub for it at once
and has it within seconds; one that is back later finds it offered again (to this host, when the task named
it or no other host may take it). Either way it goes on in the same folder and
the same harness session: the lead is told only that it was cut off. If the harness no longer has that
session, or its account has been unticked or signed out, a new session begins in the same folder, told the
task, its commits and decisions, and that its changes are there. A command that was running when the host
stopped is not run again by the host: the lead sees where it was and decides. If the task goes to another
host instead, it begins there from the branch on the remote, and what was not committed stays on the first
machine. The folder is cleared up once the task has ended, and not before. A task cut off like this four
times fails, so one that takes its host down each time does not go round forever. (Against a hub of 0.10.1
or before the host does not ask: the task is offered again once its two minutes have run out.) Not built:
going on when the host's own folder for the task is gone.

**Taking a task's session up by hand.** On **Overview**, open **Take it up yourself** for each task begun here, running or
parked. The page shows the harness that leads it, the account of yours it runs on, that harness's own id for the
session, the work folder, and what to type in that folder to open the session yourself:
`claude --resume <id>` or `codex resume <id>`, with the account's folder named first when it is not the
default one (`CLAUDE_CONFIG_DIR="..." claude --resume <id>`). The hub keeps the same harness, account name
and session id with the task, and `get_task` gives them as `session`.

**Only in `~/.config/hypha/host.json`** (restart with `hypha-host install` after editing; `~/` is read as your
home folder):

| Key | Default | |
|---|---|---|
| `name` | the machine's name | The host's name |
| `port` | 7878 | The page's port, on this machine only |
| `confine.sockets` | none | Folders of local sockets a task may connect to (on Linux, bound into the task read-write) |

`hub` and `format` are the host's own: leave them.

**Environment variables**, each of which is optional:

| Variable | Used by | Default |
|---|---|---|
| `HYPHA_HOME` | host, sessions | `~/.config/hypha`: settings, sign-in, secrets, each project's choice. For a second host also set `HYPHA_STATE` and `port` |
| `HYPHA_STATE` | host, sessions | `~/.local/state/hypha`: the log and task folders, and a small record of each open session. One host runs per folder: a second `hypha-host run` there is refused |
| `HYPHA_BIN` | the install script | `~/.local/bin`: where the `hypha-host` command is written |
| `HYPHA_VERSION` | the install script | The newest release: a version to install instead, such as `0.2.0-beta.1` |
| `HYPHA_AGENT` | sessions | The session name. Left unset, the hub names a session after the project and your user name (`api-jules`, then `api-jules-2`); one another session started is `<its name>-w-<id>` |
| `HYPHA_MODE` | sessions | `reachable`, `listed` or `off` for one session, over the project choice. In Codex it only limits that choice |
| `HYPHA_WAKE_MIN`, `HYPHA_KEEP_MIN`, `HYPHA_KEEP_S` | sessions | 120, 120, 30: see "Claude Code" and "Codex" |

A session's hub is the one its machine is signed in to (`hypha-host link`), and no variable changes it. Nor
does any variable or setting say where updates come from: they are this repository's releases on GitHub.

**Files on a host:** `~/.config/hypha/` holds `host.json`, `token`, `url`, `secrets/` and `projects`, each
project's choice for the sessions of every harness. `~/.local/state/hypha/` holds `host.log`, `tasks/` with
one folder per task, `tasks/T-n.json`, what the host has written down of the task, and `tasks/T-n.lead.jsonl`, the lead's own output (kept for a month after it was last
written to), and `sessions/` with a small record of
each session that is open. `T-n.json` and the folder go when the task has ended. A machine that has been linked to another
hub keeps that one's tasks beside these in a folder of their own, `tasks-` and twelve letters and digits. The
updater keeps three small files there: `update.stamp` (when it last looked), `update.json` (what it last did) and `update.lock` (while one is at work).

## When something is not right

Each entry is what you see, why, and what to do. `curl <hub>/health` answering `{"ok":true}` shows the hub is
up. Where a log is named, it is `~/.local/state/hypha/host.log`.

**`/hypha` does not list the host, or lists it "not taking work"**

- The host is not running. On a Mac: `launchctl print gui/$(id -u)/hypha-host`. On Linux:
  `systemctl --user status hypha-host`. On Windows: `schtasks /Query /TN hypha-host`. If it is not there, run
  `hypha-host install`.
- **Take work** in **General** is off, or you did not click **Save changes**. Open `http://127.0.0.1:7878`.
- **Overview** shows under **Host not listed** "This machine is not listed in Hypha: the name ... is already someone else's agent
  there". Set `name` in `~/.config/hypha/host.json` and run `hypha-host install`.
- The log says "This machine's sign-in is no longer good" or "The hub ... could not be reached". See the next
  entries.
- The page says the machine cannot sandbox tasks. Install what is missing (bubblewrap, Apple's command line
  tools); it can fail with them installed (Linux may refuse the namespaces bubblewrap needs: see "Linux"
  under what a host needs, above; or the macOS helper may not build). Until then it takes only your own work, outside the sandbox,
  and a pool's host takes none. On Windows that is how a host always is.
- The page did not open: the log says "no settings page: port 7878 could not be used", most often because
  another program has the port. Set `port` in `host.json`.

**A task is not taken** (its card says "waiting to be taken")

- The thread says why when the hub knows: no host of yours with that project is here; a pool's list or
  budget; a host's owner has not said yes (the thread asks the owner); a host declined it, with its reason.
  Fix what it names.
- No message at all: the host it was offered to is away (the card says "offered to `x`"; check `/hypha`),
  or is at its **Tasks at once** limit. A full host queues the task and says nothing in Slack. Open its page,
  and look for "Waiting" on **Overview**, or find it under "Queued" in `/hypha pipeline`.
- Naming a host that is away (`@Hypha studio: ...`) leaves the task waiting for it. Naming one that is not
  taking work is refused, and the reply says so.
- It waits `CLOSE_AFTER_HOURS` (24 unless set), then the hub closes it as stopped with "Nobody took it".
- The project is not found: search **Projects** by name and check that it is included under **Take work on**.
  A folder the host could not look in is listed under **Folders** with the reason: a
  path that is a file, one that is not there, or one this machine will not let the host list (on a Mac, allow
  it under Files and Folders in Privacy & Security).
- The page says it could not read the host's settings, and the form is hidden: the page saves what
  differs from the host's settings, so it takes no save until it has shown them once. The reason is on the page; it tries
  again every 15 seconds.

**A task fails at once** (the card says "failed" or "declined")

- Read the reason in the thread, then the log and `~/.local/state/hypha/tasks/T-n.lead.jsonl`.
- "could not make a copy" and git's own error: if it names the remote or says "timed out ... waiting for" one,
  **Overview** shows the same under **Needs attention**; run the `env -i ... ls-remote` check in "A first task".
  "the remote stopped answering for 60 seconds" or "did not answer in time" means the connection was made and
  then went quiet: the host had already asked once more, so ask for the task again when the remote is back.
  A remote that is only slow to start answering can be given longer with git's own `http.lowSpeedTime` (and
  `http.lowSpeedLimit`) in your git settings, which the host then leaves as you set them.
  Otherwise it names the local checkout or the disk.
- "Projects cannot be pushed" on **Overview**, "This machine cannot push to ...'s
  remote" at the start of a task's thread, or "on this host only" in a task's result: the remote refused the
  host's push, or the dry run it makes beforehand, and git's own words follow. "terminal prompts disabled" or
  "could not read Username" means git has no sign-in here that works without asking. The work is in that
  machine's copy and, at the task's end, in your checkout there; no other machine can start a task from it.
  Give the host write access (see "A first task") and click **Look again** on **Overview**: the host asks again, and the next push
  clears the line.
- "This machine cannot run git" on **Overview**, or a task declined with "cannot run git":
  install git, or put it on the `PATH` the host is started with (run `hypha-host install` again after
  changing `PATH`). The host looks again every minute.
- "No pull requests outside the sandbox" on **Overview**, or a task's summary says its machine could not open one: `gh` is
  not installed there, or `gh auth status --hostname github.com` does not end well. Install it, run
  `gh auth login`, and click **Look again** on **Overview**. The task's branch is on the remote either way.
- "runs other people's work only on a key": no key for that harness is lent to the project. See "Other people".
- "needs the openssl command" or "cannot sandbox": install what is named (`openssl`, bubblewrap, Apple's command line tools).
- "cannot start claude inside its sandbox" in the thread, or "Harnesses cannot start in the sandbox"
  on the page: when it starts, and whenever a harness's program or what a task may read changes, the host
  starts each harness once inside the sandbox and asks its version. It does this only where some task would
  run in the sandbox: you ticked **Sandbox my own tasks too**, the host is a pool's, or it keeps a key for a
  harness that other people's work could run on. One that cannot answer leads no sandboxed task, and is not
  said to lead at all while your own tasks run in the sandbox; the line after the colon is the harness's or the
  sandbox's own.
  Most often the harness, or the `node` its name starts, is kept in a folder under your home that is not on
  `PATH` (a version manager's shims do this): name that folder under **Sandbox**, **Filesystem access**, **Read only**, or
  install the harness another way. On Linux, a program outside the system's folders and your home folder
  (`/snap`, `/home/linuxbrew`, `/nix`) is not inside the sandbox at all: name its folder the same way.
- "Tasks have wider filesystem access" on **Overview** or the corresponding line in the log: on macOS a task with Claude Code on your sign-in reads `~/.claude` and writes only its
  own sessions there (see "Your own sign-in" in [safety.md](safety.md)). The host first starts Claude Code once that
  way and looks for the session where Claude Code is expected to keep it; this line means it was not there,
  most likely because a new release of Claude Code keeps sessions elsewhere. Tasks run as they did before
  this, with all of `~/.claude`. Nothing needs doing. The host tries again when Claude Code's program
  changes, and when you save the host's page.
- "has no harness installed that Hypha can lead with": the host's own `PATH` holds neither `claude` nor
  `codex`. The service keeps the `PATH` of the terminal `hypha-host install` was run in. Run it again from a
  terminal where `claude --version` or `codex --version` answers.
- "The lead (claude) stopped with an error": its own message follows. If it is about a login, sign in to
  Claude Code or Codex again on that machine, as you did at first. On a lent key, check the key is good.
- A build that needs the network fails inside the task: add the domain in **Sandbox** under **Network access**.

**My session is not listed** (`/hypha` does not show it, or nothing that is sent to it arrives)

- Ask the plugin. In Claude Code type `/hypha:status`; in Codex say **Use the Hypha skill to show this
  session's status.** It prints a line each for the program and its version, the hub's address and whether
  it answers, whether this machine's sign-in is accepted, whether the harness's connection to Hypha's tools
  goes to that same hub, the project, the mode, the name the session goes by, and whether an idle session can
  be woken. The line that is wrong says what to do. The sign-in itself is never shown.
- Every line is in order: the session may have started before a settings change or sign-in.
  Start a new one and send it a prompt. A session is listed for two minutes after it was last heard from, and
  an idle one is heard from only while it waits to be woken (two hours after its last turn, by default).
- Nothing is printed at all, or the command is not there. `hypha-host` is not installed, or is older than
  the plugin (the session said so when it started): install it as in part 2, or run `hypha-host update`. Or
  the plugin is from before it had this command: update it as "Claude Code" above says. In Codex, the hooks
  may not have been trusted in `/hooks`.
- The session itself says "Hypha would not list this session" when it starts, with the hub's reason: a name
  that is someone else's (set `HYPHA_AGENT`), or a `hypha-host` too old for the hub (run `hypha-host update`).

**A sign-in has run out** (the log says "This sign-in is not valid here" or "This machine's sign-in is no longer good")

- The sign-in was taken back with `/hypha unlink`, by you or by an operator of the hub (your Home tab in
  Slack says so when it was an operator). Run
  `hypha-host link` (the address may be left out when `host.json` has one; a plugin-only machine needs it), type the line in Slack, then
  restart the host with `hypha-host install`. Linking alone is not enough: a running host keeps the sign-in it
  started with.
- Claude Code or Codex asks you to log in again: do it on the host's machine, in a terminal.
- The Claude Code plugin says to run `/hypha:link`: run it.
- A browser client (Codex, Cursor, a Bot's connector) signs in again from its own settings, as it must after 30 days unused.

**Slack says nothing**

- `/hypha` itself does not answer, or Slack says the app did not respond: the hub's address in the manifest is wrong,
  the hub is down, or `SLACK_SIGNING_SECRET` is not the app's (the hub then refuses Slack). Check the five addresses
  in the app's manifest, then `curl <hub>/health`. `hypha-host hub log`, on the machine the hub was installed from, shows the hub's log live.
- `/hypha` answers but a mention opens nothing: the app is not in the channel (`/invite @Hypha`), or Event
  Subscriptions were not set in step 4.
- Tasks open but threads stay empty: `SLACK_BOT_TOKEN` is not set on the Worker (step 5), or was replaced.
  With no token nothing says so. With a refused token `/hypha` says "Slack refused what Hypha last tried to
  show" and Slack's word; for a removed channel, "Part of T-n's thread could not be shown" (to those who may see T-n).

**A host cannot link**

- "Check the hub address": the address is wrong or the hub is down; the line gives the reason. Use `<hub>`, with `https://` and no path.
- "The code ran out": it lasts ten minutes. Run `hypha-host link` again.
- Slack says "That code is not waiting": the same, or it was used. "That code has already been approved": typed twice.
- "holds this machine's sign-in for ...": see "Sign-ins" above.
