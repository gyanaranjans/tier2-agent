import type {
  AgentConfig,
  AgentSummary,
  ApiKeyRecord,
  ConnectorRecord,
  MemoryFact,
  MemoryFile,
  PersonaTemplate,
  ScheduleRecord,
  SessionRecord,
  SkillRecord,
  SlackStatus,
  ToolGroup,
  UserRecord,
} from '../../src/shared/types.ts'

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
  }
}

export async function api<T = unknown>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const response = await fetch(path, {
    method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
    headers: init.body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    credentials: 'same-origin',
  })
  const text = await response.text()
  const data = text ? JSON.parse(text) : null
  if (!response.ok) throw new ApiError(data?.error ?? `Request failed (${response.status})`, response.status)
  return data as T
}

export interface AuthState {
  configured: boolean
  needsSetup: boolean
  accessMode: boolean
  workspace: { name: string; timezone: string }
  user: UserRecord | null
}

export interface Meta {
  personas: PersonaTemplate[]
  toolGroups: Array<{ id: ToolGroup; label: string; description: string }>
  models: Array<{ id: string; label: string; needs?: string; available: boolean }>
  defaultModel: string
  providers: Record<string, boolean>
  sandboxes: { cloudflare: boolean; e2b: boolean }
  origin: string
}

export type ScheduleWithDescription = ScheduleRecord & { description: string | null }

export const queries = {
  auth: () => ({ queryKey: ['auth'], queryFn: () => api<AuthState>('/api/auth/state') }),
  meta: () => ({ queryKey: ['meta'], queryFn: () => api<Meta>('/api/meta'), staleTime: 60_000 }),
  agents: () => ({ queryKey: ['agents'], queryFn: () => api<AgentSummary[]>('/api/agents') }),
  agent: (id: string) => ({ queryKey: ['agent', id], queryFn: () => api<AgentConfig>(`/api/agents/${id}`) }),
  memory: (id: string) => ({
    queryKey: ['memory', id],
    queryFn: () => api<{ files: MemoryFile[]; facts: MemoryFact[]; proposed: number }>(`/api/agents/${id}/memory`),
  }),
  skills: (id: string) => ({ queryKey: ['skills', id], queryFn: () => api<SkillRecord[]>(`/api/agents/${id}/skills`) }),
  connectors: (id: string) => ({ queryKey: ['connectors', id], queryFn: () => api<ConnectorRecord[]>(`/api/agents/${id}/connectors`) }),
  slack: (id: string) => ({ queryKey: ['slack', id], queryFn: () => api<SlackStatus>(`/api/agents/${id}/slack`) }),
  apiKeys: (id: string) => ({ queryKey: ['api-keys', id], queryFn: () => api<ApiKeyRecord[]>(`/api/agents/${id}/api-keys`) }),
  schedules: (agentId?: string) => ({
    queryKey: ['schedules', agentId ?? 'all'],
    queryFn: () => api<ScheduleWithDescription[]>(`/api/schedules${agentId ? `?agentId=${agentId}` : ''}`),
  }),
  sessions: (filter: { agentId?: string; channel?: string } = {}) => ({
    queryKey: ['sessions', filter.agentId ?? 'all', filter.channel ?? 'all'],
    queryFn: () => {
      const params = new URLSearchParams()
      if (filter.agentId) params.set('agentId', filter.agentId)
      if (filter.channel) params.set('channel', filter.channel)
      return api<SessionRecord[]>(`/api/sessions?${params}`)
    },
  }),
  usage: (days: number) => ({
    queryKey: ['usage', days],
    queryFn: () => api<{ days: number; agents: Array<{ agentId: string; conversations: number; turns: number; tokensIn: number; tokensOut: number; costUsd: number }> }>(`/api/usage?days=${days}`),
  }),
  members: () => ({ queryKey: ['members'], queryFn: () => api<UserRecord[]>('/api/members') }),
}

export function relativeTime(ms: number | null | undefined): string {
  if (!ms) return 'never'
  const diff = Date.now() - ms
  const future = diff < 0
  const abs = Math.abs(diff)
  const units: Array<[number, string]> = [[86_400_000, 'd'], [3_600_000, 'h'], [60_000, 'm']]
  for (const [size, label] of units) {
    if (abs >= size) {
      const n = Math.floor(abs / size)
      return future ? `in ${n}${label}` : `${n}${label} ago`
    }
  }
  return future ? 'in under a minute' : 'just now'
}

export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`
  return String(n)
}

export function isAdmin(user: UserRecord | null | undefined): boolean {
  return user?.role === 'owner' || user?.role === 'admin'
}
