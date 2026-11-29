/**
 * Everything one turn needs to know about its agent, loaded from D1 in one
 * place. The agent reloads it on every delivery (agents/assistant.ts), and
 * dispatchers pass a slim snapshot in `initialData` so the very first wake of
 * a conversation already runs the right model (Flue latches the model when the
 * agent wakes, before `useAgentStart` runs).
 */
import type { AgentConfig, SkillRecord } from '../shared/types.ts'
import { getAgent } from '../db/agents.ts'
import { assembleMemory, listFacts, listFiles } from '../db/memory.ts'
import { getSlackChannel, getWorkspace, listSkills } from '../db/misc.ts'

export interface RuntimeConfig {
  agent: AgentConfig
  workspace: { name: string; timezone: string }
  skills: Array<Pick<SkillRecord, 'name' | 'description' | 'instructions'>>
  connectors: Array<{ name: string; status: string; toolCount: number; sampleTools: string[] }>
  memory: { facts: string; files: Array<{ path: string; content: string }> }
  slack: { botUserId: string | null; teamId: string | null; connected: boolean }
  loadedAt: number
}

/** Files under notes/ are search-only; everything else at the top level is injected. */
export function isInjectedFile(path: string): boolean {
  return !path.includes('/') && path.toUpperCase() !== 'MEMORY.MD'
}

export async function loadRuntimeConfig(db: D1Database, agentId: string): Promise<RuntimeConfig | null> {
  const agent = await getAgent(db, agentId)
  if (!agent) return null
  const [workspace, skills, facts, files, slack, connectorRows, toolRows] = await Promise.all([
    getWorkspace(db),
    listSkills(db, agentId),
    listFacts(db, agentId, 'approved'),
    listFiles(db, agentId),
    getSlackChannel(db, agentId),
    db.prepare('SELECT id, name, status FROM connectors WHERE agent_id = ? ORDER BY name').bind(agentId).all<{ id: string; name: string; status: string }>(),
    db.prepare('SELECT t.connector_id, t.name FROM connector_tools t JOIN connectors c ON c.id = t.connector_id WHERE c.agent_id = ?').bind(agentId).all<{ connector_id: string; name: string }>(),
  ])
  return {
    agent,
    workspace,
    skills: skills.filter((s) => s.enabled).map(({ name, description, instructions }) => ({ name, description, instructions })),
    connectors: (connectorRows.results ?? []).map((row) => {
      const tools = (toolRows.results ?? []).filter((t) => t.connector_id === row.id).map((t) => t.name)
      return { name: row.name, status: row.status, toolCount: tools.length, sampleTools: tools.slice(0, 6) }
    }),
    memory: {
      facts: assembleMemory(facts),
      files: files.filter((f) => isInjectedFile(f.path) && f.content.trim()).map((f) => ({ path: f.path, content: f.content })),
    },
    slack: { botUserId: slack?.bot_user_id ?? null, teamId: slack?.team_id ?? null, connected: slack?.status === 'connected' },
    loadedAt: Date.now(),
  }
}

/** What dispatchers put in initialData. Recorded once, when the conversation is created. */
export interface ConversationSeed {
  agentId: string
  model: string
  thinkingLevel: AgentConfig['thinkingLevel']
  sandbox: AgentConfig['sandbox']
  slack?: { teamId: string; channelId: string; threadTs?: string; isDm: boolean }
  schedule?: { scheduleId: string }
  startedBy?: string
  /** Full config snapshot so the very first render can mount tools and persona. */
  config?: RuntimeConfig
}

export function seedFor(agent: AgentConfig, extra: Partial<ConversationSeed> = {}): ConversationSeed {
  return { agentId: agent.id, model: agent.model, thinkingLevel: agent.thinkingLevel, sandbox: agent.sandbox, ...extra }
}

/**
 * Seed with the full config. Flue builds the first turn's tool set before
 * useAgentStart has loaded anything, so without this the first message of
 * every new conversation ran with no tools (seen in the smoke test).
 */
export async function seedWithConfig(db: D1Database, agent: AgentConfig, extra: Partial<ConversationSeed> = {}): Promise<ConversationSeed> {
  const config = await loadRuntimeConfig(db, agent.id)
  return seedFor(agent, { ...extra, ...(config ? { config } : {}) })
}
