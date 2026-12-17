import { defineConfig } from 'vite'
import { flue, flueWorkerConfig } from '@flue/vite'
import { cloudflare } from '@cloudflare/vite-plugin'

// Workers AI has no local emulator, so `vite dev` reaches it through a remote
// binding, which needs Node (Bun's fetch cannot carry Miniflare's proxy) and
// `wrangler login`. Under Bun, remote bindings are switched off: everything
// works locally except `cloudflare/...` models; use a provider key in
// .dev.vars (for example ANTHROPIC_API_KEY) or run dev with Node.
const underBun = Boolean((process.versions as Record<string, string | undefined>).bun)
// REMOTE_BINDINGS=0 also turns them off under Node (no `wrangler login` needed).
const remoteBindings = !underBun && process.env.REMOTE_BINDINGS !== '0'
if (underBun) console.warn('[tier2-agent] Running under Bun: Workers AI models are unavailable in local dev. See vite.config.ts.')

// Build only the Worker. The former web console is not a build input or an
// asset binding in the headless harness. flue() must come before cloudflare().
export default defineConfig({
  publicDir: false,
  plugins: [flue(), cloudflare({ config: flueWorkerConfig(), remoteBindings })],
})
