import { dispatch } from '@flue/runtime'
import { Assistant } from '../agents/assistant.ts'
import { getAgent } from '../db/agents.ts'
import { claimDueSchedules, completeScheduleRun } from '../db/schedules.ts'
import { pruneSlackEvents } from '../db/misc.ts'
import type { ScheduleRecord } from '../shared/types.ts'
import { conversationId } from '../lib/ids.ts'
import { seedWithConfig } from '../runtime/config.ts'

/**
 * Called by the Worker cron trigger every minute. Each schedule runs into one
 * continuing conversation, so a daily digest can see what it said yesterday.
 */
export async function runDueSchedules(db: D1Database): Promise<{ dispatched: number; failed: number }> {
  const due = await claimDueSchedules(db)
  let dispatched = 0
  let failed = 0
  for (const schedule of due) {
    try {
      await dispatchSchedule(db, schedule)
      await completeScheduleRun(db, schedule, { ok: true })
      dispatched++
    } catch (error) {
      failed++
      await completeScheduleRun(db, schedule, { ok: false, error: error instanceof Error ? error.message : String(error) })
    }
  }
  if (new Date().getUTCMinutes() === 0) await pruneSlackEvents(db).catch(() => {})
  return { dispatched, failed }
}

export async function dispatchSchedule(db: D1Database, schedule: ScheduleRecord): Promise<void> {
  const agent = await getAgent(db, schedule.agentId)
  if (!agent) throw new Error('Agent no longer exists.')
  if (!agent.enabled) throw new Error('Agent is disabled.')
  const runNumber = schedule.runCount + 1
  await dispatch(Assistant, {
    id: conversationId(agent.id, 'schedule', schedule.id),
    idempotencyKey: `${schedule.id}:${runNumber}:${schedule.nextRunAt ?? Date.now()}`,
    initialData: await seedWithConfig(db, agent, { schedule: { scheduleId: schedule.id }, startedBy: schedule.createdBy ?? undefined }),
    message: {
      kind: 'signal',
      type: 'schedule.run',
      body: `Scheduled task "${schedule.name}" (run ${runNumber}):\n\n${schedule.prompt}`,
      attributes: {
        channel: 'schedule',
        scheduleId: schedule.id,
        speaker: schedule.createdBy ?? 'schedule',
        ...(schedule.target.slack ? { slackChannel: schedule.target.slack.channel } : {}),
        ...(schedule.target.slack?.threadTs ? { slackThread: schedule.target.slack.threadTs } : {}),
      },
    },
  } as any)
}
