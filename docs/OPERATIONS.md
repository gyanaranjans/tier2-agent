# Operating the harness

## Cost and optional tools

[Runtimes and limits](https://developers.cloudflare.com/workers/platform/pricing/) are separate from [Durable Object limits](https://developers.cloudflare.com/durable-objects/platform/pricing/), [D1](https://developers.cloudflare.com/d1/platform/pricing/), and [Workers AI inference](https://developers.cloudflare.com/workers-ai/platform/pricing/). Some Workers AI models, including Kimi K2.6, require Workers Paid. Schedules check for due work every minute, and inference, storage and other services still count toward their applicable quotas. Paid usage and third-party providers can charge separately.

- **No sandbox:** the default. Choose this unless you specifically need code execution.
- **E2B:** requires its own account and `E2B_API_KEY`, with separate pricing.
- **Cloudflare Sandbox:** opt in on Workers Paid. Install Docker and add the configuration below to `apps/agent/wrangler.jsonc`. Keep existing migrations intact. Select Cloudflare sandbox mode through the authenticated agent configuration once available; do not attach credentials to an agent sandbox.

```jsonc
"durable_objects": {
  "bindings": [{ "name": "Sandbox", "class_name": "Sandbox" }]
},
"containers": [
  { "class_name": "Sandbox", "image": "./Dockerfile", "instance_type": "standard-1", "max_instances": 10 }
]
```

## Use your own model API key

Model inference is separate from storage. The standard stack stores config, credentials, reviewed memory, schedules, activity metadata and keys in native D1, and conversation runtime state in native Durable Objects. There is one workspace per deployment. Member roles, agent boundaries and Slack workspace pinning are access controls, not SaaS multitenancy. There is no external database dependency.

The default model runs on Cloudflare Workers AI. If you opt into an external model, prompts and tool results needed for inference go to that provider. Use provider-issued API keys, not ChatGPT/Codex or Claude subscription sessions, browser cookies, or personal login tokens.

Run `bun run harness provider-connect openai` (or `anthropic`, `gemini`, `compatible`, `workers-ai`) for the exact setup commands. Like [OpenCode’s provider workflow](https://opencode.ai/docs/providers/), connecting credentials and selecting a model are separate steps. This command only prints instructions; it does not collect keys or change your account.

Run `bunx wrangler secret put` from `apps/agent`; enter the API key at its hidden prompt. Then set your agent's model from the root:

| Provider | Worker secret | Example selection |
|---|---|---|
| OpenAI | `OPENAI_API_KEY` | `bun run harness model assistant openai/gpt-5.5` |
| Anthropic | `ANTHROPIC_API_KEY` | `bun run harness model assistant anthropic/claude-sonnet-4-6` |
| Google Gemini | `GEMINI_API_KEY` | `bun run harness model assistant google/gemini-flash-latest` |
| OpenAI-compatible endpoint | `LOCAL_MODEL_URL`, `LOCAL_MODEL_ID`, and `LOCAL_MODEL_KEY` as needed | `bun run harness model assistant local/<your-model-id>` |

For an OpenAI-compatible server, use the HTTPS base URL (usually ending in `/v1`, not the full completions URL). The endpoint needs to be reachable from Cloudflare and support streaming chat completions and tool calling. Host and model credentials stay on the Worker. The special loopback HTTP opt-in is for local development only. Provider accounts and model availability are separate from the Cloudflare plan.

### Subscription sign-in

OpenAI documents [Sign in with ChatGPT for open-source projects](https://developers.openai.com/siwc/token-sharing-open-source). Treat its local/self-hosted integration as a separate follow-up: this Cloudflare Worker does not implement it, and hosted eligibility must be verified before adding it. Do not copy or replay application sessions. Claude hosted inference here uses an Anthropic API key, not a Claude subscription login; check the provider’s current rules before designing another auth flow.

## Run locally

```sh
bun install --frozen-lockfile
bun run setup
REMOTE_BINDINGS=0 bun run dev
```

In another terminal, set `TIER2_MODEL=local/<id>` for initial setup if using a local OpenAI-compatible model, or set a supported model provider and configure its key in the ignored `apps/agent/.dev.vars` file. For a loopback HTTP model endpoint, set `DEV_ALLOW_LOCAL_URLS=1` only in the ignored local configuration. The local harness endpoint is `http://127.0.0.1:5173`; use the local `SETUP_TOKEN` in that file and a distinct password. To use Workers AI in dev instead, put real Node.js ahead of Bun's Node shim, authenticate Wrangler and omit `REMOTE_BINDINGS=0`. Don't enable remote bindings when running the mock suite.

```sh
bun run harness setup assistant
bun run harness chat assistant
bun run test
bun run typecheck
bun run secret-scan
REMOTE_BINDINGS=0 bun run build
```

Set `TIER2_KEY_FILE` to choose a secure local file path. For noninteractive use, inject `TIER2_EMAIL`, `TIER2_PASSWORD`, `TIER2_WORKSPACE`, and `TIER2_SETUP_TOKEN` from a secrets source rather than putting their values in your command line or shell history. The Slack command also accepts `TIER2_SLACK_BOT_TOKEN` and `TIER2_SLACK_SIGNING_SECRET`. Chat accepts a message on stdin and uses the key file or `TIER2_AGENT_KEY`. Keep secrets and state out of shared build archives.

### Offline E2E

Use a fresh disposable checkout. In the ignored `apps/agent/.dev.vars`, set the variables below in addition to the generated local `SECRET_KEY`. Never copy these mock overrides to a deployed Worker.

```dotenv
SETUP_TOKEN=local-setup-token
LOCAL_MODEL_URL=http://127.0.0.1:8799/v1
LOCAL_MODEL_ID=mock
SLACK_API_URL=http://127.0.0.1:8799/slack
DEV_ALLOW_LOCAL_URLS=1
```

Run `bun run mock` and `REMOTE_BINDINGS=0 bun run dev` in separate terminals, then `bun run e2e` in a third. The suite exercises authentication, configuration, a mock model, signed Slack events, delivery, and scheduling without a Slack workspace or any model account.
