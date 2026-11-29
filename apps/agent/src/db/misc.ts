/**
 * Small D1 stores: skills, sessions, settings, sealed secrets, Slack channel
 * state, API keys and users. Each is a handful of statements; splitting them
 * into files bought nothing.
 */
import { decryptSecret, encryptSecret } from '@tier2-agent/security'
import type { ApiKeyRecord, Channel, Role, SessionRecord, SkillRecord, UserRecord } from '../shared/types.ts'

// ── skills ──────────────────────────────────────────────────────────────────

export async function listSkills(db: D1Database, agentId: string): Promise<SkillRecord[]> {
  const rows = await db
    .prepare('SELECT name, description, instructions, enabled, updated_at FROM skills WHERE agent_id = ? ORDER BY name')
    .bind(agentId)
    .all<{ name: string; description: string; instructions: string; enabled: number; updated_at: number }>()
  return (rows.results ?? []).map((row) => ({
    name: row.name,
    description: row.description,
    instructions: row.instructions,
    enabled: row.enabled === 1,
    updatedAt: row.updated_at,
  }))
}

export async function putSkill(db: D1Database, agentId: string, skill: Omit<SkillRecord, 'updatedAt'>): Promise<void> {
  await db
    .prepare(
      `INSERT INTO skills (agent_id, name, description, instructions, enabled, updated_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (agent_id, name) DO UPDATE SET description = excluded.description, instructions = excluded.instructions,
         enabled = excluded.enabled, updated_at = excluded.updated_at`,
    )
    .bind(agentId, skill.name, skill.description, skill.instructions, skill.enabled ? 1 : 0, Date.now())
    .run()
}

export async function deleteSkill(db: D1Database, agentId: string, name: string): Promise<void> {
  await db.prepare('DELETE FROM skills WHERE agent_id = ? AND name = ?').bind(agentId, name).run()
}

// ── sessions ────────────────────────────────────────────────────────────────

interface SessionRow {
  id: string
  agent_id: string
  channel: Channel
  title: string
  started_by: string | null
  started_at: number
  last_active_at: number
  turns: number
  tokens_in: number
  tokens_out: number
  cost_usd: number
  status: string
  last_error: string | null
}

function toSession(row: SessionRow): SessionRecord {
  return {
    id: row.id,
    agentId: row.agent_id,
    channel: row.channel,
    title: row.title,
    startedBy: row.started_by,
    startedAt: row.started_at,
    lastActiveAt: row.last_active_at,
    turns: row.turns,
    tokensIn: row.tokens_in,
    tokensOut: row.tokens_out,
    costUsd: row.cost_usd,
    // A response that failed before the finish hook never marks the row idle.
    // Anything still "running" after 10 quiet minutes is not running.
    status: row.status === 'running' && Date.now() - row.last_active_at > 10 * 60_000 ? 'stalled' : row.status,
    lastError: row.last_error,
  }
}

export async function touchSession(
  db: D1Database,
  input: { id: string; agentId: string; channel: Channel; title: string; startedBy?: string | null },
): Promise<void> {
  const now = Date.now()
  await db
    .prepare(
      `INSERT INTO sessions (id, agent_id, channel, title, started_by, started_at, last_active_at, turns, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1, 'running')
       ON CONFLICT (id) DO UPDATE SET last_active_at = excluded.last_active_at, turns = sessions.turns + 1,
         status = 'running', last_error = NULL,
         title = CASE WHEN sessions.title = '' THEN excluded.title ELSE sessions.title END`,
    )
    .bind(input.id, input.agentId, input.channel, input.title.slice(0, 80), input.startedBy ?? null, now, now)
    .run()
}

export async function finishSession(
  db: D1Database,
  id: string,
  usage: { tokensIn: number; tokensOut: number; costUsd: number; status?: string; error?: string | null },
): Promise<void> {
  await db
    .prepare('UPDATE sessions SET tokens_in = ?, tokens_out = ?, cost_usd = ?, status = ?, last_error = ?, last_active_at = ? WHERE id = ?')
    .bind(usage.tokensIn, usage.tokensOut, usage.costUsd, usage.status ?? 'idle', usage.error ?? null, Date.now(), id)
    .run()
}

export async function listSessions(
  db: D1Database,
  filter: { agentId?: string; channel?: Channel; limit?: number },
): Promise<SessionRecord[]> {
  const where: string[] = []
  const args: unknown[] = []
  if (filter.agentId) { where.push('agent_id = ?'); args.push(filter.agentId) }
  if (filter.channel) { where.push('channel = ?'); args.push(filter.channel) }
  const sql = `SELECT * FROM sessions ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY last_active_at DESC LIMIT ?`
  const rows = await db.prepare(sql).bind(...args, Math.min(filter.limit ?? 100, 500)).all<SessionRow>()
  return (rows.results ?? []).map(toSession)
}

export async function getSession(db: D1Database, id: string): Promise<SessionRecord | null> {
  const row = await db.prepare('SELECT * FROM sessions WHERE id = ?').bind(id).first<SessionRow>()
  return row ? toSession(row) : null
}

export async function usageSummary(db: D1Database, sinceMs: number) {
  const rows = await db
    .prepare(
      `SELECT agent_id, COUNT(*) AS conversations, SUM(turns) AS turns, SUM(tokens_in) AS tokens_in,
              SUM(tokens_out) AS tokens_out, SUM(cost_usd) AS cost_usd
       FROM sessions WHERE last_active_at >= ? GROUP BY agent_id`,
    )
    .bind(sinceMs)
    .all<{ agent_id: string; conversations: number; turns: number; tokens_in: number; tokens_out: number; cost_usd: number }>()
  return (rows.results ?? []).map((row) => ({
    agentId: row.agent_id,
    conversations: row.conversations,
    turns: row.turns ?? 0,
    tokensIn: row.tokens_in ?? 0,
    tokensOut: row.tokens_out ?? 0,
    costUsd: row.cost_usd ?? 0,
  }))
}

// ── settings ────────────────────────────────────────────────────────────────

export async function getSetting(db: D1Database, key: string): Promise<string | null> {
  const row = await db.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first<{ value: string }>()
  return row?.value ?? null
}

export async function setSetting(db: D1Database, key: string, value: string): Promise<void> {
  await db
    .prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value')
    .bind(key, value)
    .run()
}

export async function getWorkspace(db: D1Database): Promise<{ name: string; timezone: string }> {
  const [name, timezone] = await Promise.all([getSetting(db, 'workspace_name'), getSetting(db, 'timezone')])
  return { name: name ?? 'My team', timezone: timezone ?? 'UTC' }
}

// ── sealed agent secrets ────────────────────────────────────────────────────

export type SecretKind = 'slack_bot_token' | 'slack_signing_secret'

export async function putSecret(db: D1Database, keys: Array<string | undefined>, agentId: string, kind: SecretKind, value: string): Promise<void> {
  const sealed = await encryptSecret(value, keys)
  await db
    .prepare(
      `INSERT INTO agent_secrets (agent_id, kind, ciphertext, iv, updated_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (agent_id, kind) DO UPDATE SET ciphertext = excluded.ciphertext, iv = excluded.iv, updated_at = excluded.updated_at`,
    )
    .bind(agentId, kind, sealed.ciphertext, sealed.iv, Date.now())
    .run()
}

export async function getSecret(db: D1Database, keys: Array<string | undefined>, agentId: string, kind: SecretKind): Promise<string | undefined> {
  const row = await db
    .prepare('SELECT ciphertext, iv FROM agent_secrets WHERE agent_id = ? AND kind = ?')
    .bind(agentId, kind)
    .first<{ ciphertext: string; iv: string }>()
  return row ? decryptSecret(row.ciphertext, row.iv, keys) : undefined
}

export async function deleteSecrets(db: D1Database, agentId: string, kinds: SecretKind[]): Promise<void> {
  for (const kind of kinds) await db.prepare('DELETE FROM agent_secrets WHERE agent_id = ? AND kind = ?').bind(agentId, kind).run()
}

// ── Slack channel state ─────────────────────────────────────────────────────

export interface SlackChannelRow {
  agent_id: string
  team_id: string | null
  team_name: string | null
  bot_user_id: string | null
  status: string
  last_event_at: number | null
}

export async function getSlackChannel(db: D1Database, agentId: string): Promise<SlackChannelRow | null> {
  return db.prepare('SELECT * FROM slack_channels WHERE agent_id = ?').bind(agentId).first<SlackChannelRow>()
}

export async function putSlackChannel(db: D1Database, agentId: string, patch: Partial<Omit<SlackChannelRow, 'agent_id'>>): Promise<void> {
  const current = await getSlackChannel(db, agentId)
  const next = { team_id: null, team_name: null, bot_user_id: null, status: 'pending', last_event_at: null, ...current, ...patch }
  await db
    .prepare(
      `INSERT INTO slack_channels (agent_id, team_id, team_name, bot_user_id, status, last_event_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (agent_id) DO UPDATE SET team_id = excluded.team_id, team_name = excluded.team_name, bot_user_id = excluded.bot_user_id,
         status = excluded.status, last_event_at = excluded.last_event_at, updated_at = excluded.updated_at`,
    )
    .bind(agentId, next.team_id, next.team_name, next.bot_user_id, next.status, next.last_event_at, Date.now())
    .run()
}

export async function deleteSlackChannel(db: D1Database, agentId: string): Promise<void> {
  await db.prepare('DELETE FROM slack_channels WHERE agent_id = ?').bind(agentId).run()
}

/** Returns false when the event was already seen. Backstop for Flue's idempotency key. */
export async function claimSlackEvent(db: D1Database, eventId: string): Promise<boolean> {
  const result = await db
    .prepare('INSERT INTO slack_events (event_id, received_at) VALUES (?, ?) ON CONFLICT DO NOTHING')
    .bind(eventId, Date.now())
    .run()
  return (result.meta.changes ?? 0) > 0
}

export async function pruneSlackEvents(db: D1Database): Promise<void> {
  await db.prepare('DELETE FROM slack_events WHERE received_at < ?').bind(Date.now() - 86_400_000).run()
}

// ── API keys ────────────────────────────────────────────────────────────────

export async function listApiKeys(db: D1Database, agentId: string): Promise<ApiKeyRecord[]> {
  const rows = await db
    .prepare('SELECT id, agent_id, name, prefix, created_at, last_used_at, revoked_at FROM api_keys WHERE agent_id = ? ORDER BY created_at DESC')
    .bind(agentId)
    .all<{ id: string; agent_id: string; name: string; prefix: string; created_at: number; last_used_at: number | null; revoked_at: number | null }>()
  return (rows.results ?? []).map((row) => ({
    id: row.id,
    agentId: row.agent_id,
    name: row.name,
    prefix: row.prefix,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
    revokedAt: row.revoked_at,
  }))
}

export async function insertApiKey(
  db: D1Database,
  key: { id: string; agentId: string; name: string; hash: string; prefix: string; createdBy: string },
): Promise<void> {
  await db
    .prepare('INSERT INTO api_keys (id, agent_id, name, key_hash, prefix, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(key.id, key.agentId, key.name, key.hash, key.prefix, key.createdBy, Date.now())
    .run()
}

export async function findApiKey(db: D1Database, hash: string): Promise<{ id: string; agentId: string } | null> {
  const row = await db
    .prepare('SELECT id, agent_id FROM api_keys WHERE key_hash = ? AND revoked_at IS NULL')
    .bind(hash)
    .first<{ id: string; agent_id: string }>()
  if (!row) return null
  await db.prepare('UPDATE api_keys SET last_used_at = ? WHERE id = ?').bind(Date.now(), row.id).run()
  return { id: row.id, agentId: row.agent_id }
}

export async function revokeApiKey(db: D1Database, agentId: string, id: string): Promise<void> {
  await db.prepare('UPDATE api_keys SET revoked_at = ? WHERE id = ? AND agent_id = ?').bind(Date.now(), id, agentId).run()
}

// ── users ───────────────────────────────────────────────────────────────────

interface UserRow {
  id: string
  email: string
  name: string
  password_hash: string | null
  role: Role
  must_change_password: number
  created_at: number
}

function toUser(row: UserRow): UserRecord {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
    mustChangePassword: row.must_change_password === 1,
    createdAt: row.created_at,
  }
}

export async function countUsers(db: D1Database): Promise<number> {
  const row = await db.prepare('SELECT COUNT(*) AS n FROM users').first<{ n: number }>()
  return row?.n ?? 0
}

export async function findUserByEmail(db: D1Database, email: string): Promise<(UserRecord & { passwordHash: string | null }) | null> {
  const row = await db.prepare('SELECT * FROM users WHERE email = ?').bind(email.trim()).first<UserRow>()
  return row ? { ...toUser(row), passwordHash: row.password_hash } : null
}

export async function getUser(db: D1Database, id: string): Promise<UserRecord | null> {
  const row = await db.prepare('SELECT * FROM users WHERE id = ?').bind(id).first<UserRow>()
  return row ? toUser(row) : null
}

export async function listUsers(db: D1Database): Promise<UserRecord[]> {
  const rows = await db.prepare('SELECT * FROM users ORDER BY created_at').all<UserRow>()
  return (rows.results ?? []).map(toUser)
}

export async function insertUser(
  db: D1Database,
  user: { id: string; email: string; name: string; passwordHash: string | null; role: Role; mustChangePassword: boolean },
): Promise<void> {
  await db
    .prepare('INSERT INTO users (id, email, name, password_hash, role, must_change_password, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(user.id, user.email.trim(), user.name, user.passwordHash, user.role, user.mustChangePassword ? 1 : 0, Date.now())
    .run()
}

export async function updateUser(
  db: D1Database,
  id: string,
  patch: { name?: string; role?: Role; passwordHash?: string; mustChangePassword?: boolean },
): Promise<void> {
  const sets: string[] = []
  const args: unknown[] = []
  if (patch.name !== undefined) { sets.push('name = ?'); args.push(patch.name) }
  if (patch.role !== undefined) { sets.push('role = ?'); args.push(patch.role) }
  if (patch.passwordHash !== undefined) { sets.push('password_hash = ?'); args.push(patch.passwordHash) }
  if (patch.mustChangePassword !== undefined) { sets.push('must_change_password = ?'); args.push(patch.mustChangePassword ? 1 : 0) }
  if (!sets.length) return
  await db.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`).bind(...args, id).run()
}

export async function deleteUser(db: D1Database, id: string): Promise<void> {
  await db.prepare('DELETE FROM users WHERE id = ?').bind(id).run()
}
