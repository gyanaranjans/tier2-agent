import type { Channel } from '../shared/types.ts'

export function newId(prefix: string): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12))
  return `${prefix}_${Array.from(bytes, (b) => b.toString(36).padStart(2, '0')).join('').slice(0, 20)}`
}

export function randomToken(bytes = 32): string {
  const raw = crypto.getRandomValues(new Uint8Array(bytes))
  return btoa(String.fromCharCode(...raw)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}

export function slugify(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
}

export const AGENT_ID_RE = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/

/**
 * Conversation ids carry the configured agent they belong to, so one Flue
 * agent function serves every agent in the workspace and adding an agent is a
 * D1 row, not a deploy. `~` never appears in an agent slug.
 *
 *   <agentId>~web~<uuid>
 *   <agentId>~slack~<team>~<channel>~<threadTs>   (channel thread)
 *   <agentId>~slack~<team>~<dmChannel>            (DM, one continuing conversation)
 *   <agentId>~api~<caller id>
 *   <agentId>~sched~<scheduleId>
 */
export interface ConversationRef {
  agentId: string
  channel: Channel
  parts: string[]
}

const CHANNEL_BY_SEGMENT: Record<string, Channel> = { web: 'web', slack: 'slack', api: 'api', sched: 'schedule' }

export function parseConversationId(id: string): ConversationRef | null {
  const [agentId, segment, ...parts] = id.split('~')
  if (!agentId || !segment || !AGENT_ID_RE.test(agentId)) return null
  const channel = CHANNEL_BY_SEGMENT[segment]
  if (!channel) return null
  return { agentId, channel, parts }
}

export function conversationId(agentId: string, channel: Channel, ...parts: string[]): string {
  const segment = channel === 'schedule' ? 'sched' : channel
  const clean = parts.map((part) => part.replace(/~/g, '-'))
  return [agentId, segment, ...clean].join('~')
}
