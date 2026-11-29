/**
 * Sanitize user-supplied MCP request headers.
 *
 * These come from a Console form and are replayed verbatim onto an outbound
 * request, so they are a header-injection sink: a newline in a value can
 * terminate the header block and forge a request line. `fetch` rejects most of
 * this, but rejecting it here gives the admin a clear error instead of an
 * opaque runtime failure, and keeps the stored value clean.
 *
 * `Host` and the hop-by-hop headers are dropped because letting a user set
 * them changes routing rather than authentication.
 */

/** RFC 7230 token characters. */
const TOKEN = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/

const FORBIDDEN = new Set([
  'host',
  'content-length',
  'transfer-encoding',
  'connection',
  'upgrade',
  'te',
  'trailer',
  'keep-alive',
  'proxy-authorization',
  // Owned by the transport — a user override would break framing.
  'content-type',
  'accept',
  'mcp-session-id',
  'mcp-protocol-version',
])

export interface HeaderPair {
  key: string
  value: string
}

export interface SanitizedHeaders {
  headers: Record<string, string>
  rejected: Array<{ key: string; reason: string }>
}

export function sanitizeHeaders(pairs: Iterable<HeaderPair>): SanitizedHeaders {
  const headers: Record<string, string> = {}
  const rejected: Array<{ key: string; reason: string }> = []

  for (const pair of pairs) {
    const key = (pair?.key ?? '').trim()
    const value = (pair?.value ?? '').trim()
    if (!key && !value) continue
    if (!key) {
      rejected.push({ key: '(blank)', reason: 'Header name is required.' })
      continue
    }
    if (!value) {
      rejected.push({ key, reason: 'Header value is required.' })
      continue
    }
    if (!TOKEN.test(key)) {
      rejected.push({ key, reason: 'Header name contains invalid characters.' })
      continue
    }
    if (FORBIDDEN.has(key.toLowerCase())) {
      rejected.push({ key, reason: 'This header is managed by the agent runtime and cannot be overridden.' })
      continue
    }
    // CR, LF, and NUL terminate or split a header block.
    if (/[\r\n\0]/.test(value)) {
      rejected.push({ key, reason: 'Header value contains a line break.' })
      continue
    }
    if (value.length > 4096) {
      rejected.push({ key, reason: 'Header value is too long (max 4096 characters).' })
      continue
    }
    headers[key] = value
  }

  return { headers, rejected }
}
