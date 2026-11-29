/**
 * The HTTP API channel. Authenticated with a per-agent key (`t2a_...`), which
 * can only reach its own agent's `~api~` conversations.
 *
 *   POST /api/v1/agents/:id/messages            { text, conversationId?, wait? }
 *   GET  /api/v1/agents/:id/conversations/:cid  materialized history
 */
import type { Context, Hono } from 'hono'
import * as v from 'valibot'
import { dispatch, init } from '@flue/runtime'
import { Assistant } from '../agents/assistant.ts'
import { getDb } from '../env.ts'
import { getAgent } from '../db/agents.ts'
import { findApiKey } from '../db/misc.ts'
import { conversationId, sha256Hex } from '../lib/ids.ts'
import { seedWithConfig } from '../runtime/config.ts'
import { parseBody } from './validate.ts'
import { agentRouterFetch } from '../agent-router.ts'

const CALLER_ID = /^[A-Za-z0-9_.:-]{1,120}$/

async function authorize(c: Context, agentId: string): Promise<boolean> {
  const header = c.req.header('Authorization') ?? ''
  const key = header.startsWith('Bearer ') ? header.slice(7).trim() : ''
  if (!key.startsWith('t2a_')) return false
  const found = await findApiKey(getDb(), await sha256Hex(key))
  return found?.agentId === agentId
}

export function setupV1Routes(app: Hono<any>) {
  app.post('/api/v1/agents/:id/messages', async (c) => {
    const agentId = c.req.param('id')
    if (!(await authorize(c, agentId))) return c.json({ error: 'Invalid API key for this agent.' }, 401)
    const body = await parseBody(c, v.object({
      text: v.pipe(v.string(), v.minLength(1), v.maxLength(100_000)),
      conversationId: v.optional(v.pipe(v.string(), v.regex(CALLER_ID, 'Use letters, numbers and _.:- (max 120).'))),
      wait: v.optional(v.boolean(), false),
      user: v.optional(v.pipe(v.string(), v.maxLength(120))),
    }))
    if (!body.ok) return body.response
    const agent = await getAgent(getDb(), agentId)
    if (!agent || !agent.enabled) return c.json({ error: 'Agent not found or disabled.' }, 404)

    const callerId = body.data.conversationId ?? crypto.randomUUID()
    const id = conversationId(agentId, 'api', callerId)
    const userMessage = { kind: 'user' as const, body: body.data.text }
    const initialData = await seedWithConfig(getDb(), agent, { startedBy: body.data.user ?? 'api' })

    if (!body.data.wait) {
      const receipt = await dispatch(Assistant, { id, message: userMessage, initialData } as any)
      return c.json({ conversationId: callerId, submissionId: receipt.submissionId }, 202)
    }
    const handle = init(Assistant, { id })
    const receipt = await handle.dispatch({ message: userMessage, initialData } as any)
    const signal = AbortSignal.timeout(60_000)
    try {
      const reply = await handle.read(receipt, { signal })
      return c.json({ conversationId: callerId, submissionId: receipt.submissionId, reply: reply.text })
    } catch (error) {
      if (signal.aborted) return c.json({ conversationId: callerId, submissionId: receipt.submissionId, pending: true }, 202)
      return c.json({ conversationId: callerId, submissionId: receipt.submissionId, error: error instanceof Error ? error.message : String(error) }, 500)
    }
  })

  app.get('/api/v1/agents/:id/conversations/:cid', async (c) => {
    const agentId = c.req.param('id')
    if (!(await authorize(c, agentId))) return c.json({ error: 'Invalid API key for this agent.' }, 401)
    const callerId = c.req.param('cid')
    if (!CALLER_ID.test(callerId)) return c.json({ error: 'Bad conversation id.' }, 400)
    // Re-enter the app through the agent router for a materialized snapshot.
    const url = new URL(c.req.url)
    url.pathname = `/agents/assistant/${encodeURIComponent(conversationId(agentId, 'api', callerId))}`
    url.search = ''
    return agentRouterFetch(new Request(url, { headers: { Accept: 'application/json' } }), c.env, c.executionCtx as any)
  })
}
