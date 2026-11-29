import type { ScheduleRecord, ScheduleTarget } from '../shared/types.ts'
import { newId } from '../lib/ids.ts'
import { nextCronRun } from '../schedules/cron.ts'

interface ScheduleRow {
  id: string
  agent_id: string
  name: string
  prompt: string
  cron: string | null
  run_at: number | null
  timezone: string
  target_json: string
  status: ScheduleRecord['status']
  next_run_at: number | null
  last_run_at: number | null
  last_status: string | null
  last_error: string | null
  run_count: number
  created_by: string | null
  created_via: string
  created_at: number
}

function toSchedule(row: ScheduleRow): ScheduleRecord {
  let target: ScheduleTarget = {}
  try {
    target = JSON.parse(row.target_json)
  } catch {}
  return {
    id: row.id,
    agentId: row.agent_id,
    name: row.name,
    prompt: row.prompt,
    cron: row.cron,
    runAt: row.run_at,
    timezone: row.timezone,
    target,
    status: row.status,
    nextRunAt: row.next_run_at,
    lastRunAt: row.last_run_at,
    lastStatus: row.last_status,
    lastError: row.last_error,
    runCount: row.run_count,
    createdBy: row.created_by,
    createdVia: row.created_via,
    createdAt: row.created_at,
  }
}

export interface ScheduleInput {
  agentId: string
  name: string
  prompt: string
  cron?: string | null
  runAt?: number | null
  timezone: string
  target: ScheduleTarget
  createdBy?: string | null
  createdVia: 'console' | 'agent' | 'api'
}

export function computeNextRun(input: { cron?: string | null; runAt?: number | null; timezone: string }, after = Date.now()): number | null {
  if (input.cron) return nextCronRun(input.cron, input.timezone, after)
  if (input.runAt) return input.runAt > after ? input.runAt : after
  return null
}

export async function createSchedule(db: D1Database, input: ScheduleInput): Promise<ScheduleRecord> {
  if (!input.cron && !input.runAt) throw new Error('A schedule needs a cron expression or a run time.')
  const id = newId('sch')
  const now = Date.now()
  const next = computeNextRun(input, now)
  await db
    .prepare(
      `INSERT INTO schedules (id, agent_id, name, prompt, cron, run_at, timezone, target_json, status, next_run_at,
         created_by, created_via, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?)`,
    )
    .bind(id, input.agentId, input.name, input.prompt, input.cron ?? null, input.runAt ?? null, input.timezone,
      JSON.stringify(input.target), next, input.createdBy ?? null, input.createdVia, now, now)
    .run()
  return (await getSchedule(db, id))!
}

export async function getSchedule(db: D1Database, id: string): Promise<ScheduleRecord | null> {
  const row = await db.prepare('SELECT * FROM schedules WHERE id = ?').bind(id).first<ScheduleRow>()
  return row ? toSchedule(row) : null
}

export async function listSchedules(db: D1Database, agentId?: string): Promise<ScheduleRecord[]> {
  const rows = agentId
    ? await db.prepare("SELECT * FROM schedules WHERE agent_id = ? AND status != 'done' ORDER BY next_run_at").bind(agentId).all<ScheduleRow>()
    : await db.prepare("SELECT * FROM schedules WHERE status != 'done' ORDER BY next_run_at").all<ScheduleRow>()
  return (rows.results ?? []).map(toSchedule)
}

export async function updateSchedule(
  db: D1Database,
  id: string,
  patch: Partial<Pick<ScheduleInput, 'name' | 'prompt' | 'cron' | 'runAt' | 'timezone' | 'target'>> & { status?: 'active' | 'paused' },
): Promise<ScheduleRecord | null> {
  const current = await getSchedule(db, id)
  if (!current) return null
  const merged = {
    name: patch.name ?? current.name,
    prompt: patch.prompt ?? current.prompt,
    cron: patch.cron !== undefined ? patch.cron : current.cron,
    runAt: patch.runAt !== undefined ? patch.runAt : current.runAt,
    timezone: patch.timezone ?? current.timezone,
    target: patch.target ?? current.target,
    status: patch.status ?? (current.status === 'running' ? 'running' : current.status),
  }
  const next = computeNextRun(merged)
  await db
    .prepare('UPDATE schedules SET name = ?, prompt = ?, cron = ?, run_at = ?, timezone = ?, target_json = ?, status = ?, next_run_at = ?, updated_at = ? WHERE id = ?')
    .bind(merged.name, merged.prompt, merged.cron, merged.runAt, merged.timezone, JSON.stringify(merged.target), merged.status, next, Date.now(), id)
    .run()
  return getSchedule(db, id)
}

export async function deleteSchedule(db: D1Database, id: string): Promise<void> {
  await db.prepare('DELETE FROM schedules WHERE id = ?').bind(id).run()
}

const LEASE_MS = 15 * 60_000

/**
 * Claim due schedules. The conditional UPDATE's change count is the lock, so
 * two overlapping cron invocations cannot both run the same schedule. A run
 * whose lease expired (the Worker died mid-dispatch) is reclaimed.
 */
export async function claimDueSchedules(db: D1Database, now = Date.now(), limit = 20): Promise<ScheduleRecord[]> {
  const due = await db
    .prepare(
      `SELECT * FROM schedules
       WHERE (status = 'active' AND next_run_at IS NOT NULL AND next_run_at <= ?)
          OR (status = 'running' AND lease_until IS NOT NULL AND lease_until <= ?)
       ORDER BY next_run_at LIMIT ?`,
    )
    .bind(now, now, limit)
    .all<ScheduleRow>()
  const claimed: ScheduleRecord[] = []
  for (const row of due.results ?? []) {
    const result = await db
      .prepare(
        `UPDATE schedules SET status = 'running', lease_until = ?, updated_at = ?
         WHERE id = ? AND ((status = 'active' AND next_run_at <= ?) OR (status = 'running' AND lease_until <= ?))`,
      )
      .bind(now + LEASE_MS, now, row.id, now, now)
      .run()
    if ((result.meta.changes ?? 0) > 0) claimed.push(toSchedule(row))
  }
  return claimed
}

/** Re-arm after a dispatch: recurring schedules get their next slot, one-shots finish. */
export async function completeScheduleRun(db: D1Database, schedule: ScheduleRecord, outcome: { ok: boolean; error?: string }): Promise<void> {
  const now = Date.now()
  const next = schedule.cron ? nextCronRun(schedule.cron, schedule.timezone, now) : null
  const status = schedule.cron && next ? 'active' : 'done'
  await db
    .prepare(
      `UPDATE schedules SET status = ?, next_run_at = ?, lease_until = NULL, last_run_at = ?, last_status = ?, last_error = ?,
         run_count = run_count + 1, updated_at = ? WHERE id = ?`,
    )
    .bind(status, next, now, outcome.ok ? 'dispatched' : 'failed', outcome.error ?? null, now, schedule.id)
    .run()
}

export async function markRunNow(db: D1Database, id: string): Promise<void> {
  await db.prepare("UPDATE schedules SET next_run_at = ?, status = 'active', updated_at = ? WHERE id = ? AND status IN ('active', 'paused', 'done')").bind(Date.now(), Date.now(), id).run()
}
