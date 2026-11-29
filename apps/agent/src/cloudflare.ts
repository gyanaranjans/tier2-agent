/**
 * Worker-level exports that are not HTTP (Flue keeps HTTP in app.ts).
 *
 * - Sandbox: the Cloudflare Sandbox Durable Object (container-backed).
 * - scheduled: the cron trigger in wrangler.jsonc, once a minute.
 */
import { runDueSchedules } from './schedules/runner.ts'

export { Sandbox } from '@cloudflare/sandbox'

export default {
  async scheduled(_controller: ScheduledController, env: { DB: D1Database }, ctx: ExecutionContext) {
    ctx.waitUntil(
      runDueSchedules(env.DB)
        .then((result) => {
          if (result.dispatched || result.failed) console.log(JSON.stringify({ event: 'schedules', ...result }))
        })
        .catch((error) => console.error('[schedules] run failed', error)),
    )
  },
}
