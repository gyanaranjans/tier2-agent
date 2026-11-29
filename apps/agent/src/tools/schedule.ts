import * as v from 'valibot'
import { defineTool } from '@flue/runtime'
import { getDb } from '../env.ts'
import { createSchedule, deleteSchedule, getSchedule, listSchedules } from '../db/schedules.ts'
import { describeCron, isValidCron, isValidTimezone } from '../schedules/cron.ts'
import type { ToolContext } from './context.ts'

export function scheduleTools(ctx: ToolContext) {
  const defaultTz = ctx.config.agent.timezone || ctx.config.workspace.timezone || 'UTC'

  const create = defineTool({
    name: 'schedule_task',
    description: [
      'Schedule work for yourself to do later, once or on a repeating schedule. When it runs you get the prompt as a new request,',
      'with all your tools, and your final answer is posted to the target Slack channel (by default, where this conversation is).',
      'Use a 5-field cron expression for repeats (minute hour day-of-month month day-of-week, e.g. "0 9 * * 1-5" for weekdays at 09:00),',
      'or run_at (ISO 8601 with offset) for a one-off. Write the prompt as a complete instruction you will understand with no other context.',
    ].join(' '),
    input: v.object({
      name: v.pipe(v.string(), v.minLength(1), v.maxLength(80)),
      prompt: v.pipe(v.string(), v.minLength(5), v.maxLength(4000)),
      cron: v.optional(v.string()),
      run_at: v.optional(v.string()),
      timezone: v.optional(v.string()),
      slack_channel: v.optional(v.pipe(v.string(), v.description('Slack channel id to post results to. Defaults to the current conversation.'))),
    }),
    async run({ data }) {
      const timezone = data.timezone || defaultTz
      if (!isValidTimezone(timezone)) return { output: { ok: false, error: `Unknown timezone "${timezone}". Use an IANA name like Europe/London.` } }
      if (data.cron && !isValidCron(data.cron)) return { output: { ok: false, error: `"${data.cron}" is not a valid 5-field cron expression.` } }
      const runAt = data.run_at ? Date.parse(data.run_at) : null
      if (data.run_at && (!runAt || Number.isNaN(runAt))) return { output: { ok: false, error: 'run_at must be an ISO 8601 timestamp, for example 2026-12-01T09:00:00+05:30.' } }
      if (!data.cron && !runAt) return { output: { ok: false, error: 'Give either cron (repeating) or run_at (one-off).' } }
      const slack = data.slack_channel
        ? { channel: data.slack_channel }
        : ctx.slackTarget
          ? { channel: ctx.slackTarget.channel, ...(ctx.slackTarget.threadTs ? { threadTs: ctx.slackTarget.threadTs } : {}) }
          : undefined
      const schedule = await createSchedule(getDb(), {
        agentId: ctx.agentId,
        name: data.name,
        prompt: data.prompt,
        cron: data.cron ?? null,
        runAt,
        timezone,
        target: slack ? { slack } : {},
        createdBy: ctx.speaker(),
        createdVia: 'agent',
      })
      return {
        output: {
          ok: true,
          id: schedule.id,
          when: schedule.cron ? `${describeCron(schedule.cron)} (${timezone})` : new Date(schedule.runAt!).toISOString(),
          next_run_at: schedule.nextRunAt ? new Date(schedule.nextRunAt).toISOString() : null,
          posts_to: slack ? `Slack ${slack.channel}${slack.threadTs ? ' (this thread)' : ''}` : 'the console only',
        },
      }
    },
  })

  const list = defineTool({
    name: 'list_schedules',
    description: 'List your active and paused schedules.',
    async run() {
      const schedules = await listSchedules(getDb(), ctx.agentId)
      return {
        output: schedules.map((s) => ({
          id: s.id,
          name: s.name,
          status: s.status,
          when: s.cron ? `${describeCron(s.cron)} (${s.timezone})` : s.runAt ? new Date(s.runAt).toISOString() : null,
          next_run_at: s.nextRunAt ? new Date(s.nextRunAt).toISOString() : null,
          prompt: s.prompt.slice(0, 200),
        })),
      }
    },
  })

  const cancel = defineTool({
    name: 'cancel_schedule',
    description: 'Delete one of your schedules by id.',
    input: v.object({ id: v.string() }),
    async run({ data }) {
      const db = getDb()
      const schedule = await getSchedule(db, data.id)
      if (!schedule || schedule.agentId !== ctx.agentId) return { output: { ok: false, error: 'No schedule with that id.' } }
      await deleteSchedule(db, data.id)
      return { output: { ok: true, cancelled: schedule.name } }
    },
  })

  return [create, list, cancel]
}
