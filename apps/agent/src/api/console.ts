/**
 * The console's REST API. Every route requires a signed-in member; anything
 * that changes an agent's configuration, credentials or memory requires an
 * owner or admin.
 */
import type { Hono } from 'hono'
import * as v from 'valibot'
import { sanitizeHeaders } from '@tier2-agent/mcp'
import { getDb, getEnv, secretKeys } from '../env.ts'
import { DEFAULT_MODEL, MODEL_SUGGESTIONS, TOOL_GROUPS, TOOL_GROUP_LABELS, type Channel, type SlackStatus } from '../shared/types.ts'
import { AGENT_ID_RE, conversationId, newId, randomToken, sha256Hex, slugify } from '../lib/ids.ts'
import { PERSONAS, getPersona } from '../personas/index.ts'
import { deleteAgent, getAgent, insertAgent, listAgents, updateAgent } from '../db/agents.ts'
import { countProposed, deleteFact, deleteFile, listFacts, listFiles, putFile, reviewFact, upsertFact } from '../db/memory.ts'
import {
  deleteSecrets, deleteSkill, deleteSlackChannel, deleteUser, getSlackChannel, getWorkspace, insertApiKey, insertUser, listApiKeys,
  listSessions, listSkills, listUsers, putSecret, putSkill, putSlackChannel, revokeApiKey, setSetting, updateUser, usageSummary,
} from '../db/misc.ts'
import { createSchedule, deleteSchedule, getSchedule, listSchedules, markRunNow, updateSchedule } from '../db/schedules.ts'
import { CONNECTOR_NAME_RE, beginOAuth, completeOAuth, createConnector, deleteConnector, listConnectors, refreshConnectorTools } from '../connectors/registry.ts'
import { authTest, botTokenFor, postMessage } from '../channels/slack/api.ts'
import { buildSlackManifest } from '../channels/slack/manifest.ts'
import { describeCron, isValidCron, isValidTimezone } from '../schedules/cron.ts'
import { seedWithConfig } from '../runtime/config.ts'
import { hashPassword } from '../auth/crypto.ts'
import { requireAdmin, requireUser, type AppVariables } from '../auth/middleware.ts'
import { parseBody } from './validate.ts'

const ThinkingLevel = v.picklist(['off', 'minimal', 'low', 'medium', 'high'])
const Sandbox = v.picklist(['none', 'cloudflare', 'e2b'])
const Tools = v.array(v.picklist(TOOL_GROUPS))
const Timezone = v.pipe(v.string(), v.check(isValidTimezone, 'Unknown timezone. Use an IANA name like Europe/London.'))

const AgentPatch = v.object({
  name: v.optional(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(60))),
  emoji: v.optional(v.pipe(v.string(), v.maxLength(16))),
  description: v.optional(v.pipe(v.string(), v.maxLength(300))),
  persona: v.optional(v.pipe(v.string(), v.maxLength(40_000))),
  model: v.optional(v.pipe(v.string(), v.trim(), v.regex(/^[a-z0-9-]+\/.+$/, 'Use the provider/model format, for example anthropic/claude-sonnet-4-6.'))),
  thinkingLevel: v.optional(ThinkingLevel),
  sandbox: v.optional(Sandbox),
  tools: v.optional(Tools),
  timezone: v.optional(Timezone),
  budgetToolCalls: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(500))),
  budgetMinutes: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(240))),
  enabled: v.optional(v.boolean()),
})

const PROVIDER_KEYS = ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'OPENROUTER_API_KEY', 'GEMINI_API_KEY', 'GROQ_API_KEY', 'DEEPSEEK_API_KEY', 'XAI_API_KEY']

function origin(c: { req: { url: string } }): string {
  return new URL(c.req.url).origin
}

export function setupConsoleRoutes(app: Hono<{ Variables: AppVariables }>) {
  // The OAuth provider redirects the browser here, so it is outside /api/* auth
  // only in the sense that it carries its own unguessable state parameter. The
  // admin who started the flow is still signed in, and we check that too.
  app.get('/api/connectors/oauth/callback', requireUser, async (c) => {
    const state = c.req.query('state')
    const code = c.req.query('code')
    const error = c.req.query('error')
    if (error || !state || !code) return c.redirect(`/?oauth_error=${encodeURIComponent(error ?? 'missing_code')}`)
    try {
      const done = await completeOAuth(getDb(), secretKeys(), { state, code })
      return c.redirect(`/agents/${done.agentId}/connectors?connected=${done.connectorId}`)
    } catch (err) {
      return c.redirect(`/?oauth_error=${encodeURIComponent(err instanceof Error ? err.message : String(err))}`)
    }
  })

  app.use('/api/*', async (c, next) => {
    if (c.req.path.startsWith('/api/auth/') || c.req.path.startsWith('/api/v1/')) return next()
    return requireUser(c, next)
  })

  // ── meta ──────────────────────────────────────────────────────────────────
  app.get('/api/meta', (c) => {
    const env = getEnv()
    return c.json({
      personas: PERSONAS,
      toolGroups: TOOL_GROUPS.map((id) => ({ id, ...TOOL_GROUP_LABELS[id] })),
      models: MODEL_SUGGESTIONS.map((m) => ({ ...m, available: !m.needs || Boolean(env[m.needs]) })),
      defaultModel: DEFAULT_MODEL,
      providers: Object.fromEntries(PROVIDER_KEYS.map((key) => [key, Boolean(env[key])])),
      sandboxes: { cloudflare: Boolean(env.Sandbox), e2b: Boolean(env.E2B_API_KEY) },
      origin: origin(c),
    })
  })

  // ── agents ────────────────────────────────────────────────────────────────
  app.get('/api/agents', async (c) => c.json(await listAgents(getDb())))

  app.post('/api/agents', requireAdmin, async (c) => {
    const body = await parseBody(c, v.object({
      ...AgentPatch.entries,
      id: v.optional(v.string()),
      template: v.optional(v.string()),
    }))
    if (!body.ok) return body.response
    const db = getDb()
    const template = getPersona(body.data.template ?? 'assistant') ?? PERSONAS[0]!
    const name = body.data.name ?? template.name
    const id = body.data.id ? body.data.id.trim() : slugify(name) || 'agent'
    if (!AGENT_ID_RE.test(id)) return c.json({ error: 'The id must be lowercase letters, numbers and dashes.' }, 400)
    if (await getAgent(db, id)) return c.json({ error: `An agent with id "${id}" already exists.` }, 409)
    const workspace = await getWorkspace(db)
    const env = getEnv()
    // Fall back to no sandbox when the deployment cannot provide the template's.
    const wanted = body.data.sandbox ?? template.sandbox
    const sandbox = wanted === 'cloudflare' && !env.Sandbox ? 'none' : wanted === 'e2b' && !env.E2B_API_KEY ? 'none' : wanted
    await insertAgent(db, {
      id,
      name,
      emoji: body.data.emoji ?? template.emoji,
      description: body.data.description ?? template.description,
      persona: body.data.persona ?? template.persona,
      model: body.data.model ?? DEFAULT_MODEL,
      thinkingLevel: body.data.thinkingLevel ?? template.thinkingLevel,
      sandbox,
      tools: body.data.tools ?? template.tools,
      timezone: body.data.timezone ?? workspace.timezone,
      budgetToolCalls: body.data.budgetToolCalls ?? 60,
      budgetMinutes: body.data.budgetMinutes ?? 30,
      template: template.id,
      enabled: true,
    })
    await putFile(db, id, 'TEAM.md', `# ${workspace.name}\n\nWho is on the team, what you work on, and how you like to work. The agent reads this every turn.\n`, c.get('user').email)
    return c.json(await getAgent(db, id), 201)
  })

  app.get('/api/agents/:id', async (c) => {
    const agent = await getAgent(getDb(), c.req.param('id'))
    return agent ? c.json(agent) : c.json({ error: 'Agent not found.' }, 404)
  })

  app.patch('/api/agents/:id', requireAdmin, async (c) => {
    const body = await parseBody(c, AgentPatch)
    if (!body.ok) return body.response
    const db = getDb()
    const id = c.req.param('id')
    if (!(await getAgent(db, id))) return c.json({ error: 'Agent not found.' }, 404)
    await updateAgent(db, id, body.data)
    return c.json(await getAgent(db, id))
  })

  app.delete('/api/agents/:id', requireAdmin, async (c) => {
    await deleteAgent(getDb(), c.req.param('id'))
    return c.json({ ok: true })
  })

  // A new console conversation: the id and the seed the browser sends with the first message.
  app.post('/api/agents/:id/conversations', async (c) => {
    const agent = await getAgent(getDb(), c.req.param('id'))
    if (!agent) return c.json({ error: 'Agent not found.' }, 404)
    const user = c.get('user')
    return c.json({
      conversationId: conversationId(agent.id, 'web', crypto.randomUUID()),
      initialData: await seedWithConfig(getDb(), agent, { startedBy: user.name || user.email }),
    })
  })

  // ── memory ────────────────────────────────────────────────────────────────
  app.get('/api/agents/:id/memory', async (c) => {
    const db = getDb()
    const id = c.req.param('id')
    const [files, facts, proposed] = await Promise.all([listFiles(db, id), listFacts(db, id), countProposed(db, id)])
    return c.json({ files, facts, proposed })
  })

  app.put('/api/agents/:id/memory/files', requireAdmin, async (c) => {
    const body = await parseBody(c, v.object({
      path: v.pipe(v.string(), v.trim(), v.regex(/^(?:notes\/)?[A-Za-z0-9][A-Za-z0-9._-]{0,60}\.md$/, 'Use a name like TEAM.md or notes/projects.md.')),
      content: v.pipe(v.string(), v.maxLength(60_000)),
    }))
    if (!body.ok) return body.response
    if (body.data.path.toUpperCase() === 'MEMORY.MD') return c.json({ error: 'MEMORY.md is assembled from facts. Add a fact instead.' }, 400)
    await putFile(getDb(), c.req.param('id'), body.data.path, body.data.content, c.get('user').email)
    return c.json({ ok: true })
  })

  app.delete('/api/agents/:id/memory/files', requireAdmin, async (c) => {
    await deleteFile(getDb(), c.req.param('id'), c.req.query('path') ?? '')
    return c.json({ ok: true })
  })

  app.post('/api/agents/:id/memory/facts', requireAdmin, async (c) => {
    const body = await parseBody(c, v.object({ content: v.pipe(v.string(), v.trim(), v.minLength(3), v.maxLength(600)) }))
    if (!body.ok) return body.response
    const user = c.get('user')
    const saved = await upsertFact(getDb(), c.req.param('id'), { content: body.data.content, source: `added by ${user.email}`, provenance: { speaker: user.email }, status: 'approved' })
    return c.json(saved)
  })

  app.post('/api/agents/:id/memory/facts/:factId/review', requireAdmin, async (c) => {
    const body = await parseBody(c, v.object({ status: v.picklist(['approved', 'rejected']), content: v.optional(v.pipe(v.string(), v.maxLength(600))) }))
    if (!body.ok) return body.response
    const ok = await reviewFact(getDb(), c.req.param('id'), c.req.param('factId'), { ...body.data, reviewer: c.get('user').email })
    return ok ? c.json({ ok }) : c.json({ error: 'Fact not found.' }, 404)
  })

  app.delete('/api/agents/:id/memory/facts/:factId', requireAdmin, async (c) => {
    await deleteFact(getDb(), c.req.param('id'), c.req.param('factId'))
    return c.json({ ok: true })
  })

  // ── skills ────────────────────────────────────────────────────────────────
  app.get('/api/agents/:id/skills', async (c) => c.json(await listSkills(getDb(), c.req.param('id'))))

  app.put('/api/agents/:id/skills', requireAdmin, async (c) => {
    const body = await parseBody(c, v.object({
      name: v.pipe(v.string(), v.regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Lowercase letters, numbers and single dashes.'), v.maxLength(64)),
      description: v.pipe(v.string(), v.trim(), v.minLength(10), v.maxLength(1024)),
      instructions: v.pipe(v.string(), v.minLength(10), v.maxLength(40_000)),
      enabled: v.optional(v.boolean(), true),
    }))
    if (!body.ok) return body.response
    if (['web-research', 'sandbox', 'scheduling'].includes(body.data.name)) return c.json({ error: 'That name is used by a built-in skill.' }, 400)
    await putSkill(getDb(), c.req.param('id'), body.data)
    return c.json({ ok: true })
  })

  app.delete('/api/agents/:id/skills/:name', requireAdmin, async (c) => {
    await deleteSkill(getDb(), c.req.param('id'), c.req.param('name'))
    return c.json({ ok: true })
  })

  // ── connectors ────────────────────────────────────────────────────────────
  app.get('/api/agents/:id/connectors', async (c) => c.json(await listConnectors(getDb(), c.req.param('id'))))

  app.post('/api/agents/:id/connectors', requireAdmin, async (c) => {
    const body = await parseBody(c, v.object({
      name: v.pipe(v.string(), v.trim(), v.regex(CONNECTOR_NAME_RE, 'Lowercase letters, numbers, dashes or underscores.')),
      url: v.pipe(v.string(), v.trim()),
      authType: v.picklist(['none', 'headers', 'oauth']),
      headers: v.optional(v.array(v.object({ key: v.string(), value: v.string() }))),
    }))
    if (!body.ok) return body.response
    const db = getDb()
    const agentId = c.req.param('id')
    let headers: Record<string, string> | undefined
    if (body.data.authType === 'headers') {
      const sanitized = sanitizeHeaders(body.data.headers ?? [])
      if (sanitized.rejected.length) return c.json({ error: `${sanitized.rejected[0]!.key}: ${sanitized.rejected[0]!.reason}` }, 400)
      headers = sanitized.headers
    }
    try {
      const id = await createConnector(db, secretKeys(), { agentId, name: body.data.name, url: body.data.url, authType: body.data.authType, headers, allowLocalhost: getEnv().DEV_ALLOW_LOCAL_URLS === '1' })
      if (body.data.authType === 'oauth') {
        const authorizeUrl = await beginOAuth(db, secretKeys(), { agentId, connectorId: id, redirectUri: `${origin(c)}/api/connectors/oauth/callback` })
        return c.json({ id, authorizeUrl }, 201)
      }
      const result = await refreshConnectorTools(db, secretKeys(), agentId, id)
      return c.json({ id, ...result }, 201)
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message : String(error) }, 400)
    }
  })

  app.post('/api/agents/:id/connectors/:cid/refresh', requireAdmin, async (c) => {
    return c.json(await refreshConnectorTools(getDb(), secretKeys(), c.req.param('id'), c.req.param('cid')))
  })

  app.post('/api/agents/:id/connectors/:cid/oauth', requireAdmin, async (c) => {
    try {
      const authorizeUrl = await beginOAuth(getDb(), secretKeys(), { agentId: c.req.param('id'), connectorId: c.req.param('cid'), redirectUri: `${origin(c)}/api/connectors/oauth/callback` })
      return c.json({ authorizeUrl })
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message : String(error) }, 400)
    }
  })

  app.delete('/api/agents/:id/connectors/:cid', requireAdmin, async (c) => {
    await deleteConnector(getDb(), c.req.param('id'), c.req.param('cid'))
    return c.json({ ok: true })
  })

  // ── Slack ─────────────────────────────────────────────────────────────────
  async function slackStatus(c: any, agentId: string): Promise<SlackStatus> {
    const db = getDb()
    const agent = await getAgent(db, agentId)
    const row = await getSlackChannel(db, agentId)
    const eventsUrl = `${origin(c)}/channels/slack/${agentId}/events`
    return {
      configured: Boolean(row),
      status: row?.status ?? 'not_connected',
      teamId: row?.team_id ?? null,
      teamName: row?.team_name ?? null,
      botUserId: row?.bot_user_id ?? null,
      lastEventAt: row?.last_event_at ?? null,
      eventsUrl,
      manifest: buildSlackManifest({ name: agent?.name ?? agentId, description: agent?.description ?? '', eventsUrl }),
    }
  }

  app.get('/api/agents/:id/slack', async (c) => c.json(await slackStatus(c, c.req.param('id'))))

  app.put('/api/agents/:id/slack', requireAdmin, async (c) => {
    const body = await parseBody(c, v.object({
      botToken: v.pipe(v.string(), v.trim(), v.startsWith('xoxb-', 'The bot token starts with xoxb-.')),
      signingSecret: v.pipe(v.string(), v.trim(), v.regex(/^[0-9a-f]{32}$/i, 'The signing secret is 32 hex characters, under Basic Information.')),
    }))
    if (!body.ok) return body.response
    const agentId = c.req.param('id')
    let identity: Awaited<ReturnType<typeof authTest>>
    try {
      identity = await authTest(body.data.botToken)
    } catch (error) {
      return c.json({ error: `Slack rejected the bot token (${error instanceof Error ? error.message : String(error)}).` }, 400)
    }
    const db = getDb()
    const existing = await getSlackChannel(db, agentId)
    if (existing?.team_id && existing.team_id !== identity.team_id) await deleteSlackChannel(db, agentId)
    await putSecret(db, secretKeys(), agentId, 'slack_bot_token', body.data.botToken)
    await putSecret(db, secretKeys(), agentId, 'slack_signing_secret', body.data.signingSecret)
    await putSlackChannel(db, agentId, { team_id: identity.team_id, team_name: identity.team, bot_user_id: identity.user_id, status: 'connected' })
    return c.json(await slackStatus(c, agentId))
  })

  app.post('/api/agents/:id/slack/test', requireAdmin, async (c) => {
    const body = await parseBody(c, v.object({ channel: v.pipe(v.string(), v.trim(), v.minLength(1)) }))
    if (!body.ok) return body.response
    const agentId = c.req.param('id')
    const agent = await getAgent(getDb(), agentId)
    try {
      await postMessage(await botTokenFor(agentId), { channel: body.data.channel, text: `${agent?.emoji ?? ''} Hi, I am ${agent?.name ?? agentId}. Mention me in a thread or send me a DM.`.trim() })
      return c.json({ ok: true })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const hint = message.includes('not_in_channel') ? ' Invite the app to that channel first (/invite @app).' : message.includes('channel_not_found') ? ' Use the channel ID (right-click the channel, Copy link, the last part).' : ''
      return c.json({ error: `${message}.${hint}` }, 400)
    }
  })

  app.delete('/api/agents/:id/slack', requireAdmin, async (c) => {
    const db = getDb()
    const agentId = c.req.param('id')
    await deleteSecrets(db, agentId, ['slack_bot_token', 'slack_signing_secret'])
    await deleteSlackChannel(db, agentId)
    return c.json({ ok: true })
  })

  // ── API keys ──────────────────────────────────────────────────────────────
  app.get('/api/agents/:id/api-keys', requireAdmin, async (c) => c.json(await listApiKeys(getDb(), c.req.param('id'))))

  app.post('/api/agents/:id/api-keys', requireAdmin, async (c) => {
    const body = await parseBody(c, v.object({ name: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(60)) }))
    if (!body.ok) return body.response
    const key = `t2a_${randomToken(32)}`
    const id = newId('key')
    await insertApiKey(getDb(), { id, agentId: c.req.param('id'), name: body.data.name, hash: await sha256Hex(key), prefix: key.slice(0, 10), createdBy: c.get('user').email })
    return c.json({ id, key }, 201)
  })

  app.delete('/api/agents/:id/api-keys/:kid', requireAdmin, async (c) => {
    await revokeApiKey(getDb(), c.req.param('id'), c.req.param('kid'))
    return c.json({ ok: true })
  })

  // ── schedules ─────────────────────────────────────────────────────────────
  const ScheduleBody = v.object({
    name: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(80)),
    prompt: v.pipe(v.string(), v.trim(), v.minLength(5), v.maxLength(4000)),
    cron: v.optional(v.nullable(v.pipe(v.string(), v.trim(), v.check(isValidCron, 'Not a valid 5-field cron expression.')))),
    runAt: v.optional(v.nullable(v.number())),
    timezone: v.optional(Timezone),
    slackChannel: v.optional(v.nullable(v.string())),
    status: v.optional(v.picklist(['active', 'paused'])),
  })

  app.get('/api/schedules', async (c) => {
    const schedules = await listSchedules(getDb(), c.req.query('agentId') || undefined)
    return c.json(schedules.map((s) => ({ ...s, description: s.cron ? describeCron(s.cron) : null })))
  })

  app.post('/api/agents/:id/schedules', requireAdmin, async (c) => {
    const body = await parseBody(c, ScheduleBody)
    if (!body.ok) return body.response
    const db = getDb()
    const agent = await getAgent(db, c.req.param('id'))
    if (!agent) return c.json({ error: 'Agent not found.' }, 404)
    if (!body.data.cron && !body.data.runAt) return c.json({ error: 'Give a cron expression or a run time.' }, 400)
    const schedule = await createSchedule(db, {
      agentId: agent.id,
      name: body.data.name,
      prompt: body.data.prompt,
      cron: body.data.cron ?? null,
      runAt: body.data.runAt ?? null,
      timezone: body.data.timezone ?? agent.timezone,
      target: body.data.slackChannel ? { slack: { channel: body.data.slackChannel } } : {},
      createdBy: c.get('user').email,
      createdVia: 'console',
    })
    return c.json(schedule, 201)
  })

  app.patch('/api/schedules/:sid', requireAdmin, async (c) => {
    const body = await parseBody(c, v.partial(ScheduleBody))
    if (!body.ok) return body.response
    const { slackChannel, ...rest } = body.data
    const updated = await updateSchedule(getDb(), c.req.param('sid'), {
      ...rest,
      ...(slackChannel !== undefined ? { target: slackChannel ? { slack: { channel: slackChannel } } : {} } : {}),
    } as any)
    return updated ? c.json(updated) : c.json({ error: 'Schedule not found.' }, 404)
  })

  app.post('/api/schedules/:sid/run', requireAdmin, async (c) => {
    const db = getDb()
    if (!(await getSchedule(db, c.req.param('sid')))) return c.json({ error: 'Schedule not found.' }, 404)
    await markRunNow(db, c.req.param('sid'))
    return c.json({ ok: true, note: 'Queued. It runs within a minute.' })
  })

  app.delete('/api/schedules/:sid', requireAdmin, async (c) => {
    await deleteSchedule(getDb(), c.req.param('sid'))
    return c.json({ ok: true })
  })

  // ── conversations and usage ───────────────────────────────────────────────
  app.get('/api/sessions', async (c) => {
    const channel = c.req.query('channel') as Channel | undefined
    return c.json(await listSessions(getDb(), { agentId: c.req.query('agentId') || undefined, channel: channel || undefined, limit: Number(c.req.query('limit') ?? 100) }))
  })

  app.get('/api/usage', async (c) => {
    const days = Math.min(Math.max(Number(c.req.query('days') ?? 7), 1), 90)
    return c.json({ days, agents: await usageSummary(getDb(), Date.now() - days * 86_400_000) })
  })

  // ── workspace and members ─────────────────────────────────────────────────
  app.get('/api/workspace', async (c) => c.json(await getWorkspace(getDb())))

  app.patch('/api/workspace', requireAdmin, async (c) => {
    const body = await parseBody(c, v.object({ name: v.optional(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(80))), timezone: v.optional(Timezone) }))
    if (!body.ok) return body.response
    const db = getDb()
    if (body.data.name) await setSetting(db, 'workspace_name', body.data.name)
    if (body.data.timezone) await setSetting(db, 'timezone', body.data.timezone)
    return c.json(await getWorkspace(db))
  })

  app.get('/api/members', async (c) => c.json(await listUsers(getDb())))

  app.post('/api/members', requireAdmin, async (c) => {
    const body = await parseBody(c, v.object({
      email: v.pipe(v.string(), v.trim(), v.email()),
      name: v.optional(v.pipe(v.string(), v.maxLength(80)), ''),
      role: v.optional(v.picklist(['admin', 'member']), 'member'),
    }))
    if (!body.ok) return body.response
    const db = getDb()
    const temporary = randomToken(12)
    try {
      await insertUser(db, { id: newId('usr'), email: body.data.email, name: body.data.name, passwordHash: await hashPassword(temporary), role: body.data.role, mustChangePassword: true })
    } catch {
      return c.json({ error: 'Someone with that email is already a member.' }, 409)
    }
    return c.json({ ok: true, temporaryPassword: temporary }, 201)
  })

  app.patch('/api/members/:uid', requireAdmin, async (c) => {
    const body = await parseBody(c, v.object({ role: v.picklist(['admin', 'member']) }))
    if (!body.ok) return body.response
    const target = (await listUsers(getDb())).find((u) => u.id === c.req.param('uid'))
    if (!target) return c.json({ error: 'Member not found.' }, 404)
    if (target.role === 'owner') return c.json({ error: 'The owner role cannot be changed.' }, 400)
    await updateUser(getDb(), target.id, { role: body.data.role })
    return c.json({ ok: true })
  })

  app.delete('/api/members/:uid', requireAdmin, async (c) => {
    const target = (await listUsers(getDb())).find((u) => u.id === c.req.param('uid'))
    if (!target) return c.json({ error: 'Member not found.' }, 404)
    if (target.role === 'owner') return c.json({ error: 'The owner cannot be removed.' }, 400)
    await deleteUser(getDb(), target.id)
    return c.json({ ok: true })
  })
}
