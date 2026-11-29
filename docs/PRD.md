# tier2-agent: PRD

Status: v1 built (2026-11-29). Passes about 100 end-to-end checks against local mocks; not yet deployed or tried with a live Slack workspace or real model.

## 1. One line

Deploy your team's own AI agents to Cloudflare in one command. Each agent has its own persona, memory, tools, sandbox and Slack bot, and you manage them from a web console that ships in the same Worker.

## 2. Why this exists

Tier2's support agent is a general-purpose agent harness wearing a support uniform. Underneath the tickets, verdicts and evidence contract is a small runtime that has been tuned in production for months. It covers:

- an agent that lives in Slack
- a sandbox it can install anything into
- memory that persists across conversations without letting strangers write to it
- MCP connectors reached through one token-cheap dispatcher
- scheduled work
- an "open loop" that stops the agent ending a turn with "I need X" when it could get X itself

Teams that want "our own agent in Slack" today have three bad options:

1. **Hosted assistants** (ChatGPT Teams, Claude for Slack, Glean). They are not yours: no shell, no custom tools, no control over memory, per-seat pricing.
2. **Self-hosted harnesses** (OpenClaw, Hermes). They are powerful, but they run as a long-lived VM or container per agent. That means 2 GB of RAM idling, plus Fly or Docker to operate, and a single-user personal-assistant shape.
3. **Frameworks** (Flue, the Agents SDK, Mastra). These are excellent building blocks, but they are a weekend of glue away from an agent your team can talk to.

tier2-agent is option 4: the glue, done once and done well, on the cheapest serverless substrate available. Agents cost nothing while idle (Durable Objects hibernate, sandboxes sleep). There is one `wrangler deploy` and no servers.

## 3. Principles

1. **One Worker, one deploy.** The agent runtime, HTTP API, Slack ingress, cron and console UI are a single Cloudflare Worker. `bun run deploy` is the whole operations story.
2. **Cloudflare-native storage only.** D1 for config and memory, Durable Objects for conversations (Flue owns this), Containers for the sandbox. No Postgres, Supabase or Redis. Fork it, deploy it, and you own every byte.
3. **Light harness.** Flue does the agent loop. We add only what production taught us: persona, memory, the open loop, budgets, connectors, channels and schedules. If Flue grows a feature, we delete ours.
4. **Token discipline is a feature.** Tools mount only when they can be used. MCP is one dispatcher, not 40 schemas. Memory is tail-capped and searched on demand. Every rule here is a measured Tier2 lesson (§13).
5. **Safe by default, not by convention.** Credentials are sealed at rest and never enter the sandbox. Facts learned from untrusted content are quarantined until a human approves them. Each agent's Slack bot only answers its own workspace.
6. **Zero keys to start.** The default model is Workers AI (`cloudflare/@cf/moonshotai/kimi-k2.6`), which needs no API key. Anthropic, OpenAI, OpenRouter and others are one secret away.
7. **General purpose.** Nothing about tickets, customers, verdicts or support. Personas make an agent specific, and the harness stays generic.

## 4. Non-goals (v1)

- **Being a help desk.** No tickets, inboxes, draft approval, verdicts, evidence contract or customer widget. Those stay in Tier2.
- **Multi-tenant SaaS.** One deployment is one team (a workspace) with many agents. There are no tenants, billing or plan entitlements. Someone can host it for others by deploying it once per customer.
- **Model hosting or fine-tuning.**
- **Autonomous self-modification.** The agent can propose memory. It cannot silently rewrite its own persona or instructions (see §9.3).
- **Every chat platform at launch.** v1 ships Slack, web chat and an HTTP API. Discord, Telegram and email follow behind the same channel interface (§14).

## 5. Users and jobs

| Who | Job |
|---|---|
| **Builder** (deploys it) | "Fork, set two secrets, deploy, and have a working agent in Slack in under 15 minutes." |
| **Team member** (talks to it) | "@mention the agent in a thread or DM it. It does the work (searches, runs code, uses our tools) and answers in the thread. It remembers what we told it last week." |
| **Admin** (shapes it) | "Create a second agent with a different persona and model, give it our Linear MCP and a daily 9am digest job, and review what it wants to remember." |
| **Developer** (extends it) | "Add a custom tool or skill in TypeScript, or call an agent from our own backend over HTTP." |

### Core user stories (v1 acceptance)

1. As a builder, I run `bun install && bun run setup && bun run deploy`. I open the Worker URL, enter the setup token, create my owner account, and land on an empty Agents page with a "Create agent" call to action.
2. As an admin, I create an agent from a persona template (General assistant, Engineer, Researcher, Ops, Writer, Chief of staff). I can edit its name, persona, model, sandbox mode and enabled tools.
3. As an admin, I connect an agent to Slack. The console generates a Slack app manifest with the right URLs and scopes. I create the app from the manifest, paste the bot token and signing secret, and click "Test". The agent posts a hello in a channel I pick.
4. As a team member, I @mention the agent in a channel. It reacts ⏳, works, replies in the thread, and removes the reaction. Follow-ups in that thread continue the same conversation. A DM works the same way without needing a mention.
5. As a team member, I chat with any agent in the console. I see streaming text, reasoning, and each tool step with its input and output. Slack conversations are viewable read-only in the same view.
6. As a team member, I ask the agent to "remember that deploys freeze on Fridays". It is written to memory and recalled next week in a different thread.
7. As an admin, I see facts the agent learned while reading web pages or MCP results in a Review queue. I approve, edit or reject each one, and rejected facts never reach the prompt.
8. As a team member, I ask "every weekday at 9am, post a summary of open PRs to #eng". A schedule is created, visible and cancellable in the console, and it runs on time.
9. As an admin, I add an MCP server (URL plus header auth or OAuth). The agent can list and call its tools. Credentials are sealed in D1 and never shown again.
10. As a developer, I create an API key for an agent. I `POST /api/v1/agents/:id/messages` with `wait=true` and get the reply text back.
11. As an admin, I see every conversation across agents with channel, last activity, tokens and cost.

## 6. Architecture

```
                         ┌──────────────────────── one Cloudflare Worker ───────────────────────┐
 Browser ──── /  (SPA) ──┤  Static assets (apps/agent/web build)                                │
          ── /api/* ─────┤  Hono app.ts ── auth (cookie session | API key | CF Access)          │
          ── /agents/* ──┤     ├─ /api/*            console REST (agents, memory, skills, ...)   │
 Slack ── /channels/ ────┤     ├─ /agents/assistant  Flue agent router (chat + stream, guarded)  │
          slack/:agentId │     ├─ /channels/slack/:agentId/events   verified, per-agent secret   │
 Backend ── /api/v1/* ───┤     └─ /api/v1/agents/:id/messages      API-key channel               │
 Cron (every minute) ────┤  scheduled() ── claim due schedules ── dispatch(Assistant)           │
                         │                                                                      │
                         │  Assistant ('use agent', one DO per conversation, Flue-generated)     │
                         │    persona · memory · open loop · budget · tools · skills · MCP      │
                         │    useSandbox(cloudflare | e2b | none)                                │
                         └──────┬────────────────────┬───────────────────────┬──────────────────┘
                                │                    │                       │
                          D1 (tier2_agent)     Sandbox DO + Container   Workers AI / provider APIs
                          config, memory,      (per conversation,       MCP servers, Slack API,
                          schedules, sessions  sleeps when idle)        Parallel search
```

### 6.1 Key decisions

| Decision | Choice | Why |
|---|---|---|
| Agent runtime | **Flue** (`@flue/runtime`, Apache-2.0, by the Astro team) | Already what Tier2 runs. It gives durable conversations in DOs, the hooks model, skills, subagents, compaction, SSE streaming and a React client. |
| One agent function, many agents | A single `Assistant` agent. The configured agent is chosen by the **conversation id prefix** (`<agentId>~<rest>`) | Adding an agent is a D1 row, not a deploy or a DO migration. Flue generates one DO class, and conversations stay isolated per DO. |
| Agent config at render time | Loaded in `useAgentStart` into persistent state on every delivery. Every dispatcher also puts the full config in `initialData` (`seedWithConfig`) | Flue renders are pure, and it builds the first turn's model and tool set before `useAgentStart` runs. Without the seed, the first message of every new conversation ran with no tools (caught in the smoke test). Config edits apply from the next message. |
| Sandbox | **Cloudflare Sandbox** (Containers) by default, **E2B** optional, **none** allowed. Chosen per agent | Pure Cloudflare by default. E2B covers heavier workloads (our adapter is production-hardened). "none" covers chat-only agents and the Free plan. `@cloudflare/sandbox` is pinned to 0.12.x: 1.0 replaced the `getSandbox` API that Flue's `cloudflareSandbox()` adapter expects. |
| Local and test models | `LOCAL_MODEL_URL` registers a `local` provider for any OpenAI-compatible endpoint (Ollama, LM Studio, vLLM). `scripts/mock-services.ts` mocks the model, the Slack Web API and an MCP server, and `scripts/e2e.ts` drives about 100 end-to-end checks against them | The whole product is testable with no key, no Slack workspace and no spend. |
| Storage | **D1** for everything we own | Single binding, SQL, free tier, migrations via wrangler. |
| UI | **Vite + React 19 SPA** with TanStack Router and Query, **Tailwind 4**, served as Worker static assets | No SSR server needed. Same origin as the API, so there is no CORS and the session is a cookie. |
| Auth | Email + password (PBKDF2, WebCrypto) with an HMAC-signed session cookie. Optional **Cloudflare Access** mode | No external auth dependency. Access gives SSO for teams already on Zero Trust. |
| Slack | **One Slack app per agent**, created from a generated manifest, single workspace | Each agent gets its own name and avatar in Slack ("have their own agent"). No OAuth distribution, app review or installation table. |
| MCP | **One `mcp` dispatcher tool** (`list_servers` / `list_tools` / `call`) over our MCP client. Not Flue's `useMcpConnection` | `useMcpConnection` mounts every tool schema into every prompt. In Tier2 that measured tens of thousands of tokens per turn (§13). |
| Schedules | D1 rows plus a **Worker cron trigger every minute** that claims due rows with a conditional UPDATE | Lighter than a scheduler DO. Claims are race-safe because the UPDATE change count is the lock. |
| Web search | Parallel's free Search MCP, with DuckDuckGo HTML as fallback | Key-free and production-proven in Tier2. |

## 7. Concepts

- **Workspace**: the deployment. It has members and holds all agents.
- **Agent**: a configured persona. It has an id (slug), name, avatar/emoji, persona (system prompt), model, thinking level, sandbox mode, enabled tool groups, skills, memory, connectors, channels and schedules.
- **Persona template**: a starter persona shipped in code (`apps/agent/src/personas/*.ts`), copied into the agent on creation and freely editable afterwards.
- **Conversation**: one Flue DO instance. Ids:
  - `<agentId>~web~<uuid>` for console chat
  - `<agentId>~slack~<team>~<channel>~<threadTs>` for a Slack thread
  - `<agentId>~slack~<team>~<dmChannel>` for a Slack DM
  - `<agentId>~api~<key-chosen id>` for the API
  - `<agentId>~sched~<scheduleId>` for a schedule (one continuing conversation per schedule, so it remembers last run's output)
- **Channel**: where a conversation's messages come from and where replies go (`web`, `slack`, `api`, `schedule`).
- **Memory**: per-agent markdown files (`MEMORY.md`, `TEAM.md`, plus any `notes/*.md`) and individual **facts** with provenance and review status.
- **Skill**: an Agent Skills-format procedure (name, description, instructions), stored per agent in D1 and progressively disclosed.
- **Connector**: an MCP server attached to an agent, with sealed credentials.
- **Schedule**: a prompt with a cron expression or a one-shot time. It runs into a conversation and may post its result to a Slack channel.

## 8. The harness (what the agent function composes)

`apps/agent/src/agents/assistant.ts` composes these hooks in order:

1. **`useAgentConfig()`** parses the agent id from `props.id`. In `useAgentStart` it reloads the agent row, skills, connectors summary and memory files from D1 into persistent state. Render reads state and falls back to the `initialData` snapshot.
2. **`useModel(config.model, { thinkingLevel, compaction })`**.
3. **`usePersona(config)`** adds the persona prompt, plus a short runtime preamble: date and time in the workspace timezone, the channel, and who is speaking.
4. **`useMemory(files)`** loads authored files head-capped at 8k characters. `MEMORY.md` is tail-capped at 6k characters, because it is append-ordered and the newest entries matter most. Everything older is reachable through `memory_search`. (Ported from Tier2 `hooks/use-memory.ts`.)
5. **`useOpenLoop()`** tracks a harness-owned task (goal, follow-ups, last status, handed-over) across turns. The finish hook sends one continuation push-back per human turn if the task is open and nothing was handed over. `mark_task_complete` closes the task. (Ported from Tier2 `hooks/use-open-loop.ts`.)
6. **`useBudget()`** caps tool calls per unit of work (default 60) and session minutes (default 30). There is also a retry-loop detector: five identical consecutive tool calls trigger a push-back. Budgets reset when the previous task closed or after 20 minutes of idleness. (Ported from `lib/budget.ts` and the finish logic.)
7. **`useSandbox()`**, mounted only when `config.sandbox !== 'none'`. It brings Flue's `bash/read/write/edit/grep/glob`. Cloudflare uses `getSandbox(env.Sandbox, conversationId)`. E2B uses the ported adapter, with the sandbox id in persistent state.
8. **Tools**, mounted per enabled tool group (§9.2) through one wrapper, `useWorkspaceTool`. The wrapper writes a session activity row (tool name, duration, error) and enforces the budget.
9. **Skills**: built-in skills for each enabled group, plus the agent's own D1 skills.
10. **Reply delivery** (`useAgentFinish`). Flue's finish hook sees tool calls but not the reply text, so Slack conversations (and schedules that post to Slack) answer through a `reply` tool. If a turn ends without calling it, the finish hook pushes the model back once ("Nothing has reached Slack yet"). If it still has not replied, it posts "I stopped before I had anything to send you." Then the ⏳ reaction is removed. Console and API conversations read the final text from the Flue stream directly.
11. **Usage** (`useResponseFinish`). Cumulative tokens and cost go to persistent state and to the `sessions` row.

## 9. Features

### 9.1 Agents and personas

- CRUD in the console. The id is a slug, immutable after creation.
- Fields:
  - `name`, `emoji`, `description`
  - `persona` (markdown)
  - `model` (free text with suggestions)
  - `thinking_level`
  - `sandbox` (`cloudflare | e2b | none`)
  - `tools` (enabled groups)
  - `timezone`
  - `budget_tool_calls`, `budget_minutes`
  - `enabled`
- **Persona templates (v1):**
  - **General assistant**
  - **Engineer**: sandbox on, GitHub via `gh` in the sandbox, code-first
  - **Researcher**: web-first, cites sources
  - **Ops / on-call**: terse, checklists, schedules
  - **Writer**: drafts, edits, style
  - **Chief of staff**: summaries, follow-ups, schedules
- **Acceptance:** creating an agent from a template and sending "hi" in the console returns a reply in the persona's voice with no other setup.

### 9.2 Tool groups

| Group | Tools | Notes |
|---|---|---|
| `memory` (always on) | `memory_read`, `memory_write`, `memory_search`, `remember_fact` | `remember_fact` writes one fact row. Status is `approved` only in a trusted session (§9.3), otherwise `proposed`. |
| `task` (always on) | `mark_task_complete` | Closes the open loop. Refused unless something was handed over. |
| `web` | `web_search`, `web_fetch` | Key-free. Results are fenced as untrusted, and the session is marked tainted. |
| `sandbox` | Flue built-ins (`bash`, `read`, `write`, `edit`, `grep`, `glob`) | Mounted only if `sandbox != none`. Root is allowed (the sandbox is ours, §10). |
| `schedule` | `schedule_task`, `list_schedules`, `cancel_schedule` | Cron or one-shot. The target defaults to the current Slack channel or thread. |
| `slack` | `slack_send_message`, `slack_read_history`, `slack_react`, `slack_upload_file` | Mounted only on Slack conversations, and scoped to this agent's bot token and the bound channel unless the agent is told a channel id. |
| `mcp` | `mcp` (dispatcher) | Mounted only if the agent has connectors. The prompt carries one catalog line per server. |
| `subagent` | `task` with a `general` subagent | Flue built-in delegation for parallel research. |

### 9.3 Memory and the poisoning defense

- **Storage.** `memory_files(agent_id, path, content, updated_at, updated_by)` and `memory_facts(id, agent_id, content, source, provenance, status, created_at, reviewed_by, reviewed_at)`.
- **Prompt.** `MEMORY.md` is assembled from approved facts (newest last), then tail-capped. `TEAM.md` and the other authored files are injected head-capped. `notes/*` are search-only.
- **Trust rule (ported from Tier2 `isUntrustedMemorySession`).** A fact is auto-approved only when both of these hold:
  1. the speaker is a workspace member: console chat by a logged-in member, or Slack from the agent's own workspace
  2. the session has read nothing third-party in this unit of work: no `web_*`, no `mcp`, no Slack history from other channels

  Anything else lands as `proposed`. The model's own `source` text can only make a fact stricter, never looser.
- **Review queue.** The console's Memory tab shows proposed facts with their provenance (which conversation, which tool tainted it). Each can be approved, edited (editing promotes it) or rejected. Rejected facts are kept for audit and are never injected.
- **Acceptance:** a fact written right after a `web_fetch` appears in Review and is not in the next conversation's prompt. Once approved, it is.

### 9.4 Channels

**Web chat (console).** It uses `@flue/react` `useFlueAgent` against `/agents/assistant/<conversationId>`, guarded by the session cookie. It shows the conversation list per agent, a new chat, streaming text, collapsible reasoning, tool steps (name, input, output, duration, error) and attachments (images and PDFs). Slack, API and schedule conversations open read-only in the same view.

**Slack.**
- One app per agent. Endpoints:
  - `/channels/slack/<agentId>/events`, which is v1's only one
  - `/channels/slack/<agentId>/interactions`, reserved for approval buttons in v1.1
- The signature is verified against the agent's own signing secret (HMAC-SHA256 over `v0:ts:body`, a 5-minute window, constant-time compare).
- Events:
  - `app_mention` and `message.im` dispatch.
  - `message.channels` in a thread the agent is already in also dispatches (so follow-ups don't need re-mentioning).
  - Bot messages, edits and the agent's own messages are ignored.
- **Idempotency.** `event_id` is the dispatch `idempotencyKey`. Slack retries with `x-slack-retry-num` are acknowledged.
- **UX.** ⏳ reaction on receipt and removed on finish. Optional `assistant.threads.setStatus` "is thinking…" in DMs. Slack mrkdwn is converted to markdown inbound and markdown to mrkdwn outbound.
- **Workspace pinning.** The first verified event's `team_id` is recorded. Events from any other team are refused.
- **Images.** Image files attached in Slack are downloaded with the bot token and forwarded as attachments (5 MB cap each).
- **Setup UX.** The console generates the manifest JSON (bot scopes, event subscriptions, request URL), links to `api.slack.com/apps?new_app=1&manifest_json=…`, then offers fields for the bot token and signing secret, a "Test" channel picker and a status chip.

**HTTP API.**
- `POST /api/v1/agents/:id/messages` with `{ text, conversationId?, wait?: boolean, attachments? }`.
- Auth is `Authorization: Bearer t2a_…`: a per-agent key, stored as its SHA-256 hash.
- Returns `{ conversationId, submissionId }`, plus `{ reply }` when `wait=true` (60s cap, otherwise `202` with the stream URL).
- `GET /api/v1/agents/:id/conversations/:cid` returns the materialized history.

### 9.5 Schedules

- Table: `schedules(id, agent_id, prompt, cron, timezone, run_at, next_run_at, target_json, status, last_run_at, last_status, last_error, created_by, created_via)`.
- Cron uses five standard fields (minute, hour, day of month, month, day of week) with `*`, lists, ranges and steps, evaluated in the schedule's timezone. One-shot uses `run_at`.
- The Worker `scheduled()` handler runs every minute:
  1. It claims rows with `UPDATE … SET status='running', lease_until=? WHERE id=? AND status='active' AND next_run_at<=?`.
  2. It dispatches `kind:'signal', type:'schedule.run'` to `<agentId>~sched~<id>` with the target in attributes.
  3. It computes `next_run_at`.
  4. A crashed run's lease expires after 15 minutes and the row is reclaimed.
- **Delivery.** The final text is posted to `target.slack.channel` (and thread) if one is set. It is always visible in the console conversation.
- **Console.** List, create, edit, pause, delete and "Run now" for each agent, plus a global view.

### 9.6 Connectors (MCP)

- Auth modes:
  - **Header**: arbitrary headers, sanitized (port of `packages/mcp/headers.ts`)
  - **OAuth 2.1**: discovery, dynamic client registration, PKCE and refresh, ported from `packages/mcp/oauth.ts`. The callback is `/api/connectors/oauth/callback`
  - **None**
- **URL validation.** HTTPS only, and no private, loopback or link-local hosts (`validateMcpUrl`).
- **Credentials.** Sealed with AES-GCM under `SECRET_KEY` (the `secret-box.ts` port), and opened only inside the Worker at call time.
- **Tool catalog.** Cached in `connector_tools` on connect and on "Refresh".
- **Dispatcher limits.** The `mcp` tool caps the fetched bytes at 256 KB and the visible bytes at 12 KB per call and 64 KB per unit of work. Sessions are reused for 60 seconds. Output is fenced as untrusted and the session is tainted.

### 9.7 Sessions and usage

- `sessions(id, agent_id, channel, title, started_by, started_at, last_active_at, turns, tokens_in, tokens_out, cost_usd, status, last_error)`. The row is upserted on agent start and finish. The title is the first 80 characters of the first human message.
- Tool activity is not duplicated into D1. The Flue conversation stream is the transcript of record and the console reads it directly.
- **Console.** A global Conversations page with filters (agent, channel), plus the per-agent list in the chat sidebar. It shows totals per agent for 7 and 30 days.

### 9.8 Console UI

The information architecture is a left sidebar with:

```
Agents            (cards: emoji, name, model, channels status, last active)
  └ <agent>
      Chat        (conversation list + thread)
      Settings    (identity, persona, model, sandbox, tools, budgets)
      Memory      (Files · Facts · Review(n))
      Skills
      Connectors
      Channels    (Slack setup + API keys)
      Schedules
Conversations     (all agents)
Workspace         (members, timezone, setup checklist)
```

- **Design.** Neutral ink with one accent (jade), the Inter or system font stack, 4 px spacing grid, light by default with dark mode via `prefers-color-scheme`. Small token layer in `apps/agent/web/styles.css`, with primitives in `apps/agent/web/components/ui/*`.
- **Copy rules.** No em dashes or en dashes in UI copy (an inherited Tier2 rule).
- **Empty states always say the next action.** Examples: "No agents yet. Create one from a persona." and "Not connected to Slack. Generate a manifest."

### 9.9 Auth and members

- **First run.** If there are no users, `/setup` requires `SETUP_TOKEN` (a Worker secret printed by `bun run setup`) and creates the owner.
- **Login.** Email and password. The session cookie is `t2a_session`: HMAC-SHA256 under `SECRET_KEY`, `HttpOnly; Secure; SameSite=Lax`, valid for 30 days, and revocable through the `user_sessions` table.
- **Roles.**
  - `owner`: everything
  - `admin`: manage agents, connectors, channels and members
  - `member`: chat with agents, view conversations, propose memory edits
- **Members.** The owner or an admin creates a member with a one-time password shown once. The member sets their own password on first login.
- **Cloudflare Access mode** (`CF_ACCESS_TEAM_DOMAIN` + `CF_ACCESS_AUD`). The `Cf-Access-Jwt-Assertion` header is verified against the team JWKS. The email maps to a user, auto-created as `member` (or `owner` if they are the first user).
- **CSRF.** State-changing `/api/*` requests require `Content-Type: application/json` and a same-origin `Origin` header.

## 10. Security model

| Asset | Protection |
|---|---|
| Model provider keys | Worker secrets. Never in D1, never in the sandbox. |
| Slack bot tokens and signing secrets, MCP credentials | AES-GCM sealed in D1 under `SECRET_KEY` (key rotation: `SECRET_KEY_PREVIOUS` is also tried on decrypt). Opened only in the Worker. Never returned by the API (the UI shows `••••` plus a "replace" action). |
| The sandbox | Holds no credentials. It is a disposable VM or container per conversation. The agent may `sudo`. The blast radius is the sandbox and whatever the public internet allows. Optional egress allowlisting is a v1.1 item (E2B `allowOut` is already implemented in Tier2's adapter). |
| Conversation access | `/agents/assistant/*` requires a session. Members can read all conversations in the workspace (one team, by design). API keys can only touch `<theirAgent>~api~*` ids. |
| Slack ingress | Per-agent signature verification, a 5-minute replay window, a pinned `team_id`, and `event_id` idempotency. |
| Prompt injection | Web, MCP and Slack-history content is fenced with a nonce and scanned with `detectInjection`. The session is tainted, so its memory writes are quarantined. |
| Secrets in output | `redactText` runs on tool output before it enters the context (tokens, JWTs, `xox*`, `sk-`, DSN passwords). |
| SSRF | MCP URLs are validated (no private hosts). `web_fetch` goes through Parallel and DuckDuckGo, not arbitrary fetches from the Worker. |

## 11. Data model (D1, `apps/agent/migrations/0001_init.sql`)

- `users(id, email UNIQUE, name, password_hash, role, must_change_password, created_at)`
- `user_sessions(id, user_id, created_at, expires_at, revoked_at)`
- `settings(key PRIMARY KEY, value)`: workspace name, timezone, setup state
- `agents(id PRIMARY KEY, name, emoji, description, persona, model, thinking_level, sandbox, tools_json, timezone, budget_tool_calls, budget_minutes, enabled, created_at, updated_at)`
- `agent_secrets(agent_id, kind, ciphertext, iv, updated_at, PRIMARY KEY(agent_id, kind))`: `slack_bot_token`, `slack_signing_secret`
- `slack_channels(agent_id PRIMARY KEY, team_id, bot_user_id, app_id, status, last_event_at)`
- `memory_files(agent_id, path, content, updated_at, updated_by, PRIMARY KEY(agent_id, path))`
- `memory_facts(id PRIMARY KEY, agent_id, content, source, provenance_json, status, created_at, reviewed_by, reviewed_at)`
- `skills(agent_id, name, description, instructions, enabled, updated_at, PRIMARY KEY(agent_id, name))`
- `connectors(id PRIMARY KEY, agent_id, name, url, auth_type, ciphertext, iv, status, last_error, created_at, updated_at)` plus `connector_tools(connector_id, name, description, input_schema_json)` plus `oauth_states(state PRIMARY KEY, connector_id, verifier, created_at)`
- `schedules(...)` as in §9.5
- `sessions(...)` as in §9.7
- `api_keys(id PRIMARY KEY, agent_id, name, key_hash UNIQUE, prefix, created_by, created_at, last_used_at, revoked_at)`
- `slack_events(event_id PRIMARY KEY, received_at)`: a dedupe backstop, pruned by cron after 1 day

## 12. Developer experience

```bash
git clone … && cd tier2-agent
bun install
bun run setup             # generates SECRET_KEY + SETUP_TOKEN into .dev.vars, applies local migrations
bun run dev               # vite dev (Worker + console, local D1, no Docker: containers are off in dev)
bun run setup --remote    # creates the D1 database, writes its id, uploads the secrets
bun run deploy            # remote migrations, build, wrangler deploy
```

- **Plan requirements.** Workers Free works for chat-only agents (`sandbox: none`). Cloudflare Sandbox needs Workers Paid plus Docker locally to build the image. The README states this in the first screen.
- **Extending.** Add a tool in `apps/agent/src/tools/`, register it in a tool group in `tools/registry.ts`, and done. Add a built-in skill as `apps/agent/src/skills/<name>/SKILL.md`. Add a persona as a file in `personas/`.
- **Tests.** `bun test` for pure modules (cron, memory trust, budget, open loop, Slack verify and format, secret box, auth crypto, redaction, MCP client). Typecheck covers the Worker and the console.
- **Dev under Bun.** Workers AI is reached through a remote binding, which Bun's fetch cannot carry. `vite.config.ts` switches remote bindings off under Bun, so local dev uses a provider key or `LOCAL_MODEL_URL`. The Cloudflare Vite plugin, Vite and wrangler are pinned to the versions Tier2 runs, because the latest plugin failed to start under Bun.

## 13. Lessons carried over from Tier2 (why the harness looks like this)

Every one of these was measured in production. Each is preserved in code comments at the port site.

1. **Mount tools only when usable.** Thirty mounted tools cost 82-102k input tokens per turn on hosted sessions, and an unmounted tool cannot be misused.
2. **MCP through one dispatcher.** 150 KB of MCP output across 8 turns became 4.7M context tokens ($1.63 for one session). Results are capped visibly and the budget is per unit of work.
3. **Tail-cap append-ordered memory.** Head truncation kept the oldest facts and dropped the newest.
4. **The open loop.** Without a harness-owned task, "I need the song file" ended four turns in a row. One push-back per human turn fixes it without loops.
5. **Budgets reset per unit of work, not per thread.** A long-lived Slack DM hit "session time limit" forever, 55 minutes after its first message.
6. **Provenance text is not a gate.** A model steered by untrusted text could write `source: own analysis`. Trust is derived from what code recorded about the session.
7. **Never leave a teammate in silence.** An empty or refused turn still posts a line and removes the ⏳.
8. **Lazy sandboxes.** Merely mounting a sandbox can spawn a VM during init, so mount it only for agents that use it.
9. **Default model price check.** "Small" is not "cheap". Measure the tail before swapping models.

## 14. Phases

**v1 (this build)**
- Single Worker plus SPA, D1 schema, auth (password plus optional CF Access), members.
- Agents CRUD, 6 persona templates, model, thinking level, sandbox mode, tool groups, budgets.
- Harness: persona, memory, open loop, budget, usage, reply delivery.
- Tools: memory, task, web, sandbox (Cloudflare and E2B), schedule, Slack, MCP dispatcher, subagent.
- Channels: web chat, Slack (per-agent app, manifest generator, test), HTTP API with keys.
- Schedules with cron and one-shot, Worker cron claim loop.
- Connectors: header, OAuth, none.
- Console: Agents, Chat, Settings, Memory (files, facts, review), Skills, Connectors, Channels, Schedules, Conversations, Workspace.
- README, deploy guide, `AGENTS.md` for contributors, Apache-2.0 license.

**v1.1**
- Approval gates (Flue pattern) with Slack buttons and console cards for tools marked `requires_approval`.
- Discord and Telegram channels behind the same `ChannelAdapter`.
- Sandbox egress allowlist (port `lib/egress.ts`).
- Semantic memory search (Workers AI embeddings in D1, brute-force cosine).
- Inbound webhooks as triggers (`POST /api/v1/agents/:id/hooks/:hookId`).
- Per-agent spend caps (AI Gateway metadata plus a daily budget check).

**v2**
- Agent-to-agent delegation across configured agents (Flue subagents bound to another agent's persona).
- Skill marketplace import (Agent Skills repos via URL).
- An evals harness (port Tier2 `eval/` as a generic replay harness).
- An optional Postgres mirror for teams that want SQL analytics.

## 15. Open-source release checklist

- [ ] License: **Apache-2.0** (matches Flue). Add `LICENSE` and `NOTICE`.
- [ ] No Tier2 secrets, tenant names, customer data or internal URLs (the self-hosted E2B domain, Supabase project ids) anywhere in history. The repo is fresh, so it has no inherited history.
- [ ] `bun run secret-scan` passes (port of Tier2 `scripts/secret-scan.ts`).
- [ ] README: a 15-minute quickstart, a plan requirements table, screenshots, architecture and an "extending" section.
- [ ] A Deploy to Cloudflare button (template repo).
- [ ] `SECURITY.md` with a disclosure contact.
- [ ] CI: typecheck, test and build on PRs.
- [ ] Rename decision: `tier2-agent` keeps the brand attached. Revisit before going public.

## 16. Extraction map (Tier2 → tier2-agent)

| Tier2 source | Destination | Action |
|---|---|---|
| `packages/mcp/src/*` | `packages/mcp/src/*` | **Copy** (generic; rename the scope) |
| `packages/security/src/{secret-box,redaction,untrusted}.ts` | `packages/security/src/*` | **Copy and adapt** (env-driven key names, generic fence copy) |
| `packages/copy/src/index.ts` (`fromSlackMrkdwn`, `stripLongDashes`) | `apps/agent/src/channels/slack/format.ts` | **Port** |
| `apps/agent/src/hooks/use-memory.ts` | `apps/agent/src/hooks/use-memory.ts` | **Port** (team profile instead of tenant) |
| `apps/agent/src/hooks/use-persona.ts` | `apps/agent/src/hooks/use-persona.ts` | **Rewrite** (no customer guard; runtime preamble) |
| `apps/agent/src/hooks/use-open-loop.ts` | `apps/agent/src/hooks/use-open-loop.ts` | **Port** (drop diagnose/help modes) |
| `apps/agent/src/lib/budget.ts` + finish logic in `agents/support.ts` | `apps/agent/src/hooks/use-budget.ts` | **Port** |
| `apps/agent/src/lib/memory-merge.ts`, `memory-facts.ts` | `apps/agent/src/memory/*` | **Port** (D1 instead of Supabase) |
| `apps/agent/src/tools/memory-tools.ts` | `apps/agent/src/tools/memory.ts` | **Rewrite** on the D1 store |
| `apps/agent/src/tools/web-search.ts` | `apps/agent/src/tools/web.ts` | **Copy and adapt** (Flue 2.3 result envelope) |
| `apps/agent/src/tools/mcp.ts`, `lib/mcp-registry.ts` | `apps/agent/src/tools/mcp.ts`, `connectors/*` | **Port** (D1 registry, no proxy service) |
| `apps/agent/src/tools/schedule-task.ts`, `db/scheduled-tasks-store.ts`, `scheduler/*` | `apps/agent/src/schedules/*` | **Rewrite** (cron trigger, cron expressions) |
| `apps/agent/src/tools/slack-actions.ts`, `send-message.ts`, `send-file.ts` | `apps/agent/src/tools/slack.ts` | **Rewrite** (per-agent token, no ticket routing) |
| `apps/agent/src/routes/slack.ts` (signature verify, event filtering) | `apps/agent/src/channels/slack/*` | **Port** the verification; **drop** reviewer, correction and ticket flows |
| `apps/agent/src/sandbox/e2b-adapter.ts` | `apps/agent/src/sandbox/e2b.ts` | **Copy and adapt** (template and domain from env, egress off) |
| `apps/web/src/components/agent-thread.tsx`, `RichMarkdown.tsx` | `apps/agent/web/components/{Chat,Markdown}.tsx` | **Rewrite** in the same spirit (drop evidence and diagnosis parts) |
| `apps/web/src/components/integrations/{SlackPanel,ConnectorPanels}.tsx` | `apps/agent/web/routes/agent-{channels,connectors}.tsx` | **Rewrite** (manifest flow; D1 API) |
| Everything ticket, diagnosis, evidence, playbook, runbook, billing, widget, policy, actions or broker | none | **Not extracted** |
