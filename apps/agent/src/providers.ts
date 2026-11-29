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
  const baseUrl = env.LOCAL_MODEL_URL
  if (!baseUrl) return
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
