/**
 * Who may write memory without review. Ported from Tier2's
 * `isUntrustedMemorySession` (apps/agent/src/lib/memory-facts.ts).
 *
 * The lesson it encodes: the model's own `source:` text is a label, not a
 * gate. A model steered by a web page can write "source: own analysis" and,
 * if that were trusted, the fact would ride into every later prompt. Trust is
 * derived only from what code recorded about the session: who was speaking,
 * and which tools pulled outside text into the conversation.
 */
import type { FactStatus } from '../shared/types.ts'

/** Tools whose output is written by someone outside the team. */
export const TAINTING_TOOLS = new Set(['web_search', 'web_fetch', 'mcp', 'slack_read_history', 'bash'])

export interface SessionTrace {
  /** True when a workspace member is the speaker (console user, or a Slack user in the agent's own workspace). */
  memberSpeaking: boolean
  /** Tools that ran in this unit of work. */
  toolsUsed: readonly string[]
}

export function taintReasons(trace: SessionTrace): string[] {
  const reasons: string[] = []
  if (!trace.memberSpeaking) reasons.push('not written by a workspace member')
  const tainted = [...new Set(trace.toolsUsed.filter((tool) => TAINTING_TOOLS.has(tool)))]
  if (tainted.length) reasons.push(`session read outside content (${tainted.join(', ')})`)
  return reasons
}

/**
 * Sources that name a third party. Applied on top of the trace, so the
 * model's text can only make a fact stricter, never looser.
 */
const THIRD_PARTY = [/\bwebsite\b/i, /\bweb ?page\b/i, /\bhttps?:\/\//i, /\bemail\b/i, /\bcustomer\b/i, /\breported by\b/i, /\baccording to\b/i]

export function sourceLooksThirdParty(source: string): boolean {
  return THIRD_PARTY.some((re) => re.test(source))
}

export function decideFactStatus(trace: SessionTrace, source: string): { status: FactStatus; reasons: string[] } {
  const reasons = taintReasons(trace)
  if (sourceLooksThirdParty(source)) reasons.push('source names a third party')
  return { status: reasons.length ? 'proposed' : 'approved', reasons }
}

/** Content-addressed key, so re-learning the same fact is idempotent. */
export function factHash(content: string): string {
  const normalized = content.trim().replace(/\s+/g, ' ').toLowerCase()
  let h = 0x811c9dc5
  for (let i = 0; i < normalized.length; i++) {
    h ^= normalized.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h.toString(16).padStart(8, '0')
}
