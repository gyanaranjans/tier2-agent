import type { Channel } from '../shared/types.ts'
import type { RuntimeConfig } from '../runtime/config.ts'

/**
 * What a tool may know about the turn it runs in. Built by the agent from
 * code-recorded state (persistent state, initialData, delivery attributes),
 * never from model output, so a tool's authority cannot be argued with.
 *
 * Getters, not values: a tool runs after the render that built it, and the
 * render-time snapshot is stale by then.
 */
export interface ToolContext {
  agentId: string
  conversationId: string
  channel: Channel
  config: RuntimeConfig
  /** Where replies go for Slack and schedule conversations, if anywhere. */
  slackTarget: { channel: string; threadTs?: string } | null
  speaker: () => string | null
  /** A workspace member is speaking (memory trust input). */
  memberSpeaking: () => boolean
  /** Tools used in this unit of work (memory trust input). */
  toolsUsed: () => string[]
  /** A final answer or file reached the human outside the normal reply. */
  onHandover: (summary: string) => void
  /** A progress update reached the human. */
  onStatus: (text: string) => void
  mcpBytes: () => number
  addMcpBytes: (bytes: number) => void
}

export interface ToolResult {
  output?: unknown
  terminate?: boolean
}
