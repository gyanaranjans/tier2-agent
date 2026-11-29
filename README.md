# tier2-agent

Your team's own AI agents on Cloudflare. Each agent has its own persona, memory, tools, sandbox and Slack bot. You run them from a web console that deploys in the same Worker as the agents.

- **One deploy.** The agents, API, Slack endpoint, scheduler and console are one Cloudflare Worker.
- **Free when idle.** Conversations are Durable Objects and sandboxes sleep. There is no server to keep running.
- **No keys to start.** The default model runs on Workers AI. Add Anthropic, OpenAI, OpenRouter or a local model whenever you like.
- **You own the data.** Config, memory, schedules and transcripts live in your D1 database and your Durable Objects.

It is the general-purpose harness behind [Tier2](https://tier2.dev)'s support agent, extracted and cleaned up, and built on [Flue](https://flueframework.com).

## What an agent can do

| Capability | Notes |
|---|---|
| **Persona** | Start from a template (Assistant, Engineer, Researcher, Ops, Writer, Chief of staff), then edit it freely. |
| **Slack** | Each agent is its own Slack app. Mention it in a thread or DM it. A ⏳ reaction shows while it works, and it replies in the thread. |
| **Console chat** | Streaming replies, with every tool call visible (input, output, duration). Slack, API and scheduled conversations can be read here too. |
| **Memory** | Remembers facts across conversations. A fact learned from outside content (web pages, connectors, people outside the team) waits for human review before the agent uses it. |
| **Sandbox** | A Linux machine per conversation, with root, git, python and node. It can install anything, and no credentials ever enter it. You choose Cloudflare Sandbox or E2B. |
| **Web** | Search and read pages with no key needed (Parallel's free search, with DuckDuckGo as fallback). |
| **Connectors** | Any remote MCP server (Linear, Notion, GitHub, Sentry, your own), with OAuth or header auth. Credentials are encrypted at rest. |
| **Schedules** | Agents create recurring jobs when asked ("every weekday at 9, post open PRs here"). You can also add them in the console with cron and a timezone. |
| **Skills** | Procedures in the Agent Skills format, loaded only when a task needs them. |
| **HTTP API** | Per-agent API keys. Send a message and wait for the reply in one call. |

## Quickstart (15 minutes)

You need [Bun](https://bun.sh), [Node.js](https://nodejs.org) 20 or newer (the Cloudflare dev server runs on Node), and a Cloudflare account.

```bash
git clone https://github.com/gyanaranjans/tier2-agent && cd tier2-agent
bun install
bun run setup              # generates secrets into apps/agent/.dev.vars, migrates the local DB
bun run dev                # http://127.0.0.1:5173 (REMOTE_BINDINGS=0 bun run dev if you have not run wrangler login)
```

Open the URL, enter the setup token that `setup` printed, and create your workspace. Then create an agent from a persona.

> **Models in local dev.** Workers AI has no local emulator, so dev reaches it through a remote binding, which needs `wrangler login`. Without that, run with `REMOTE_BINDINGS=0` and either put a provider key in `apps/agent/.dev.vars` (for example `ANTHROPIC_API_KEY=...`, then set the agent's model to `anthropic/claude-haiku-4-5`), or point `LOCAL_MODEL_URL` at Ollama or LM Studio and use `local/<model>`.
>
> **If `node` is aliased to Bun** on your machine, the dev server starts but drops some requests into new conversations ("socket connection was closed"). Install a real Node and run `node apps/agent/node_modules/vite/bin/vite.js dev` from `apps/agent`.

### Deploy

```bash
cd apps/agent && bunx wrangler login && cd ../..
bun run setup --remote     # creates the D1 database and uploads SECRET_KEY and SETUP_TOKEN
bun run deploy             # remote migrations, build, wrangler deploy
```

Open your `*.workers.dev` URL and set up the workspace the same way.

### Connect an agent to Slack

1. In the console, open the agent, then **Channels**, then **Create app in Slack**. The manifest already has the scopes, events and request URL for this agent.
2. Install the app to your workspace. Then copy the **Bot User OAuth Token** and the **Signing Secret** into the console.
3. Invite the app to a channel (`/invite @YourAgent`) and mention it.

## Plans and requirements

| You want | Plan | Setup |
|---|---|---|
| Chat agents (no sandbox) | Workers Free | Nothing extra |
| Cloudflare Sandbox | Workers Paid | Docker to build the image. Set `dev.enable_containers: true` in `wrangler.jsonc` to use it locally |
| E2B sandbox | Any | `wrangler secret put E2B_API_KEY` |
| Claude, GPT and other models | Any | `wrangler secret put ANTHROPIC_API_KEY` (or the provider's key) |
| SSO | Any | Cloudflare Access in front of the Worker, plus `CF_ACCESS_TEAM_DOMAIN` and `CF_ACCESS_AUD` |

**On the Free plan,** delete the `containers` block from `apps/agent/wrangler.jsonc` and give your agents the sandbox mode `none` or `e2b`.

## Configuration

Set these as Worker secrets (`wrangler secret put NAME`) or, locally, in `apps/agent/.dev.vars`.

| Name | Required | Purpose |
|---|---|---|
| `SECRET_KEY` | yes | Signs sessions and encrypts Slack tokens and connector credentials. To rotate, move the old value to `SECRET_KEY_PREVIOUS`. |
| `SETUP_TOKEN` | first run | Needed once, to create the owner account. |
| `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `OPENROUTER_API_KEY`, ... | no | Model providers. Any provider [Flue supports](https://flueframework.com/docs/guide/models/). |
| `LOCAL_MODEL_URL`, `LOCAL_MODEL_ID`, `LOCAL_MODEL_KEY` | no | Any OpenAI-compatible endpoint, used as `local/<id>`. |
| `E2B_API_KEY`, `E2B_TEMPLATE`, `E2B_DOMAIN` | no | E2B sandboxes. |
| `PARALLEL_API_KEY` | no | Raises the web search rate limit. |
| `CF_ACCESS_TEAM_DOMAIN`, `CF_ACCESS_AUD` | no | Cloudflare Access SSO in place of passwords. |

## Architecture

```
Browser ── / (console SPA) ─┐
        ── /api/*  ─────────┤   one Worker: Hono app.ts
        ── /agents/* ───────┤     ├ console REST API (cookie session)
Slack ─── /channels/slack/:agent/events (signed, per-agent secret)
Backend ─ /api/v1/agents/:id/messages (API key)
Cron ──── every minute: claim due schedules
                            │
              Assistant agent (Flue, one Durable Object per conversation)
              persona · memory · open loop · budgets · tools · skills
                            │
        D1 (config, memory, schedules, sessions) · Sandbox (container or E2B)
```

One agent function serves every agent. The conversation id (`<agentId>~<channel>~...`) says which agent a conversation belongs to, and the agent reloads its config from D1 on every message. So adding an agent is a row, not a deploy. The full design is in [docs/PRD.md](docs/PRD.md).

## Extending

- **A tool:** add `apps/agent/src/tools/<name>.ts` (a Flue `defineTool`) and mount it in `src/agents/assistant.ts`, under a tool group.
- **A built-in skill:** add it to `src/skills/builtin.ts`. Per-agent skills are edited in the console.
- **A persona template:** add it to `src/personas/index.ts`.
- **A channel:** follow `src/channels/slack/`. Verify the request, then `dispatch(Assistant, { id: conversationId(agent, channel, ...), ... })`.

```bash
bun run test        # unit tests
bun run typecheck
bun run secret-scan
```

### End-to-end test (no keys, no Slack workspace)

`scripts/mock-services.ts` stands in for the model, the Slack Web API and an MCP server. `scripts/e2e.ts` then drives the whole product through the HTTP surface: setup and sign-in, agents, memory and the review gate, skills, connectors, console chat, Slack (signed events, threads, DMs, replies, reactions), schedules and the cron trigger, the HTTP API, members and roles, and deletion. It runs about 100 checks.

```bash
# apps/agent/.dev.vars (in addition to SECRET_KEY, and SETUP_TOKEN=local-setup-token)
LOCAL_MODEL_URL=http://127.0.0.1:8799/v1
LOCAL_MODEL_ID=mock
SLACK_API_URL=http://127.0.0.1:8799/slack
DEV_ALLOW_LOCAL_URLS=1

rm -rf apps/agent/.wrangler/state && bun run --cwd apps/agent db:migrate
bun run mock &                       # terminal 1
REMOTE_BINDINGS=0 bun run dev        # terminal 2
bun run e2e                          # terminal 3
```

Never set `SLACK_API_URL` or `DEV_ALLOW_LOCAL_URLS` on a deployed Worker.

## License

Apache-2.0. See [LICENSE](LICENSE).
