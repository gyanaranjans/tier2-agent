import { describe, expect, test } from 'bun:test'
import { McpError, McpSession, flattenToolResult } from './client.ts'

const URL_UNDER_TEST = 'https://mcp.example.com/mcp'

interface Recorded {
  body: Record<string, unknown>
  headers: Record<string, string>
}

/** A scripted MCP server: each entry answers one JSON-RPC method. */
function stubServer(
  handlers: Record<string, (params: unknown) => unknown>,
  options: { sse?: boolean; sessionId?: string; status?: number } = {},
) {
  const calls: Recorded[] = []
  const fetchImpl = (async (_url: string | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
    calls.push({ body, headers: (init?.headers ?? {}) as Record<string, string> })

    const method = String(body.method)
    if (method === 'notifications/initialized') {
      return new Response(null, { status: 202 })
    }
    const handler = handlers[method]
    if (!handler) return new Response('no handler', { status: 500 })

    const payload = JSON.stringify({ jsonrpc: '2.0', id: body.id, result: handler(body.params) })
    const headers: Record<string, string> = {}
    if (options.sessionId) headers['Mcp-Session-Id'] = options.sessionId

    if (options.sse) {
      headers['Content-Type'] = 'text/event-stream'
      return new Response(`event: message\ndata: ${payload}\n\n`, {
        status: options.status ?? 200,
        headers,
      })
    }
    headers['Content-Type'] = 'application/json'
    return new Response(payload, { status: options.status ?? 200, headers })
  }) as unknown as typeof fetch

  return { calls, fetchImpl }
}

const INIT = () => ({ protocolVersion: '2025-06-18', serverInfo: { name: 'db', version: '1.0.0' } })

describe('McpSession', () => {
  test('initializes and lists tools over application/json', async () => {
    const { fetchImpl } = stubServer({
      initialize: INIT,
      'tools/list': () => ({ tools: [{ name: 'query', description: 'Run SQL', inputSchema: { type: 'object' } }] }),
    })
    const session = new McpSession({ url: URL_UNDER_TEST, fetchImpl })
    const info = await session.initialize()
    expect(info.name).toBe('db')
    const tools = await session.listTools()
    expect(tools).toHaveLength(1)
    expect(tools[0]!.name).toBe('query')
  })

  test('parses an SSE-framed response body', async () => {
    const { fetchImpl } = stubServer(
      { initialize: INIT, 'tools/list': () => ({ tools: [{ name: 'query' }] }) },
      { sse: true },
    )
    const session = new McpSession({ url: URL_UNDER_TEST, fetchImpl })
    await session.initialize()
    expect(await session.listTools()).toHaveLength(1)
  })

  test('echoes Mcp-Session-Id on every request after initialize', async () => {
    const { calls, fetchImpl } = stubServer(
      { initialize: INIT, 'tools/list': () => ({ tools: [] }) },
      { sessionId: 'sess-abc' },
    )
    const session = new McpSession({ url: URL_UNDER_TEST, fetchImpl })
    await session.initialize()
    await session.listTools()
    const listCall = calls.find((c) => c.body.method === 'tools/list')!
    expect(listCall.headers['Mcp-Session-Id']).toBe('sess-abc')
    expect(listCall.headers['MCP-Protocol-Version']).toBe('2025-06-18')
  })

  test('sends the initialized notification without an id', async () => {
    const { calls, fetchImpl } = stubServer({ initialize: INIT })
    await new McpSession({ url: URL_UNDER_TEST, fetchImpl }).initialize()
    const note = calls.find((c) => c.body.method === 'notifications/initialized')!
    expect(note).toBeDefined()
    expect(note.body.id).toBeUndefined()
  })

  test('merges custom headers into every request', async () => {
    const { calls, fetchImpl } = stubServer({ initialize: INIT })
    await new McpSession({
      url: URL_UNDER_TEST,
      fetchImpl,
      headers: { 'X-Database-URL': 'postgresql://ro@host/db' },
    }).initialize()
    expect(calls[0]!.headers['X-Database-URL']).toBe('postgresql://ro@host/db')
    expect(calls[0]!.headers.Accept).toContain('text/event-stream')
  })

  test('surfaces a 401 as McpError carrying WWW-Authenticate', async () => {
    const fetchImpl = (async () =>
      new Response('unauthorized', {
        status: 401,
        headers: { 'WWW-Authenticate': 'Bearer resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource"' },
      })) as unknown as typeof fetch

    const session = new McpSession({ url: URL_UNDER_TEST, fetchImpl })
    const error = await session.initialize().catch((e) => e)
    expect(error).toBeInstanceOf(McpError)
    expect((error as McpError).status).toBe(401)
    expect((error as McpError).wwwAuthenticate).toContain('resource_metadata')
  })

  test('surfaces a JSON-RPC error as McpError', async () => {
    const fetchImpl = (async (_u: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body))
      if (body.method === 'initialize') {
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: INIT() }), {
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return new Response(
        JSON.stringify({ jsonrpc: '2.0', id: body.id, error: { code: -32602, message: 'relation "nope" does not exist' } }),
        { headers: { 'Content-Type': 'application/json' } },
      )
    }) as unknown as typeof fetch

    const session = new McpSession({ url: URL_UNDER_TEST, fetchImpl })
    await session.initialize()
    const error = await session.callTool('query', { sql: 'select 1' }).catch((e) => e)
    expect(error).toBeInstanceOf(McpError)
    expect((error as McpError).message).toContain('relation "nope" does not exist')
    expect((error as McpError).code).toBe(-32602)
  })

  test('follows tools/list pagination', async () => {
    let page = 0
    const fetchImpl = (async (_u: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body))
      if (body.method === 'initialize') {
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: INIT() }), {
          headers: { 'Content-Type': 'application/json' },
        })
      }
      if (body.method === 'notifications/initialized') return new Response(null, { status: 202 })
      page += 1
      const result = page === 1
        ? { tools: [{ name: 'a' }], nextCursor: 'c1' }
        : { tools: [{ name: 'b' }] }
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }), {
        headers: { 'Content-Type': 'application/json' },
      })
    }) as unknown as typeof fetch

    const session = new McpSession({ url: URL_UNDER_TEST, fetchImpl })
    await session.initialize()
    const tools = await session.listTools()
    expect(tools.map((t) => t.name)).toEqual(['a', 'b'])
  })

  test('aborts on timeout instead of hanging the turn', async () => {
    const fetchImpl = ((_u: string, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
      })) as unknown as typeof fetch

    const session = new McpSession({ url: URL_UNDER_TEST, fetchImpl, timeoutMs: 30 })
    const error = await session.initialize().catch((e) => e)
    expect(error).toBeInstanceOf(McpError)
    expect((error as McpError).message).toContain('timed out')
  })
})

describe('flattenToolResult', () => {
  test('joins text content blocks', () => {
    const result = flattenToolResult({
      content: [{ type: 'text', text: 'row 1' }, { type: 'text', text: 'row 2' }],
    })
    expect(result.text).toBe('row 1\nrow 2')
    expect(result.isError).toBe(false)
  })

  test('propagates isError', () => {
    const result = flattenToolResult({ content: [{ type: 'text', text: 'permission denied' }], isError: true })
    expect(result.isError).toBe(true)
  })

  test('falls back to structuredContent', () => {
    expect(flattenToolResult({ structuredContent: { rows: 3 } }).text).toBe('{"rows":3}')
  })

  test('does not inline image payloads', () => {
    expect(flattenToolResult({ content: [{ type: 'image', data: 'AAAA' }] }).text).toBe('[image omitted]')
  })

  test('handles null', () => {
    expect(flattenToolResult(null).text).toBe('')
  })
})
