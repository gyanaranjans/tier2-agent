import { Hono } from 'hono'
import { createAgentRouter } from '@flue/runtime/routing'
import { Assistant } from './agents/assistant.ts'

/**
 * The Flue router for the Assistant agent, kept on its own Hono instance so
 * trusted server code (the API channel) can reach it without the console's
 * cookie guard, while public traffic only reaches it through app.ts.
 */
const router = new Hono()
router.route('/agents/assistant', createAgentRouter(Assistant))

export function agentRouterFetch(request: Request, env: unknown, ctx: ExecutionContext): Response | Promise<Response> {
  return router.fetch(request, env, ctx)
}
