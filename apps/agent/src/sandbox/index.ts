import { getSandbox } from '@cloudflare/sandbox'
import { cloudflareSandbox } from '@flue/runtime/cloudflare'
import type { SandboxFactory } from '@flue/runtime'
import type { SandboxMode } from '../shared/types.ts'
import { getEnv } from '../env.ts'
import { e2bSandbox } from './e2b.ts'
import { trackedSandbox } from './tracked.ts'

/**
 * The sandbox for one conversation, or null when the agent has none or the
 * deployment cannot provide the mode it asked for. Cloudflare sandboxes are
 * keyed by conversation id, so each conversation keeps its own filesystem.
 */
export function sandboxFor(input: {
  mode: SandboxMode
  conversationId: string
  e2bSandboxId: string | null
  setE2bSandboxId: (id: string | null) => void
  onExec: (command: string) => void
}): { factory: SandboxFactory; cwd: string } | { factory: null; reason: string } {
  const env = getEnv()
  if (input.mode === 'none') return { factory: null, reason: 'This agent has no sandbox.' }
  if (input.mode === 'cloudflare') {
    if (!env.Sandbox) return { factory: null, reason: 'The Sandbox binding is missing from wrangler.jsonc.' }
    const sandboxId = input.conversationId.toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 63)
    const inner = cloudflareSandbox(getSandbox(env.Sandbox as any, sandboxId) as any)
    return { factory: trackedSandbox(inner, { onExec: input.onExec, cwd: '/workspace' }), cwd: '/workspace' }
  }
  if (!env.E2B_API_KEY) return { factory: null, reason: 'E2B_API_KEY is not set.' }
  const inner = e2bSandbox({
    apiKey: env.E2B_API_KEY,
    template: env.E2B_TEMPLATE,
    domain: env.E2B_DOMAIN,
    sandboxId: input.e2bSandboxId,
    setSandboxId: input.setE2bSandboxId,
  })
  return { factory: trackedSandbox(inner, { onExec: input.onExec, cwd: '/home/user' }), cwd: '/home/user' }
}
