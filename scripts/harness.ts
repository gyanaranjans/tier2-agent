import { mkdir, open, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, dirname } from 'node:path'
import { createInterface } from 'node:readline/promises'

type Json = Record<string, any>
const commands = ['health', 'setup', 'model', 'provider-connect', 'slack-manifest', 'slack-connect', 'chat']
const [command, agentId = 'assistant', conversationId] = process.argv.slice(2)
if (!command || command === 'help' || command === '--help') {
  console.log('bun run harness <health|setup|model|provider-connect|slack-manifest|slack-connect|chat> [agent-id] [model or conversation ID]')
  console.log('bun run harness provider-connect <workers-ai|openai|anthropic|gemini|compatible> [agent-id]')
  console.log('Set TIER2_URL to your Worker URL, or omit it for http://127.0.0.1:5173.')
  process.exit(0)
}
if (!commands.includes(command) || !/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/.test(agentId)) {
  console.error('Unknown command or invalid agent id. Run: bun run harness help')
  process.exit(2)
}

const sensitive = new Set<string>()
let base: URL
try {
  base = new URL(process.env.TIER2_URL ?? 'http://127.0.0.1:5173')
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname)
  if ((!local || base.protocol !== 'http:') && base.protocol !== 'https:') throw new Error()
  if (base.username || base.password || base.search || base.hash || base.pathname !== '/') throw new Error()
} catch {
  console.error('TIER2_URL must be a bare HTTPS origin, or HTTP on localhost for development.')
  process.exit(2)
}
const keyFile = process.env.TIER2_KEY_FILE ?? join(homedir(), '.config', 'tier2-agent-harness', base.host.replaceAll(/[^a-zA-Z0-9.-]/g, '_'), agentId + '.key')
let cookie = ''

async function ask(env: string, label: string, secret = false): Promise<string> {
  const fromEnv = process.env[env]
  let result: string
  if (fromEnv !== undefined) {
    result = fromEnv
  } else {
    if (!process.stdin.isTTY || !process.stderr.isTTY) throw new Error(label + ' requires an interactive terminal or ' + env + ' in the environment.')
    if (secret) {
      // Read through readline but block terminal output, including typed values.
      const { Writable } = await import('node:stream')
      const muted = Object.assign(new Writable({ write(_chunk, _encoding, done) { done() } }), { isTTY: true, columns: process.stderr.columns ?? 80 })
      const rl = createInterface({ input: process.stdin, output: muted, terminal: true, historySize: 0 })
      rl.once('SIGINT', () => { rl.close(); process.stderr.write('\n'); process.exit(130) })
      process.stderr.write(label + ': ')
      try { result = await rl.question('') } finally { rl.close(); process.stderr.write('\n') }
    } else {
      const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: true, historySize: 0 })
      try { result = await rl.question(label + ': ') } finally { rl.close() }
    }
  }
  if (!result.trim()) throw new Error(label + ' is required.')
  if (secret) sensitive.add(result)
  return result
}

async function request(method: string, path: string, body?: Json, token?: string) {
  const response = await fetch(base.origin + path, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
      Origin: base.origin,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(65_000),
  })
  const set = response.headers.get('set-cookie')
  if (set?.startsWith('t2a_session=')) {
    cookie = set.split(';')[0]!
    sensitive.add(cookie)
  }
  const data = await response.json().catch(() => ({})) as Json
  if (!response.ok) throw new Error(typeof data.error === 'string' ? data.error : 'HTTP ' + response.status)
  return data
}

async function signIn() {
  const state = await request('GET', '/api/auth/state')
  if (!state.configured) throw new Error('The Worker has no SECRET_KEY. Set it before configuring the harness.')
  if (state.accessMode) throw new Error('This first-release CLI supports password-auth deployments, not Cloudflare Access SSO.')
  const email = await ask('TIER2_EMAIL', 'Owner email')
  const password = await ask('TIER2_PASSWORD', 'Owner password', true)
  if (state.needsSetup) {
    if (command !== 'setup') throw new Error('Run the setup command first.')
    const setupToken = await ask('TIER2_SETUP_TOKEN', 'Setup token', true)
    const workspaceName = await ask('TIER2_WORKSPACE', 'Workspace name')
    await request('POST', '/api/auth/setup', { email, password, setupToken, workspaceName, name: email.split('@')[0] })
  } else {
    await request('POST', '/api/auth/login', { email, password })
  }
  if (!cookie) throw new Error('No session was received.')
}

const agentPath = '/api/agents/' + agentId
async function main() {
  if (command === 'health') {
    const result = await request('GET', '/health')
    if (result.ok !== true) throw new Error('The Worker did not report healthy.')
    console.log('Healthy: ' + base.origin)
    return
  }
  if (command === 'chat') {
    const token = (process.env.TIER2_AGENT_KEY ?? await readFile(keyFile, 'utf8')).trim()
    sensitive.add(token)
    const text = process.env.TIER2_MESSAGE ?? (process.stdin.isTTY ? await ask('TIER2_MESSAGE', 'Message') : await Bun.stdin.text())
    if (!text.trim()) throw new Error('Enter a nonempty message.')
    const result = await request('POST', '/api/v1/agents/' + agentId + '/messages', { text, conversationId, wait: true }, token)
    if (result.pending) {
      console.log('Still working. Conversation: ' + result.conversationId + '. Use the same ID for your next message.')
    } else {
      console.log(result.reply ?? '')
      console.error('Conversation: ' + result.conversationId)
    }
    return
  }
  if (command === 'provider-connect') {
    const provider = {
      'workers-ai': { secrets: [], model: 'cloudflare/@cf/openai/gpt-oss-120b' },
      openai: { secrets: ['OPENAI_API_KEY'], model: 'openai/gpt-5.5' },
      anthropic: { secrets: ['ANTHROPIC_API_KEY'], model: 'anthropic/claude-sonnet-4-6' },
      gemini: { secrets: ['GEMINI_API_KEY'], model: 'google/gemini-flash-latest' },
      compatible: { secrets: ['LOCAL_MODEL_URL', 'LOCAL_MODEL_ID', 'LOCAL_MODEL_KEY'], model: 'local/ENTER_YOUR_MODEL_ID' },
    }[agentId]
    if (!provider) throw new Error('Choose workers-ai, openai, anthropic, gemini, or compatible.')
    const target = conversationId ?? 'assistant'
    if (!/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/.test(target)) throw new Error('Invalid agent ID.')
    if (provider.secrets.length) {
      console.log('Store provider values through Wrangler prompts on your own installation (LOCAL_MODEL_KEY is needed only if the endpoint requires it):')
      for (const name of provider.secrets) console.log(`(cd apps/agent && bunx wrangler secret put ${name})`)
    } else {
      console.log('Workers AI uses the native AI binding; no separate key is needed.')
    }
    console.log(`bun run harness model ${target} ${provider.model}`)
    console.log('Then run a test message. This command did not connect a provider or change anything.')
    return
  }
  await signIn()
  try {
    if (command === 'setup') {
      const agents = await request('GET', '/api/agents') as unknown as Array<Json>
      if (!agents.some(agent => agent.id === agentId)) {
        await request('POST', '/api/agents', { id: agentId, name: process.env.TIER2_AGENT_NAME ?? agentId, sandbox: 'none', model: process.env.TIER2_MODEL || undefined })
      }
      await mkdir(dirname(keyFile), { mode: 0o700, recursive: true })
      let file
      try { file = await open(keyFile, 'wx', 0o600) } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
          console.log('Agent ready: ' + agentId + '. Kept the existing local chat key.')
          return
        }
        throw err
      }
      try {
        const { key } = await request('POST', agentPath + '/api-keys', { name: 'Terminal' })
        if (typeof key !== 'string') throw new Error('The Worker did not return a chat key.')
        sensitive.add(key)
        await file.writeFile(key + '\n', 'utf8')
      } catch (error) {
        throw new Error((error instanceof Error ? error.message : 'Key setup failed.') + ' If the local key file is empty, remove it before running setup again.')
      } finally { await file.close() }
      console.log('Agent ready: ' + agentId + '. Saved a local chat key with owner-only permissions.')
    } else if (command === 'model') {
      const model = conversationId
      if (!model || !/^[a-z0-9_-]+\/[^\s]+$/i.test(model) || model.length > 180) {
        throw new Error('Specify a model as provider/model, for example openai/gpt-5.5.')
      }
      const updated = await request('PATCH', agentPath, { model })
      if (updated.model !== model) throw new Error('The Worker did not confirm the requested model.')
      console.log('Model for ' + agentId + ': ' + model)
    } else if (command === 'slack-manifest') {
      const result = await request('GET', agentPath + '/slack')
      console.log(JSON.stringify(result.manifest, null, 2))
    } else if (command === 'slack-connect') {
      const botToken = await ask('TIER2_SLACK_BOT_TOKEN', 'Slack bot token', true)
      const signingSecret = await ask('TIER2_SLACK_SIGNING_SECRET', 'Slack signing secret', true)
      const result = await request('PUT', agentPath + '/slack', { botToken, signingSecret })
      console.log('Slack connected for ' + agentId + ' (' + (result.teamName || result.teamId) + ').')
    }
  } finally {
    await request('POST', '/api/auth/logout').catch(() => {})
  }
}

try {
  await main()
} catch (error) {
  let message = error instanceof Error ? error.message : 'Unknown error'
  for (const secret of sensitive) if (secret) message = message.replaceAll(secret, '[redacted]')
  console.error(message)
  process.exitCode = 1
}
