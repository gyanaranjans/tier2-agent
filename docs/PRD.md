# Harness architecture

Tier2 Agent Harness is one self-hosted Cloudflare Worker for one workspace. The repository and deployment are intended for terminal or Slack use only. Each installation creates its own native D1 database and its own Durable Object instances. There is no application-level tenant registry, proprietary ticketing data, or external database dependency.

## Data and routing

- The terminal provisions users, agents, keys, and Slack configuration through authenticated admin APIs. Its conversation API uses an agent-scoped bearer key. The key is hashed in D1; it is not an admin credential.
- Slack sends signed events to `/channels/slack/:agentId/events`. An installation pins each agent to the configured Slack workspace and deduplicates Slack events in D1. Threads and DMs address independent conversations.
- One Durable Object per conversation keeps live execution, its transcript and resumable agent state. Cloudflare cron triggers claim due schedules from D1 and dispatch them to the same agent runtime.
- D1 groups workspace users and sessions, agent configuration and encrypted connector/Slack secrets, Slack channel state and event IDs, reviewed memory and skills, optional MCP connector metadata and OAuth handoffs, scheduled tasks, conversation summaries and usage, and hashed agent API keys. Usage estimates are telemetry; the harness has no billing or subscriptions.
- The default model runs on Workers AI. External inference and optional E2B or Cloudflare Containers are opt-in. External inference sends the configured prompts and necessary tool results to that provider. The harness does not inject API credentials into sandboxes.

The runtime uses Flue, and the Worker API uses Hono. Admin endpoints may retain compatibility names from earlier versions; they do not serve HTML or bundle a web client.
