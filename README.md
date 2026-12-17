# Tier2 Agent Harness

A lightweight, low-cost AI agent harness for Cloudflare and Slack. One Worker, Cloudflare-native D1 and Durable Objects, no web console. Talk to your agent in a terminal or Slack.

The standard deployment uses no Containers. Small workloads can fit Cloudflare's free allowances; [hosting](https://developers.cloudflare.com/workers/platform/pricing/) and [model inference](https://developers.cloudflare.com/workers-ai/platform/pricing/) have separate limits. The default gpt-oss-120b model needs no separate API key. Paid models, optional sandboxes and external services can cost extra.

## Give this to your coding agent

```text
Deploy this harness to my Cloudflare account using its own tier2-agent-harness
Worker and a fresh native D1 database. Do not use an existing app's resources,
upgrade my plan, or publish credentials. Check the target account with me.
Use the README's Wrangler commands, verify /health, and give me the Slack app
link, the generated manifest, and the exact event URL for my new Worker.
Pause for my Cloudflare sign-in and Slack app approval when required.
```

## Deploy

Requirements: [Bun](https://bun.sh), real [Node.js](https://nodejs.org) 24 LTS, and a Cloudflare account. These commands assume a fresh installation with the Worker and D1 names `tier2-agent-harness`. Check Workers & Pages first: the setup command does not reserve the Worker name. If the name is already in use, set `TIER2_INSTALL_NAME` to a unique name when running setup. Never use another app's database ID.

```sh
bun install --frozen-lockfile
(cd apps/agent && bunx wrangler login && bunx wrangler whoami)
bun run setup --remote    # creates and binds a fresh Cloudflare D1 database
# Optional first-install override: TIER2_INSTALL_NAME=my-unique-harness bun run setup --remote
bun run deploy            # applies remote D1 migrations, builds, and deploys with Wrangler
```

A fresh Worker rejects workspace setup until its two secrets are set. Set two distinct random values through Wrangler's hidden prompts immediately after the first deployment. Use a fresh 32-byte random value for `SECRET_KEY`. Keep `SETUP_TOKEN` private until owner setup. Don't copy local dev secrets, replace existing production secrets, or commit the database ID. Keep the same bound config when rerunning deployment for this installation.

```sh
(cd apps/agent && bunx wrangler secret put SECRET_KEY)
(cd apps/agent && bunx wrangler secret put SETUP_TOKEN)
export TIER2_URL=https://tier2-agent-harness.YOUR-SUBDOMAIN.workers.dev
bun run harness health
bun run harness setup assistant
bun run harness chat assistant
```

Setup asks for an owner email, password, workspace name, and setup token. Passwords and tokens aren't echoed. Subsequent setup signs in, reuses the agent, and keeps its existing local chat key. Follow up in the same conversation with `bun run harness chat assistant CONVERSATION_ID`.

## Connect your own Slack bot

1. Run `bun run harness slack-manifest assistant`. It prints JSON containing your Worker's actual event URL: `${TIER2_URL}/channels/slack/assistant/events`.
2. [Create a Slack app](https://api.slack.com/apps), select **From an app manifest**, and paste the JSON. Review its scopes and install it into your workspace; a Slack admin may need to approve it.
3. Run `bun run harness slack-connect assistant`. Paste the **Bot User OAuth Token** and **Signing Secret** at the hidden prompts. Do not send these to your coding agent.
4. Invite the bot to a test channel, mention it in a thread, then try a DM.

See [local development and optional features](docs/OPERATIONS.md), [private security reporting](SECURITY.md), and the [Apache-2.0 license](LICENSE).
