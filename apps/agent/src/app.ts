/**
 * The headless Worker's HTTP route map. The terminal uses the auth/admin and
 * per-agent bearer APIs; Slack uses its own signature-verified endpoint.
 */
import { Hono } from 'hono'
import { getDb } from './env.ts'
import { getAgent } from './db/agents.ts'
import { parseConversationId } from './lib/ids.ts'
import { requireUser, type AppVariables } from './auth/middleware.ts'
import { setupAuthRoutes } from './api/auth.ts'
import { setupConsoleRoutes } from './api/console.ts'
import { setupV1Routes } from './api/v1.ts'
import { setupSlackRoutes } from './channels/slack/events.ts'
import { agentRouterFetch } from './agent-router.ts'
import { registerOptionalProviders } from './providers.ts'

registerOptionalProviders(process.env as Record<string, string | undefined>)

const app = new Hono<{ Variables: AppVariables }>()

app.get('/', (c) => c.json({ name: 'tier2-agent-harness', interface: 'terminal and Slack' }))
app.get('/health', (c) => c.json({ ok: true, ts: Date.now() }))

setupSlackRoutes(app)
setupV1Routes(app)
setupAuthRoutes(app)
setupConsoleRoutes(app)

// Conversations: signed-in members may read every conversation in the
// workspace (one team, by design) and may write only to console conversations.
// Slack, API and schedule conversations are read-only here.
app.all('/agents/assistant/*', requireUser, async (c) => {
  const rest = c.req.path.slice('/agents/assistant/'.length)
  const conversation = decodeURIComponent(rest.split('/')[0] ?? '')
  const ref = parseConversationId(conversation)
  if (!ref) return c.json({ error: 'Unknown conversation.' }, 404)
  if (!(await getAgent(getDb(), ref.agentId))) return c.json({ error: 'Agent not found.' }, 404)
  const isRead = c.req.method === 'GET' || c.req.method === 'HEAD'
  if (!isRead && ref.channel !== 'web') return c.json({ error: 'This conversation is read-only in the console.' }, 403)
  return agentRouterFetch(c.req.raw, c.env, c.executionCtx as any)
})

app.all('/api/*', (c) => c.json({ error: 'Not found.' }, 404))

export default app
