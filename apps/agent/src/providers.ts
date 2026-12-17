/**
 * Optional model providers registered at startup.
 *
 * LOCAL_MODEL_URL points the `local` provider at any OpenAI-compatible chat
 * completions endpoint: Ollama (http://localhost:11434/v1), LM Studio, vLLM,
 * or the scripted mock in scripts/mock-services.ts that the end-to-end test
 * uses. Agents then use the model `local/<LOCAL_MODEL_ID>`.
 */
import { createProvider } from '@earendil-works/pi-ai'
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy'
import { setProvider } from '@flue/runtime'

export function registerOptionalProviders(env: Record<string, string | undefined>): void {
  const configuredUrl = env.LOCAL_MODEL_URL
  if (!configuredUrl) return
  let url: URL
  try { url = new URL(configuredUrl) } catch { throw new Error('The OpenAI-compatible endpoint URL is invalid.') }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (url.username || url.password || url.search || url.hash ||
      (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback && env.DEV_ALLOW_LOCAL_URLS === '1'))) {
    throw new Error('Use an HTTPS OpenAI-compatible endpoint without embedded credentials. Loopback HTTP requires the local development opt-in.')
  }
  const baseUrl = url.href.replace(/\/$/, '')
  const id = env.LOCAL_MODEL_ID || 'default'
  const apiKey = env.LOCAL_MODEL_KEY
  setProvider(
    createProvider({
      id: 'local',
      auth: { apiKey: { name: 'Local model', resolve: async () => ({ auth: { apiKey: apiKey || 'local' } }) } },
      models: [
        {
          id,
          name: `Local ${id}`,
          api: 'openai-completions',
          provider: 'local',
          baseUrl,
          reasoning: false,
          input: ['text', 'image'],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          contextWindow: Number(env.LOCAL_MODEL_CONTEXT ?? 128_000),
          maxTokens: 8192,
        },
      ],
      api: openAICompletionsApi(),
    } as any),
  )
}
