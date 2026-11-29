import type { AgentConfig, AgentSummary, SandboxMode, ThinkingLevel, ToolGroup } from '../shared/types.ts'
import { TOOL_GROUPS } from '../shared/types.ts'

interface AgentRow {
  id: string
  name: string
  emoji: string
  description: string
  persona: string
  model: string
  thinking_level: string
  sandbox: string
  tools_json: string
  timezone: string
  budget_tool_calls: number
  budget_minutes: number
  template: string | null
  enabled: number
  created_at: number
  updated_at: number
}

function parseTools(raw: string): ToolGroup[] {
  try {
    const list = JSON.parse(raw)
    return Array.isArray(list) ? list.filter((t): t is ToolGroup => (TOOL_GROUPS as readonly string[]).includes(t)) : []
  } catch {
    return []
  }
}

export function toAgent(row: AgentRow): AgentConfig {
  return {
    id: row.id,
    name: row.name,
    emoji: row.emoji,
    description: row.description,
    persona: row.persona,
    model: row.model,
    thinkingLevel: row.thinking_level as ThinkingLevel,
    sandbox: row.sandbox as SandboxMode,
    tools: parseTools(row.tools_json),
    timezone: row.timezone,
    budgetToolCalls: row.budget_tool_calls,
    budgetMinutes: row.budget_minutes,
    template: row.template,
    enabled: row.enabled === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export async function getAgent(db: D1Database, id: string): Promise<AgentConfig | null> {
  const row = await db.prepare('SELECT * FROM agents WHERE id = ?').bind(id).first<AgentRow>()
  return row ? toAgent(row) : null
}

export async function listAgents(db: D1Database): Promise<AgentSummary[]> {
  const rows = await db
    .prepare(
      `SELECT a.*, s.status AS slack_status, s.team_name AS slack_team,
              (SELECT MAX(last_active_at) FROM sessions WHERE agent_id = a.id) AS last_active_at,
              (SELECT COUNT(*) FROM sessions WHERE agent_id = a.id) AS conversations
       FROM agents a LEFT JOIN slack_channels s ON s.agent_id = a.id
       ORDER BY a.created_at ASC`,
    )
    .all<AgentRow & { slack_status: string | null; slack_team: string | null; last_active_at: number | null; conversations: number }>()
  return (rows.results ?? []).map((row) => ({
    ...toAgent(row),
    slack: row.slack_status ? { status: row.slack_status, teamName: row.slack_team } : null,
    lastActiveAt: row.last_active_at,
    conversations: row.conversations,
  }))
}

export type AgentInput = Omit<AgentConfig, 'createdAt' | 'updatedAt'>

export async function insertAgent(db: D1Database, agent: AgentInput): Promise<void> {
  const now = Date.now()
  await db
    .prepare(
      `INSERT INTO agents (id, name, emoji, description, persona, model, thinking_level, sandbox, tools_json, timezone,
         budget_tool_calls, budget_minutes, template, enabled, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      agent.id, agent.name, agent.emoji, agent.description, agent.persona, agent.model, agent.thinkingLevel,
      agent.sandbox, JSON.stringify(agent.tools), agent.timezone, agent.budgetToolCalls, agent.budgetMinutes,
      agent.template, agent.enabled ? 1 : 0, now, now,
    )
    .run()
}

export async function updateAgent(db: D1Database, id: string, patch: Partial<AgentInput>): Promise<void> {
  const columns: Record<string, unknown> = {}
  if (patch.name !== undefined) columns.name = patch.name
  if (patch.emoji !== undefined) columns.emoji = patch.emoji
  if (patch.description !== undefined) columns.description = patch.description
  if (patch.persona !== undefined) columns.persona = patch.persona
  if (patch.model !== undefined) columns.model = patch.model
  if (patch.thinkingLevel !== undefined) columns.thinking_level = patch.thinkingLevel
  if (patch.sandbox !== undefined) columns.sandbox = patch.sandbox
  if (patch.tools !== undefined) columns.tools_json = JSON.stringify(patch.tools)
  if (patch.timezone !== undefined) columns.timezone = patch.timezone
  if (patch.budgetToolCalls !== undefined) columns.budget_tool_calls = patch.budgetToolCalls
  if (patch.budgetMinutes !== undefined) columns.budget_minutes = patch.budgetMinutes
  if (patch.enabled !== undefined) columns.enabled = patch.enabled ? 1 : 0
  const keys = Object.keys(columns)
  if (keys.length === 0) return
  const sets = keys.map((key) => `${key} = ?`).join(', ')
  await db
    .prepare(`UPDATE agents SET ${sets}, updated_at = ? WHERE id = ?`)
    .bind(...keys.map((key) => columns[key]), Date.now(), id)
    .run()
}

export async function deleteAgent(db: D1Database, id: string): Promise<void> {
  // D1 enforces foreign keys, so ON DELETE CASCADE removes every owned row.
  await db.prepare('DELETE FROM agents WHERE id = ?').bind(id).run()
}
