/**
 * Slack Events API ingress, one endpoint per agent:
 *   POST /channels/slack/:agentId/events
 *
 * Each agent is its own Slack app with its own signing secret, so the secret
 * that verifies a request is chosen by the URL, and a request signed for one
 * agent can never reach another.
 */
import type { Hono } from 'hono'
import { dispatch } from '@flue/runtime'
import { Assistant } from '../../agents/assistant.ts'
import { getDb, secretKeys } from '../../env.ts'
import { getAgent } from '../../db/agents.ts'
import { claimSlackEvent, getSecret, getSession, getSlackChannel, putSlackChannel } from '../../db/misc.ts'
import { conversationId } from '../../lib/ids.ts'
import { seedWithConfig, type ConversationSeed } from '../../runtime/config.ts'
import { THINKING_REACTION, addReaction, setAssistantStatus, userName } from './api.ts'
import { fromSlackMrkdwn, stripBotMention } from './format.ts'
import { verifySlackSignature } from './verify.ts'

interface SlackFile {
  id: string
  name?: string
  mimetype?: string
  url_private?: string
  size?: number
}

interface SlackMessageEvent {
  type: string
  subtype?: string
  user?: string
  user_team?: string
  bot_id?: string
  text?: string
  ts: string
  thread_ts?: string
  channel: string
  channel_type?: string
  files?: SlackFile[]
}

export function setupSlackRoutes(app: Hono<any>) {
  app.post('/channels/slack/:agentId/events', async (c) => {
    const agentId = c.req.param('agentId')
    const raw = await c.req.text()
    const db = getDb()
    const signingSecret = await getSecret(db, secretKeys(), agentId, 'slack_signing_secret')
    if (!signingSecret) {
      // Slack verifies the request URL while the app is being created from the
      // manifest, before anyone can have pasted its signing secret here.
      // Echoing the challenge does nothing else, so it is safe unsigned.
      try {
        const early = JSON.parse(raw)
        if (early?.type === 'url_verification' && typeof early.challenge === 'string' && (await getAgent(db, agentId))) {
          return c.json({ challenge: early.challenge })
        }
      } catch {}
      return c.json({ error: 'Slack is not configured for this agent.' }, 404)
    }
    const ok = await verifySlackSignature(raw, c.req.header('x-slack-signature'), c.req.header('x-slack-request-timestamp'), signingSecret)
    if (!ok) return c.json({ error: 'Invalid signature.' }, 401)

    let payload: any
    try {
      payload = JSON.parse(raw)
    } catch {
      return c.json({ error: 'Bad payload.' }, 400)
    }
    if (payload.type === 'url_verification') return c.json({ challenge: payload.challenge })
    if (payload.type !== 'event_callback' || !payload.event) return c.body(null, 200)

    const agent = await getAgent(db, agentId)
    if (!agent || !agent.enabled) return c.body(null, 200)

    // Pin the workspace on first contact; refuse every other team after that.
    const channelState = await getSlackChannel(db, agentId)
    if (channelState?.team_id && channelState.team_id !== payload.team_id) return c.body(null, 200)
    if (!channelState?.team_id) await putSlackChannel(db, agentId, { team_id: payload.team_id, status: 'connected' })
    await putSlackChannel(db, agentId, { last_event_at: Date.now(), status: 'connected' })

    if (payload.event_id && !(await claimSlackEvent(db, payload.event_id))) return c.body(null, 200)

    const event = payload.event as SlackMessageEvent
    const botUserId = channelState?.bot_user_id ?? null
    const work = handleEvent({ agentId, teamId: payload.team_id, eventId: payload.event_id, event, botUserId, agentSeed: await seedWithConfig(db, agent) })
    // Acknowledge inside Slack's 3-second window; the dispatch is durable once admitted.
    try {
      c.executionCtx.waitUntil(work.catch((error) => console.error('[slack] event handling failed', error)))
    } catch {
      await work
    }
    return c.body(null, 200)
  })
}

async function handleEvent(input: {
  agentId: string
  teamId: string
  eventId: string
  event: SlackMessageEvent
  botUserId: string | null
  agentSeed: ConversationSeed
}) {
  const { agentId, teamId, event, botUserId } = input
  if (event.type !== 'app_mention' && event.type !== 'message') return
  if (event.bot_id || !event.user || event.user === botUserId) return
  if (event.subtype && event.subtype !== 'file_share' && event.subtype !== 'thread_broadcast') return

  const isDm = event.channel_type === 'im'
  const mentioned = event.type === 'app_mention' || (botUserId ? (event.text ?? '').includes(`<@${botUserId}>`) : false)
  // A mention in a channel arrives twice (app_mention and message). Take app_mention.
  if (event.type === 'message' && !isDm && mentioned) return

  const id = isDm && !event.thread_ts
    ? conversationId(agentId, 'slack', teamId, event.channel)
    : conversationId(agentId, 'slack', teamId, event.channel, event.thread_ts ?? event.ts)

  // An unmentioned channel message only counts in a thread the agent is already part of.
  if (event.type === 'message' && !isDm) {
    if (!event.thread_ts) return
    if (!(await getSession(getDb(), id))) return
  }

  const token = await getSecret(getDb(), secretKeys(), agentId, 'slack_bot_token')
  if (!token) return
  const text = fromSlackMrkdwn(stripBotMention(event.text ?? '', botUserId))
  const files = (event.files ?? [])
    .filter((f) => f.url_private)
    .map((f) => ({ id: f.id, name: f.name ?? f.id, mimetype: f.mimetype ?? '', url: f.url_private!, size: f.size ?? 0 }))
  const speaker = await userName(token, event.user)
  const replyThread = isDm && !event.thread_ts ? undefined : event.thread_ts ?? event.ts

  await addReaction(token, event.channel, event.ts, THINKING_REACTION).catch(() => {})
  if (isDm && event.thread_ts) await setAssistantStatus(token, event.channel, event.thread_ts, 'is thinking...')

  await dispatch(Assistant, {
    id,
    idempotencyKey: input.eventId,
    initialData: {
      ...input.agentSeed,
      slack: { teamId, channelId: event.channel, threadTs: replyThread, isDm },
      startedBy: speaker,
    },
    message: {
      kind: 'signal',
      type: 'slack.message',
      body: text || (files.length ? '(sent a file)' : '(empty message)'),
      attributes: {
        channel: 'slack',
        slackUser: event.user,
        speaker,
        messageTs: event.ts,
        slackChannel: event.channel,
        external: event.user_team && event.user_team !== teamId ? '1' : '0',
        ...(files.length ? { files: JSON.stringify(files.slice(0, 5)) } : {}),
      },
    },
  } as any)
}
