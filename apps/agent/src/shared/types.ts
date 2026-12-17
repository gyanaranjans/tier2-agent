/**
 * Types shared by the Worker and the console SPA. Keep this file free of
 * runtime imports so both TypeScript projects can include it.
 */

export type SandboxMode = 'none' | 'cloudflare' | 'e2b'
export type ThinkingLevel = 'off' | 'minimal' | 'low' | 'medium' | 'high'
export type Role = 'owner' | 'admin' | 'member'
export type Channel = 'web' | 'slack' | 'api' | 'schedule'

/** Optional tool groups. `memory` and `task` are always mounted. */
export const TOOL_GROUPS = ['web', 'schedule', 'slack', 'mcp', 'subagent'] as const
export type ToolGroup = (typeof TOOL_GROUPS)[number]

export const TOOL_GROUP_LABELS: Record<ToolGroup, { label: string; description: string }> = {
  web: { label: 'Web search', description: 'Search the web and read pages. No key needed.' },
  schedule: { label: 'Schedules', description: 'Create, list and cancel recurring or one-off jobs.' },
  slack: { label: 'Slack actions', description: 'Post updates, read channel history, react and upload files. Slack conversations only.' },
  mcp: { label: 'Connectors', description: 'Call tools on the MCP servers attached to this agent.' },
  subagent: { label: 'Delegation', description: 'Hand focused side quests to a helper agent with the same tools.' },
}

export interface AgentConfig {
  id: string
  name: string
  emoji: string
  description: string
  persona: string
  model: string
  thinkingLevel: ThinkingLevel
  sandbox: SandboxMode
  tools: ToolGroup[]
  timezone: string
  budgetToolCalls: number
  budgetMinutes: number
  template: string | null
  enabled: boolean
  createdAt: number
  updatedAt: number
}

export interface AgentSummary extends AgentConfig {
  slack: { status: string; teamName: string | null } | null
  lastActiveAt: number | null
  conversations: number
}

export interface SkillRecord {
  name: string
  description: string
  instructions: string
  enabled: boolean
  updatedAt: number
}

export type FactStatus = 'approved' | 'proposed' | 'rejected'

export interface FactProvenance {
  conversationId?: string
  channel?: Channel
  speaker?: string
  /** Why the fact was quarantined, in words a reviewer can act on. */
  taintedBy?: string[]
}

export interface MemoryFact {
  id: string
  content: string
  source: string
  provenance: FactProvenance
  status: FactStatus
  createdAt: number
  reviewedBy: string | null
  reviewedAt: number | null
}

export interface MemoryFile {
  path: string
  content: string
  updatedAt: number
  updatedBy: string | null
}

export interface ScheduleTarget {
  slack?: { channel: string; threadTs?: string }
}

export interface ScheduleRecord {
  id: string
  agentId: string
  name: string
  prompt: string
  cron: string | null
  runAt: number | null
  timezone: string
  target: ScheduleTarget
  status: 'active' | 'paused' | 'running' | 'done'
  nextRunAt: number | null
  lastRunAt: number | null
  lastStatus: string | null
  lastError: string | null
  runCount: number
  createdBy: string | null
  createdVia: string
  createdAt: number
}

export interface ConnectorRecord {
  id: string
  agentId: string
  name: string
  url: string
  authType: 'none' | 'headers' | 'oauth'
  status: string
  lastError: string | null
  toolCount: number
  tools: Array<{ name: string; description: string }>
  createdAt: number
}

export interface SessionRecord {
  id: string
  agentId: string
  channel: Channel
  title: string
  startedBy: string | null
  startedAt: number
  lastActiveAt: number
  turns: number
  tokensIn: number
  tokensOut: number
  costUsd: number
  status: string
  lastError: string | null
}

export interface ApiKeyRecord {
  id: string
  agentId: string
  name: string
  prefix: string
  createdAt: number
  lastUsedAt: number | null
  revokedAt: number | null
}

export interface UserRecord {
  id: string
  email: string
  name: string
  role: Role
  mustChangePassword: boolean
  createdAt: number
}

export interface PersonaTemplate {
  id: string
  name: string
  emoji: string
  description: string
  persona: string
  sandbox: SandboxMode
  tools: ToolGroup[]
  thinkingLevel: ThinkingLevel
}

export interface SlackStatus {
  configured: boolean
  status: string
  teamId: string | null
  teamName: string | null
  botUserId: string | null
  lastEventAt: number | null
  eventsUrl: string
  manifest: Record<string, unknown>
}

export const DEFAULT_MODEL = 'cloudflare/@cf/openai/gpt-oss-120b'

export const MODEL_SUGGESTIONS: Array<{ id: string; label: string; needs?: string }> = [
  { id: 'cloudflare/@cf/moonshotai/kimi-k2.6', label: 'Kimi K2.6 on Workers AI (Workers Paid)' },
  { id: 'cloudflare/@cf/openai/gpt-oss-120b', label: 'gpt-oss-120b on Workers AI (no key)' },
  { id: 'anthropic/claude-sonnet-4-6', label: 'Claude Sonnet 4.6', needs: 'ANTHROPIC_API_KEY' },
  { id: 'anthropic/claude-haiku-4-5', label: 'Claude Haiku 4.5', needs: 'ANTHROPIC_API_KEY' },
  { id: 'openai/gpt-5.5', label: 'GPT-5.5', needs: 'OPENAI_API_KEY' },
  { id: 'google/gemini-flash-latest', label: 'Gemini Flash', needs: 'GEMINI_API_KEY' },
  { id: 'openrouter/deepseek/deepseek-v4-pro', label: 'DeepSeek V4 Pro via OpenRouter', needs: 'OPENROUTER_API_KEY' },
]
