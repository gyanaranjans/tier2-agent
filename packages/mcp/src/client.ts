/**
 * Minimal MCP client for the Streamable HTTP transport.
 *
 * Deliberately NOT `@modelcontextprotocol/client`: that package's connect path
 * does network I/O the way Flue's `createMcpConnection()` does, which
 * Cloudflare rejects at module scope, and we only need three methods
 * (`initialize`, `tools/list`, `tools/call`). MCP over Streamable HTTP is
 * JSON-RPC 2.0 in a POST body, so `fetch` is sufficient.
 *
 * Two response encodings must be handled. A server may reply with
 * `application/json` (one JSON-RPC response) or `text/event-stream` (the same
 * response wrapped in SSE frames). We read the whole body either way — these
 * are request/response calls, not long-lived subscriptions — and pick the frame
 * whose `id` matches the request.
 */

export const MCP_PROTOCOL_VERSION = '2025-06-18'

export interface McpTool {
  name: string
  description?: string
  inputSchema?: unknown
}

export interface McpServerInfo {
  name?: string
  version?: string
}

export interface McpTransportOptions {
  url: string
  /** Extra headers — Authorization for OAuth, or user-configured headers. */
  headers?: Record<string, string>
  timeoutMs?: number
  fetchImpl?: typeof fetch
}

export class McpError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    /** Present when the server answered 401 — drives OAuth discovery. */
    readonly wwwAuthenticate?: string,
    readonly code?: number,
  ) {
    super(message)
    this.name = 'McpError'
  }
}

interface JsonRpcResponse {
  jsonrpc: '2.0'
  id?: string | number | null
  result?: unknown
  error?: { code: number; message: string; data?: unknown }
}

/** Pull JSON-RPC payloads out of an SSE body. */
function parseSseFrames(body: string): JsonRpcResponse[] {
  const frames: JsonRpcResponse[] = []
  for (const block of body.split(/\r?\n\r?\n/)) {
    const data = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trim())
      .join('')
    if (!data) continue
    try {
      frames.push(JSON.parse(data) as JsonRpcResponse)
    } catch {
      // A comment/keepalive frame, or a partial write. Skip it.
    }
  }
  return frames
}

function parseBody(contentType: string, body: string, id: number): JsonRpcResponse | null {
  if (contentType.includes('text/event-stream')) {
    const frames = parseSseFrames(body)
    return frames.find((frame) => frame.id === id) ?? frames.find((frame) => frame.result || frame.error) ?? null
  }
  if (!body.trim()) return null
  try {
    return JSON.parse(body) as JsonRpcResponse
  } catch {
    // Some servers mislabel an SSE body as JSON.
    const frames = parseSseFrames(body)
    return frames.find((frame) => frame.id === id) ?? null
  }
}

/**
 * One MCP conversation. `initialize` must run before any other call; the server
 * may hand back an `Mcp-Session-Id` that every later request has to echo.
 */
export class McpSession {
  private id = 0
  private sessionId: string | null = null
  private negotiatedVersion = MCP_PROTOCOL_VERSION
  private initialized = false
  serverInfo: McpServerInfo | null = null

  constructor(private readonly options: McpTransportOptions) {}

  get protocolVersion(): string {
    return this.negotiatedVersion
  }

  private async rpc(method: string, params?: unknown, isNotification = false): Promise<unknown> {
    const doFetch = this.options.fetchImpl ?? fetch
    const id = ++this.id
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...(this.options.headers ?? {}),
    }
    if (this.sessionId) headers['Mcp-Session-Id'] = this.sessionId
    if (this.initialized) headers['MCP-Protocol-Version'] = this.negotiatedVersion

    const payload: Record<string, unknown> = { jsonrpc: '2.0', method }
    if (params !== undefined) payload.params = params
    if (!isNotification) payload.id = id

    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), this.options.timeoutMs ?? 30_000)
    let response: Response
    try {
      response = await doFetch(this.options.url, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: controller.signal,
      })
    } catch (error) {
      if (controller.signal.aborted) {
        throw new McpError(`MCP request timed out after ${this.options.timeoutMs ?? 30_000}ms`)
      }
      throw new McpError(error instanceof Error ? error.message : String(error))
    } finally {
      clearTimeout(timeout)
    }

    const returnedSession = response.headers.get('Mcp-Session-Id')
    if (returnedSession) this.sessionId = returnedSession

    if (response.status === 401 || response.status === 403) {
      throw new McpError(
        `MCP server requires authorization (${response.status})`,
        response.status,
        response.headers.get('WWW-Authenticate') ?? undefined,
      )
    }

    // Notifications legitimately answer 202 with an empty body.
    if (isNotification) {
      if (!response.ok && response.status !== 202) {
        throw new McpError(`MCP ${method} failed: ${response.status}`, response.status)
      }
      return undefined
    }

    const contentType = response.headers.get('Content-Type') ?? ''
    const text = await response.text()

    if (!response.ok) {
      const parsed = parseBody(contentType, text, id)
      const detail = parsed?.error?.message ?? text.slice(0, 300)
      throw new McpError(`MCP ${method} failed (${response.status}): ${detail}`, response.status)
    }

    const parsed = parseBody(contentType, text, id)
    if (!parsed) throw new McpError(`MCP ${method} returned an unreadable body`)
    if (parsed.error) {
      throw new McpError(`MCP ${method} error: ${parsed.error.message}`, undefined, undefined, parsed.error.code)
    }
    return parsed.result
  }

  async initialize(clientName = 'tier2-agent'): Promise<McpServerInfo> {
    const result = (await this.rpc('initialize', {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: clientName, version: '1.0.0' },
    })) as { protocolVersion?: string; serverInfo?: McpServerInfo } | undefined

    if (result?.protocolVersion) this.negotiatedVersion = result.protocolVersion
    this.initialized = true
    this.serverInfo = result?.serverInfo ?? null

    // Required by the spec. Some servers reject later calls without it; others
    // do not implement it at all, so a failure here must not kill the session.
    try {
      await this.rpc('notifications/initialized', {}, true)
    } catch {
      // non-fatal
    }
    return this.serverInfo ?? {}
  }

  async listTools(): Promise<McpTool[]> {
    const tools: McpTool[] = []
    let cursor: string | undefined
    // Bounded: a server advertising more than ~1000 tools is misconfigured, and
    // we should not loop forever on a bad nextCursor.
    for (let page = 0; page < 10; page++) {
      const result = (await this.rpc('tools/list', cursor ? { cursor } : {})) as {
        tools?: McpTool[]
        nextCursor?: string
      } | undefined
      for (const tool of result?.tools ?? []) tools.push(tool)
      cursor = result?.nextCursor
      if (!cursor) break
    }
    return tools
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<unknown> {
    return this.rpc('tools/call', { name, arguments: args ?? {} })
  }
}

/**
 * Flatten an MCP tool result into text the model can read.
 * Content blocks are the spec shape; some servers return a bare object.
 */
export function flattenToolResult(result: unknown): { text: string; isError: boolean } {
  if (result === null || result === undefined) return { text: '', isError: false }
  const record = result as { content?: unknown; isError?: boolean; structuredContent?: unknown }
  const isError = record.isError === true

  if (Array.isArray(record.content)) {
    const parts: string[] = []
    for (const block of record.content as Array<Record<string, unknown>>) {
      if (block?.type === 'text' && typeof block.text === 'string') parts.push(block.text)
      else if (block?.type === 'resource' && block.resource) parts.push(JSON.stringify(block.resource))
      else if (block?.type === 'image') parts.push('[image omitted]')
      else parts.push(JSON.stringify(block))
    }
    return { text: parts.join('\n'), isError }
  }

  if (record.structuredContent !== undefined) {
    return { text: JSON.stringify(record.structuredContent), isError }
  }
  return { text: typeof result === 'string' ? result : JSON.stringify(result), isError }
}
