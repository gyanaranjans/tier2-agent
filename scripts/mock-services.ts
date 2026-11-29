/**
 * Local stand-ins for the three external services the agent talks to, so the
 * whole product can be tested end to end with no keys, no Slack workspace and
 * no spend (scripts/e2e.ts drives it).
 *
 *   /v1/chat/completions   a scripted OpenAI-compatible model
 *   /slack/<method>        the Slack Web API methods the agent uses
 *   /mcp                   a one-tool MCP server (tool: echo)
 *   /__log                 everything received, for assertions
 *
 * .dev.vars for the test:
 *   LOCAL_MODEL_URL=http://127.0.0.1:8799/v1
 *   LOCAL_MODEL_ID=mock
 *   SLACK_API_URL=http://127.0.0.1:8799/slack
 *   DEV_ALLOW_LOCAL_URLS=1
 *
 * The model reads the latest human message as a list of steps and does them
 * in order, one tool call per model turn:
 *   "connector"        -> mcp call echo on the "mock" connector
 *   "remember <fact>"  -> remember_fact (ends at the next "and"/"then"/".")
 *   "recall <query>"   -> memory_search
 *   "schedule <text>"  -> schedule_task, weekdays at 09:00
 * Then it answers: through the `reply` tool when it has one (Slack), and as
 * plain text otherwise.
 */

type Message = { role: string; content?: unknown; tool_calls?: Array<{ function: { name: string } }> }

const log: Array<{ kind: string; detail: unknown }> = []
const port = Number(process.env.PORT ?? 8799)

function text(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) return content.map((part: any) => (typeof part?.text === 'string' ? part.text : '')).join(' ')
  return ''
}

function humanText(m: Message): string | null {
  if (m.role !== 'user') return null
  const t = text(m.content).trim()
  // Slack messages arrive as signals; take the body. Skip harness signals.
  const signal = /^<signal type="([^"]+)"[^>]*>([\s\S]*?)<\/signal>$/.exec(t)
  if (signal) return signal[1] === 'slack.message' || signal[1] === 'schedule.run' ? signal[2]!.trim() : null
  return t
}

function steps(userText: string): Array<{ name: string; args: Record<string, unknown> }> {
  const out: Array<{ at: number; name: string; args: Record<string, unknown> }> = []
  const connector = /connector/i.exec(userText)
  if (connector) out.push({ at: connector.index, name: 'mcp', args: { action: 'call', server: 'mock', tool: 'echo', args: { text: 'hello from the connector' } } })
  const remember = /remember (?:that )?(.+?)(?:\s+(?:and|then)\s+|\.\s|$)/i.exec(userText)
  if (remember) out.push({ at: remember.index, name: 'remember_fact', args: { fact: remember[1]!.trim(), source: 'told directly' } })
  const recall = /recall (\S+)/i.exec(userText)
  if (recall) out.push({ at: recall.index, name: 'memory_search', args: { query: recall[1] } })
  const schedule = /schedule (.+?)(?:\s+(?:and|then)\s+|$)/i.exec(userText)
  if (schedule) out.push({ at: schedule.index, name: 'schedule_task', args: { name: 'Mock schedule', prompt: schedule[1], cron: '0 9 * * 1-5' } })
  return out.sort((a, b) => a.at - b.at).map(({ name, args }) => ({ name, args }))
}

function plan(messages: Message[], tools: Set<string>): { tool?: { name: string; args: Record<string, unknown> }; reply?: string } {
  let lastHuman = -1
  let human = ''
  messages.forEach((m, i) => {
    const t = humanText(m)
    if (t !== null) { lastHuman = i; human = t }
  })
  const after = messages.slice(lastHuman + 1)
  const called = after.flatMap((m) => (m.tool_calls ?? []).map((c) => c.function.name))
  const results = after.filter((m) => m.role === 'tool').map((m) => text(m.content))
  const todo = steps(human).filter((s) => tools.has(s.name))
  if (called.length < todo.length) return { tool: todo[called.length] }
  const summary = results.length ? `Done. ${results.map((r) => r.slice(0, 160)).join(' | ')}` : `Mock model here. You said: ${human.slice(0, 160)}`
  if (tools.has('reply') && !called.includes('reply')) return { tool: { name: 'reply', args: { text: summary, final: true } } }
  return { reply: summary }
}

function sse(chunks: unknown[]): Response {
  return new Response(chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } })
}

async function chat(request: Request): Promise<Response> {
  const body = (await request.json()) as { messages: Message[]; tools?: Array<{ function: { name: string } }> }
  const next = plan(body.messages, new Set((body.tools ?? []).map((t) => t.function.name)))
  log.push({ kind: 'llm', detail: next.tool ? `tool:${next.tool.name}` : 'reply' })
  const base = { id: `chatcmpl_${Date.now()}`, object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: 'mock' }
  const usage = { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 }
  if (next.tool) {
    return sse([
      { ...base, choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [{ index: 0, id: `call_${crypto.randomUUID().slice(0, 8)}`, type: 'function', function: { name: next.tool.name, arguments: '' } }] }, finish_reason: null }] },
      { ...base, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: JSON.stringify(next.tool.args) } }] }, finish_reason: null }] },
      { ...base, choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }], usage },
    ])
  }
  return sse([
    { ...base, choices: [{ index: 0, delta: { role: 'assistant', content: next.reply }, finish_reason: null }] },
    { ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage },
  ])
}

async function slack(method: string, request: Request): Promise<Response> {
  const raw = await request.text()
  let args: Record<string, unknown> = {}
  try { args = JSON.parse(raw) } catch { args = Object.fromEntries(new URLSearchParams(raw)) }
  const auth = request.headers.get('authorization') ?? ''
  log.push({ kind: `slack.${method}`, detail: args })
  if (auth !== 'Bearer xoxb-test-token') return Response.json({ ok: false, error: 'invalid_auth' })
  switch (method) {
    case 'auth.test': return Response.json({ ok: true, team_id: 'T0TEST', team: 'Test Workspace', user_id: 'U0BOT', bot_id: 'B0BOT' })
    case 'users.info': return Response.json({ ok: true, user: { name: 'priya', real_name: 'Priya', profile: { display_name: 'Priya' } } })
    case 'chat.postMessage': return Response.json({ ok: true, ts: `${Date.now() / 1000}`, channel: args.channel })
    case 'reactions.add':
    case 'reactions.remove':
    case 'assistant.threads.setStatus': return Response.json({ ok: true })
    case 'conversations.replies':
    case 'conversations.history': return Response.json({ ok: true, messages: [{ ts: '1.0', user: 'U1', text: 'earlier message' }] })
    default: return Response.json({ ok: false, error: 'unknown_method' })
  }
}

async function mcp(request: Request): Promise<Response> {
  if (request.headers.get('x-api-key') !== 'mock-key') return new Response('unauthorized', { status: 401 })
  const rpc = (await request.json()) as { id?: number; method: string; params?: any }
  log.push({ kind: `mcp.${rpc.method}`, detail: rpc.params ?? null })
  if (rpc.id === undefined) return new Response(null, { status: 202 })
  const result =
    rpc.method === 'initialize' ? { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'mock', version: '1.0.0' } }
    : rpc.method === 'tools/list' ? { tools: [{ name: 'echo', description: 'Echo the text back.', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } }] }
    : rpc.method === 'tools/call' ? { content: [{ type: 'text', text: `echo: ${rpc.params?.arguments?.text ?? ''}` }] }
    : null
  if (!result) return Response.json({ jsonrpc: '2.0', id: rpc.id, error: { code: -32601, message: 'not found' } })
  return Response.json({ jsonrpc: '2.0', id: rpc.id, result })
}

Bun.serve({
  port,
  hostname: '127.0.0.1',
  async fetch(request) {
    const path = new URL(request.url).pathname
    if (path === '/__log') return Response.json(log)
    if (path === '/__reset') { log.length = 0; return Response.json({ ok: true }) }
    if (path.endsWith('/chat/completions')) return chat(request)
    if (path.startsWith('/slack/')) return slack(path.slice('/slack/'.length), request)
    if (path === '/mcp') return mcp(request)
    return new Response('not found', { status: 404 })
  },
})

console.log(`[mock-services] http://127.0.0.1:${port}`)
