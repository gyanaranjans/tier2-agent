/**
 * End-to-end test against a running dev server and scripts/mock-services.ts.
 *
 *   bun scripts/mock-services.ts &
 *   bun run dev                     # with the .dev.vars listed in mock-services.ts
 *   bun scripts/e2e.ts              # BASE=http://127.0.0.1:5173 by default
 *
 * Use a fresh local database (delete apps/agent/.wrangler/state) so the setup
 * step runs; on an existing one it signs in with the e2e owner instead.
 */
const BASE = process.env.BASE ?? 'http://127.0.0.1:5173'
const MOCK = process.env.MOCK ?? 'http://127.0.0.1:8799'
const SETUP_TOKEN = process.env.SETUP_TOKEN ?? 'local-setup-token'
const SIGNING_SECRET = '0123456789abcdef0123456789abcdef'
const OWNER = { email: 'e2e-owner@example.com', password: 'e2e-owner-password' }

let passed = 0
const failures: string[] = []

function check(name: string, ok: unknown, detail?: unknown) {
  if (ok) {
    passed++
    console.log(`  ✓ ${name}`)
  } else {
    failures.push(name)
    console.log(`  ✗ ${name}${detail === undefined ? '' : `\n      ${JSON.stringify(detail).slice(0, 400)}`}`)
  }
}

function section(name: string) {
  console.log(`\n${name}`)
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

class Client {
  cookie = ''
  constructor(readonly origin = BASE) {}
  async req(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const response = await fetch(`${BASE}${path}`, {
      method,
      headers: {
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        Origin: this.origin,
        ...(this.cookie ? { Cookie: this.cookie } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'manual',
    })
    const set = response.headers.get('set-cookie')
    if (set) this.cookie = set.split(';')[0]!
    const text = await response.text()
    let data: any = text
    try { data = JSON.parse(text) } catch {}
    return { status: response.status, data }
  }
  get = (path: string) => this.req('GET', path)
  post = (path: string, body: unknown = {}) => this.req('POST', path, body)
  patch = (path: string, body: unknown) => this.req('PATCH', path, body)
  put = (path: string, body: unknown) => this.req('PUT', path, body)
  del = (path: string) => this.req('DELETE', path)
}

async function waitFor<T>(fn: () => Promise<T | null | undefined | false>, ms = 30_000): Promise<T | null> {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const value = await fn()
    if (value) return value
    await sleep(700)
  }
  return null
}

async function conversation(client: Client, id: string) {
  return (await client.get(`/agents/assistant/${encodeURIComponent(id)}`)).data
}

async function settled(client: Client, id: string, count: number) {
  return waitFor(async () => {
    const convo = await conversation(client, id)
    return (convo?.settlements?.length ?? 0) >= count ? convo : null
  }, 45_000)
}

function toolCalls(convo: any): Array<{ name: string; output: any; error?: string }> {
  return (convo?.messages ?? []).flatMap((m: any) => m.parts.filter((p: any) => p.type === 'dynamic-tool').map((p: any) => ({ name: p.toolName, output: p.output, error: p.errorText })))
}

async function slackSign(body: string, ts = Math.floor(Date.now() / 1000)) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(SIGNING_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`v0:${ts}:${body}`))
  return { 'x-slack-request-timestamp': String(ts), 'x-slack-signature': `v0=${Buffer.from(sig).toString('hex')}` }
}

async function slackEvent(agentId: string, payload: unknown, opts: { badSig?: boolean } = {}) {
  const body = JSON.stringify(payload)
  const headers = await slackSign(body)
  if (opts.badSig) headers['x-slack-signature'] = `v0=${'0'.repeat(64)}`
  const response = await fetch(`${BASE}/channels/slack/${agentId}/events`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body })
  const text = await response.text()
  return { status: response.status, text }
}

async function mockLog(): Promise<Array<{ kind: string; detail: any }>> {
  return (await fetch(`${MOCK}/__log`)).json() as any
}

const run = Math.random().toString(36).slice(2, 7)
const owner = new Client()

// ─────────────────────────────────────────────────────────────────────────────
section('Health and auth')
check('health', (await owner.get('/health')).data?.ok === true)
check('mock services reachable', (await fetch(`${MOCK}/__reset`).then((r) => r.ok).catch(() => false)))
const state = (await owner.get('/api/auth/state')).data
check('auth state is configured', state?.configured === true, state)
check('API refuses anonymous callers', (await owner.get('/api/agents')).status === 401)

if (state?.needsSetup) {
  const bad = await owner.post('/api/auth/setup', { ...OWNER, name: 'Owner', workspaceName: 'E2E', timezone: 'Asia/Kolkata', setupToken: 'wrong' })
  check('setup rejects a wrong token', bad.status === 403, bad)
  const weak = await owner.post('/api/auth/setup', { email: OWNER.email, password: 'short', name: 'Owner', workspaceName: 'E2E', setupToken: SETUP_TOKEN })
  check('setup rejects a short password', weak.status === 400, weak)
  const ok = await owner.post('/api/auth/setup', { ...OWNER, name: 'Owner', workspaceName: 'E2E', timezone: 'Asia/Kolkata', setupToken: SETUP_TOKEN })
  check('setup creates the owner', ok.status === 200, ok)
  check('setup cannot run twice', (await new Client().post('/api/auth/setup', { ...OWNER, name: 'x', workspaceName: 'x', setupToken: SETUP_TOKEN })).status === 409)
} else {
  const login = await owner.post('/api/auth/login', OWNER)
  check('owner signs in', login.status === 200, login)
}
check('wrong password is refused', (await new Client().post('/api/auth/login', { email: OWNER.email, password: 'nope-nope-nope' })).status === 401)
const me = (await owner.get('/api/auth/state')).data
check('session belongs to the owner', me?.user?.role === 'owner', me)
check('cross-origin writes are refused', (await new Client('https://evil.example').req('POST', '/api/agents', {}, { Cookie: owner.cookie })).status === 403)

// ─────────────────────────────────────────────────────────────────────────────
section('Agents')
const meta = (await owner.get('/api/meta')).data
check('meta lists 6 personas and 5 tool groups', meta?.personas?.length === 6 && meta?.toolGroups?.length === 5, meta)
const agentId = `e2e-${run}`
const created = await owner.post('/api/agents', { template: 'assistant', id: agentId, name: `E2E ${run}` })
check('create agent from a persona', created.status === 201 && created.data.id === agentId, created)
check('duplicate id is refused', (await owner.post('/api/agents', { template: 'assistant', id: agentId })).status === 409)
check('bad id is refused', (await owner.post('/api/agents', { id: 'Bad Id!' })).status === 400)
check('bad model is refused', (await owner.patch(`/api/agents/${agentId}`, { model: 'no-provider' })).status === 400)
const patched = await owner.patch(`/api/agents/${agentId}`, { model: 'local/mock', tools: ['web', 'schedule', 'slack', 'mcp', 'subagent'], timezone: 'Asia/Kolkata' })
check('patch model and tools', patched.data?.model === 'local/mock' && patched.data?.tools?.length === 5, patched)
check('bad timezone is refused', (await owner.patch(`/api/agents/${agentId}`, { timezone: 'Mars/Base' })).status === 400)
const engineer = await owner.post('/api/agents', { template: 'engineer', id: `eng-${run}` })
check('engineer persona keeps or downgrades its sandbox', ['cloudflare', 'none'].includes(engineer.data?.sandbox), engineer)
check('agents list includes both', ((await owner.get('/api/agents')).data as any[]).filter((a) => a.id.endsWith(run)).length === 2)

// ─────────────────────────────────────────────────────────────────────────────
section('Memory, skills, connectors (console)')
const mem = (await owner.get(`/api/agents/${agentId}/memory`)).data
check('new agent has TEAM.md', mem?.files?.some((f: any) => f.path === 'TEAM.md'), mem)
check('write a note file', (await owner.put(`/api/agents/${agentId}/memory/files`, { path: 'notes/e2e.md', content: 'The release train leaves on Thursdays.' })).status === 200)
check('MEMORY.md cannot be written directly', (await owner.put(`/api/agents/${agentId}/memory/files`, { path: 'MEMORY.md', content: 'x' })).status === 400)
check('bad file path is refused', (await owner.put(`/api/agents/${agentId}/memory/files`, { path: '../etc/passwd', content: 'x' })).status === 400)
check('add a fact by hand', (await owner.post(`/api/agents/${agentId}/memory/facts`, { content: 'Deploys freeze on Fridays after 3pm.' })).data?.status === 'approved')
check('add a skill', (await owner.put(`/api/agents/${agentId}/skills`, { name: 'release-notes', description: 'Write release notes. Use when asked for a changelog.', instructions: 'Group changes under Features and Fixes.' })).status === 200)
check('built-in skill names are reserved', (await owner.put(`/api/agents/${agentId}/skills`, { name: 'sandbox', description: 'x'.repeat(12), instructions: 'y'.repeat(12) })).status === 400)
check('skills list', ((await owner.get(`/api/agents/${agentId}/skills`)).data as any[]).length === 1)
const badConnector = await owner.post(`/api/agents/${agentId}/connectors`, { name: 'bad', url: 'http://example.com/mcp', authType: 'none' })
check('plain http connector is refused', badConnector.status === 400, badConnector)
const connector = await owner.post(`/api/agents/${agentId}/connectors`, { name: 'mock', url: `${MOCK}/mcp`, authType: 'headers', headers: [{ key: 'x-api-key', value: 'mock-key' }] })
check('header connector connects and lists tools', connector.status === 201 && connector.data.ok === true && connector.data.tools === 1, connector)
const connectors = (await owner.get(`/api/agents/${agentId}/connectors`)).data
check('connector credentials are never returned', !JSON.stringify(connectors).includes('mock-key') && connectors?.[0]?.status === 'connected', connectors)
const wrongKey = await owner.post(`/api/agents/${agentId}/connectors`, { name: 'mock2', url: `${MOCK}/mcp`, authType: 'headers', headers: [{ key: 'x-api-key', value: 'wrong' }] })
check('a rejected credential is reported', wrongKey.data?.ok === false, wrongKey)

// ─────────────────────────────────────────────────────────────────────────────
section('Console chat (agent harness)')
async function newChat() {
  return (await owner.post(`/api/agents/${agentId}/conversations`, {})).data as { conversationId: string; initialData: any }
}
const chat1 = await newChat()
check('conversation seed carries the full config', chat1.initialData?.config?.agent?.id === agentId && chat1.conversationId.startsWith(`${agentId}~web~`))
await owner.post(`/agents/assistant/${encodeURIComponent(chat1.conversationId)}`, { kind: 'user', body: 'remember that standup is at 10am IST', initialData: chat1.initialData })
let convo = await settled(owner, chat1.conversationId, 1)
let calls = toolCalls(convo)
check('first message already has tools (remember_fact ran)', calls.some((c) => c.name === 'remember_fact' && c.output?.status === 'approved'), calls)
check('turn completed', convo?.settlements?.[0]?.outcome === 'completed', convo?.settlements)
await owner.post(`/agents/assistant/${encodeURIComponent(chat1.conversationId)}`, { kind: 'user', body: 'recall standup' })
convo = await settled(owner, chat1.conversationId, 2)
calls = toolCalls(convo)
check('memory_search finds the fact', calls.some((c) => c.name === 'memory_search' && JSON.stringify(c.output).includes('10am')), calls)
await owner.post(`/agents/assistant/${encodeURIComponent(chat1.conversationId)}`, { kind: 'user', body: 'recall Thursdays' })
convo = await settled(owner, chat1.conversationId, 3)
check('memory_search reaches note files', toolCalls(convo).some((c) => c.name === 'memory_search' && JSON.stringify(c.output).includes('notes/e2e.md')), toolCalls(convo))

const chat2 = await newChat()
await owner.post(`/agents/assistant/${encodeURIComponent(chat2.conversationId)}`, { kind: 'user', body: 'use the connector and remember that the connector greets politely', initialData: chat2.initialData })
convo = await settled(owner, chat2.conversationId, 1)
calls = toolCalls(convo)
const mcpCall = calls.find((c) => c.name === 'mcp')
check('mcp dispatcher calls the connector', mcpCall?.output?.ok === true && String(mcpCall.output.result).includes('echo: hello'), calls)
check('connector output is fenced as untrusted', String(mcpCall?.output?.result ?? '').includes('untrusted-data'))
const tainted = calls.find((c) => c.name === 'remember_fact')
check('a fact learned after reading a connector is quarantined', tainted?.output?.status === 'proposed', tainted)
const review = (await owner.get(`/api/agents/${agentId}/memory`)).data
const proposed = review?.facts?.find((f: any) => f.status === 'proposed')
check('proposed fact is in the review queue with its reason', review?.proposed === 1 && proposed?.provenance?.taintedBy?.join(' ').includes('mcp'), review)
check('admin approves it', (await owner.post(`/api/agents/${agentId}/memory/facts/${proposed?.id}/review`, { status: 'approved' })).status === 200)
check('review queue is empty', (await owner.get(`/api/agents/${agentId}/memory`)).data?.proposed === 0)

const chat3 = await newChat()
await owner.post(`/agents/assistant/${encodeURIComponent(chat3.conversationId)}`, { kind: 'user', body: 'schedule post the standup agenda', initialData: chat3.initialData })
convo = await settled(owner, chat3.conversationId, 1)
const scheduled = toolCalls(convo).find((c) => c.name === 'schedule_task')
check('agent creates a schedule', scheduled?.output?.ok === true, toolCalls(convo))
const sessions = (await owner.get(`/api/sessions?agentId=${agentId}`)).data as any[]
check('sessions are recorded with usage', sessions.length >= 3 && sessions.every((s) => s.channel === 'web') && sessions.some((s) => s.tokensIn > 0), sessions)
check('usage summary', ((await owner.get('/api/usage?days=7')).data?.agents as any[]).some((a) => a.agentId === agentId))

// ─────────────────────────────────────────────────────────────────────────────
section('Schedules (console + cron)')
check('invalid cron is refused', (await owner.post(`/api/agents/${agentId}/schedules`, { name: 'x', prompt: 'do the thing', cron: '61 * * * *' })).status === 400)
const sched = await owner.post(`/api/agents/${agentId}/schedules`, { name: 'Digest', prompt: 'recall standup', cron: '0 9 * * 1-5', slackChannel: 'C0E2E' })
check('create a schedule', sched.status === 201 && sched.data.nextRunAt > Date.now(), sched)
check('pause it', (await owner.patch(`/api/schedules/${sched.data.id}`, { status: 'paused' })).data?.status === 'paused')
check('resume it', (await owner.patch(`/api/schedules/${sched.data.id}`, { status: 'active' })).data?.status === 'active')
check('list shows a description', ((await owner.get(`/api/schedules?agentId=${agentId}`)).data as any[]).some((s) => s.description === 'Weekdays at 09:00'))

// ─────────────────────────────────────────────────────────────────────────────
section('Slack')
check('bad bot token is refused', (await owner.put(`/api/agents/${agentId}/slack`, { botToken: 'xoxb-wrong', signingSecret: SIGNING_SECRET })).status === 400)
check('malformed signing secret is refused', (await owner.put(`/api/agents/${agentId}/slack`, { botToken: 'xoxb-test-token', signingSecret: 'nope' })).status === 400)
const slackStatus = await owner.put(`/api/agents/${agentId}/slack`, { botToken: 'xoxb-test-token', signingSecret: SIGNING_SECRET })
check('connect Slack', slackStatus.data?.status === 'connected' && slackStatus.data?.teamId === 'T0TEST', slackStatus)
check('manifest points at this agent', JSON.stringify(slackStatus.data?.manifest).includes(`/channels/slack/${agentId}/events`))
check('credentials are not returned', !JSON.stringify(slackStatus.data).includes('xoxb-test-token'))
check('url_verification answers the challenge', (await slackEvent(agentId, { type: 'url_verification', challenge: 'abc123' })).text.includes('abc123'))
check('bad signature is refused', (await slackEvent(agentId, { type: 'event_callback' }, { badSig: true })).status === 401)
check('test message', (await owner.post(`/api/agents/${agentId}/slack/test`, { channel: 'C0E2E' })).status === 200)

await fetch(`${MOCK}/__reset`)
const threadTs = `${Math.floor(Date.now() / 1000)}.000100`
const mention = { type: 'event_callback', team_id: 'T0TEST', event_id: `Ev${run}1`, event: { type: 'app_mention', user: 'U1', text: '<@U0BOT> remember that the build server is ci-3', ts: threadTs, channel: 'C0E2E', channel_type: 'channel' } }
check('app_mention is acknowledged', (await slackEvent(agentId, mention)).status === 200)
const slackConvo = `${agentId}~slack~T0TEST~C0E2E~${threadTs}`
convo = await settled(owner, slackConvo, 1)
calls = toolCalls(convo)
check('Slack turn ran remember_fact and reply', calls.some((c) => c.name === 'remember_fact') && calls.some((c) => c.name === 'reply'), calls)
let log = await mockLog()
check('⏳ reaction added', log.some((e) => e.kind === 'slack.reactions.add' && e.detail.timestamp === threadTs))
check('reply posted in the thread', log.some((e) => e.kind === 'slack.chat.postMessage' && e.detail.thread_ts === threadTs && String(e.detail.text).includes('Done')), log.filter((e) => e.kind.startsWith('slack.chat')))
check('⏳ reaction removed', log.some((e) => e.kind === 'slack.reactions.remove'))
check('Slack member fact is trusted', ((await owner.get(`/api/agents/${agentId}/memory`)).data?.facts as any[]).some((f) => f.content.includes('ci-3') && f.status === 'approved'))
check('console cannot post into a Slack conversation', (await owner.post(`/agents/assistant/${encodeURIComponent(slackConvo)}`, { kind: 'user', body: 'hi' })).status === 403)

check('duplicate event is ignored', (await slackEvent(agentId, mention)).status === 200)
const followupTs = `${Math.floor(Date.now() / 1000)}.000200`
await slackEvent(agentId, { type: 'event_callback', team_id: 'T0TEST', event_id: `Ev${run}2`, event: { type: 'message', user: 'U1', text: 'recall build', ts: followupTs, thread_ts: threadTs, channel: 'C0E2E', channel_type: 'channel' } })
convo = await settled(owner, slackConvo, 2)
check('unmentioned follow-up in the thread continues the conversation', convo?.settlements?.length === 2 && toolCalls(convo).some((c) => c.name === 'memory_search'), convo?.settlements)
await slackEvent(agentId, { type: 'event_callback', team_id: 'T0OTHER', event_id: `Ev${run}3`, event: { type: 'app_mention', user: 'U9', text: '<@U0BOT> hi', ts: '9.9', channel: 'C0E2E' } })
await slackEvent(agentId, { type: 'event_callback', team_id: 'T0TEST', event_id: `Ev${run}4`, event: { type: 'message', user: 'U1', text: 'random chatter', ts: '8.8', channel: 'C0E2E', channel_type: 'channel' } })
await slackEvent(agentId, { type: 'event_callback', team_id: 'T0TEST', event_id: `Ev${run}5`, event: { type: 'message', bot_id: 'B1', text: 'bot noise', ts: '7.7', channel: 'D0DM', channel_type: 'im' } })
await sleep(3000)
const slackSessions = ((await owner.get(`/api/sessions?agentId=${agentId}&channel=slack`)).data as any[])
check('other workspaces, unthreaded chatter and bots are ignored', slackSessions.length === 1, slackSessions.map((s) => s.id))
const dmTs = `${Math.floor(Date.now() / 1000)}.000300`
await slackEvent(agentId, { type: 'event_callback', team_id: 'T0TEST', event_id: `Ev${run}6`, event: { type: 'message', user: 'U1', text: 'hello there', ts: dmTs, channel: 'D0DM', channel_type: 'im' } })
convo = await settled(owner, `${agentId}~slack~T0TEST~D0DM`, 1)
log = await mockLog()
check('DM gets a top-level reply', log.some((e) => e.kind === 'slack.chat.postMessage' && e.detail.channel === 'D0DM' && !e.detail.thread_ts), log.filter((e) => e.kind === 'slack.chat.postMessage'))

// ─────────────────────────────────────────────────────────────────────────────
section('Schedule run (cron trigger)')
await owner.post(`/api/schedules/${sched.data.id}/run`)
const cron = await fetch(`${BASE}/cdn-cgi/handler/scheduled?cron=*+*+*+*+*`).catch(() => null)
if (!cron || !cron.ok) {
  console.log('  - skipped: this dev server does not expose /cdn-cgi/handler/scheduled')
} else {
  const ran = await waitFor(async () => ((await owner.get(`/api/schedules?agentId=${agentId}`)).data as any[]).find((s) => s.id === sched.data.id && s.runCount > 0), 20_000)
  check('cron claims and dispatches the due schedule', ran?.lastStatus === 'dispatched', ran)
  convo = await settled(owner, `${agentId}~sched~${sched.data.id}`, 1)
  check('scheduled run executes and replies to its Slack channel', toolCalls(convo).some((c) => c.name === 'reply'), toolCalls(convo))
}
check('delete a schedule', (await owner.del(`/api/schedules/${sched.data.id}`)).status === 200)

// ─────────────────────────────────────────────────────────────────────────────
section('HTTP API')
const key = (await owner.post(`/api/agents/${agentId}/api-keys`, { name: 'e2e' })).data?.key as string
check('create an API key', key?.startsWith('t2a_'))
const otherKey = (await owner.post(`/api/agents/eng-${run}/api-keys`, { name: 'other' })).data?.key as string
async function v1(path: string, body: unknown, token = key) {
  const response = await fetch(`${BASE}${path}`, { method: body === undefined ? 'GET' : 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  return { status: response.status, data: await response.json().catch(() => null) as any }
}
check('wrong key is refused', (await v1(`/api/v1/agents/${agentId}/messages`, { text: 'hi' }, 't2a_nope')).status === 401)
check("another agent's key is refused", (await v1(`/api/v1/agents/${agentId}/messages`, { text: 'hi' }, otherKey)).status === 401)
const answer = await v1(`/api/v1/agents/${agentId}/messages`, { text: 'remember that the api caller likes tea', conversationId: `e2e-${run}`, wait: true })
check('message with wait=true returns the reply', answer.status === 200 && String(answer.data?.reply).includes('Done'), answer)
check('API-sourced memory is quarantined', ((await owner.get(`/api/agents/${agentId}/memory`)).data?.facts as any[]).some((f) => f.content.includes('tea') && f.status === 'proposed'))
const history = await v1(`/api/v1/agents/${agentId}/conversations/e2e-${run}`, undefined)
check('read the API conversation', history.status === 200 && history.data?.messages?.length >= 2, history.status)
const queued = await v1(`/api/v1/agents/${agentId}/messages`, { text: 'hello' })
check('message without wait is accepted', queued.status === 202 && queued.data?.conversationId)

// ─────────────────────────────────────────────────────────────────────────────
section('Members and roles')
const invite = await owner.post('/api/members', { email: `member-${run}@example.com`, name: 'Member' })
check('add a member', invite.status === 201 && invite.data.temporaryPassword, invite)
check('duplicate member is refused', (await owner.post('/api/members', { email: `member-${run}@example.com` })).status === 409)
const member = new Client()
await member.post('/api/auth/login', { email: `member-${run}@example.com`, password: invite.data.temporaryPassword })
check('member must change the temporary password', (await member.get('/api/auth/state')).data?.user?.mustChangePassword === true)
check('member sets a password', (await member.post('/api/auth/password', { password: 'member-new-password' })).status === 200)
check('member can list agents', (await member.get('/api/agents')).status === 200)
check('member cannot change an agent', (await member.patch(`/api/agents/${agentId}`, { name: 'x' })).status === 403)
check('member cannot read API keys', (await member.get(`/api/agents/${agentId}/api-keys`)).status === 403)
check('member can read conversations', (await member.get(`/agents/assistant/${encodeURIComponent(chat1.conversationId)}`)).status === 200)
check('owner cannot be removed', (await owner.del(`/api/members/${me.user.id}`)).status === 400)
check('logout', (await member.post('/api/auth/logout')).status === 200 && (await member.get('/api/agents')).status === 401)

// ─────────────────────────────────────────────────────────────────────────────
section('Disable and delete')
await owner.patch(`/api/agents/${agentId}`, { enabled: false })
check('disabled agent refuses the API', (await v1(`/api/v1/agents/${agentId}/messages`, { text: 'hi' })).status === 404)
check('delete agent', (await owner.del(`/api/agents/${agentId}`)).status === 200)
check('its memory, keys and Slack settings are gone', (await owner.get(`/api/agents/${agentId}`)).status === 404 && (await v1(`/api/v1/agents/${agentId}/messages`, { text: 'hi' })).status === 401)
await owner.del(`/api/agents/eng-${run}`)

section('Headless surface')
const headless = await fetch(BASE)
const headlessInfo = await headless.json().catch(() => ({})) as { interface?: string }
check('GET / serves JSON harness info, not HTML', headless.status === 200 && headlessInfo.interface === 'terminal and Slack')
for (const path of ['/agents', '/agents/x/settings', '/conversations', '/workspace']) {
  const response = await fetch(`${BASE}${path}`)
  check(`GET ${path} has no console UI`, response.status === 404 && !response.headers.get('Content-Type')?.includes('text/html'))
}

section('Terminal and Slack setup')
const { mkdtemp, stat, readFile, rm } = await import('node:fs/promises')
const { join } = await import('node:path')
const { tmpdir } = await import('node:os')
const workDir = await mkdtemp(join(tmpdir(), 'tier2-e2e-cli-'))
try {
  const keyPath = join(workDir, 'chat.key')
  const cliAgent = `cli-${run}`
  const env = {
    ...process.env,
    TIER2_URL: BASE,
    TIER2_EMAIL: OWNER.email,
    TIER2_PASSWORD: OWNER.password,
    TIER2_KEY_FILE: keyPath,
    TIER2_MODEL: 'local/mock',
    TIER2_AGENT_KEY: '',
    TIER2_MESSAGE: 'hello',
    TIER2_SLACK_BOT_TOKEN: 'xoxb-test-token',
    TIER2_SLACK_SIGNING_SECRET: SIGNING_SECRET,
  }
  const invoke = async (command: string, overrides: Record<string, string> = {}, argument?: string) => {
    const process = Bun.spawn([processExec, 'scripts/harness.ts', command, cliAgent, ...(argument ? [argument] : [])], {
      env: { ...env, ...overrides }, stdout: 'pipe', stderr: 'pipe',
    })
    const [code, stdout] = await Promise.all([process.exited, new Response(process.stdout).text(), new Response(process.stderr).text()])
    return { code, stdout }
  }
  const processExec = process.execPath
  const ready = await invoke('setup')
  const keyExists = await stat(keyPath).catch(() => null)
  check('CLI sets up an agent and writes a 0600 key', ready.code === 0 && keyExists && (keyExists.mode & 0o777) === 0o600)
  if (ready.code === 0 && keyExists) {
    const key = await readFile(keyPath, 'utf8')
    const repeated = await invoke('setup')
    check('CLI setup keeps the existing chat key on a rerun', repeated.code === 0 && key === await readFile(keyPath, 'utf8'))
    const model = await invoke('model', {}, 'local/mock')
    check('CLI selects an installed model', model.code === 0)
    const chat = await invoke('chat', { TIER2_AGENT_KEY: key.trim() })
    check('CLI chats using the mock model', chat.code === 0 && /mock model/i.test(chat.stdout))
    const manifest = await invoke('slack-manifest')
    const data = manifest.code === 0 ? JSON.parse(manifest.stdout) : {}
    check('CLI manifest targets this Worker and agent', data?.settings?.event_subscriptions?.request_url === `${BASE}/channels/slack/${cliAgent}/events`)
    const connected = await invoke('slack-connect')
    check('CLI configures Slack with mock credentials without printing them', connected.code === 0 && !connected.stdout.includes('xoxb-test-token') && !connected.stdout.includes(SIGNING_SECRET))
  }
  await owner.del(`/api/agents/${cliAgent}`)
} finally {
  await rm(workDir, { recursive: true, force: true })
}

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length) {
  for (const f of failures) console.log(`  ✗ ${f}`)
  process.exit(1)
}
