# AGENTS.md: tier2-agent

Self-hosted AI agents on Cloudflare: one Worker (Flue agents + Hono API + Slack + cron + React console), D1 for state. Product spec: [docs/PRD.md](docs/PRD.md).

## Layout

- `apps/agent/src/agents/assistant.ts`: the one Flue agent. It composes model, persona, memory, open loop, budget, sandbox, tools, skills and delivery.
- `apps/agent/src/harness/`: pure logic (open loop, budgets, memory caps). It has no Flue imports, so it can be unit tested.
- `apps/agent/src/tools/`: model-facing tools. `src/db/` holds the D1 stores. `src/api/` holds the console, auth and v1 routes. `src/channels/slack/` is Slack ingress and egress.
- `apps/agent/web/`: the console SPA (React, TanStack Router and Query, Tailwind tokens in `web/styles.css`).
- `packages/mcp`, `packages/security`: the MCP client and crypto/redaction/untrusted-content helpers.
- `apps/agent/migrations/`: D1 migrations, append-only.

## Invariants

- **No credential enters the sandbox.** Tokens are opened Worker-side, at call time only.
- **Memory trust is decided by code, never by model text.** `memory/trust.ts` looks at who was speaking and which tools ran. A model-written `source` can only make a fact stricter.
- **Mount a tool only where it can be used.** Every mounted tool costs prompt tokens on every turn.
- **The conversation id carries the agent id.** Never route by message content.
- **Slack is verified per agent** with that agent's own signing secret, and the workspace is pinned on first contact.
- **Wrangler DO migrations are append-only.** Never edit or reorder a deployed entry.

## Rules

- No em dashes or en dashes in user-visible copy (UI, Slack messages, prompts that shape replies).
- Console components use the token classes (`bg-surface`, `text-ink`, `border-line`, `bg-accent`...), never raw colors or inline styles.
- Changing agent behavior or an API means running `bun run e2e` against the mock services (see README) and, ideally, one real-model conversation.

```bash
bun install && bun run setup && bun run dev
bun run test && bun run typecheck && bun run secret-scan
```
