const SECRET_KEY = /(?:authorization|proxy[-_]?authorization|cookie|set[-_]?cookie|password|secret|token|api[-_]?key|access[-_]?key|private[-_]?key|client_secret|signature|webhook)/i
const HEADER_LINE = /((?:proxy-)?authorization|cookie|set-cookie)\s*:\s*[^\r\n]*/gi
const TOKEN = /\b(?:bearer|basic)\s+[A-Za-z0-9._~+/=-]+\b/gi
const JWT = /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g
const OAUTH = /\b(?:xox[baprs]-|sk-|gh[pousr]_|whsec_|e2b_|sb_publishable_)[A-Za-z0-9._-]+\b/gi
const QUERY_SECRET = /([?&](?:access_token|api[_-]?key|authorization|code|password|secret|sig(?:nature)?|token)=)[^&#\s]*/gi
/**
 * Credentials embedded in a connection string — the `scheme://user:password@host`
 * form used by Postgres, Redis and Mongo URIs. MCP connectors made this
 * urgent: a connector's DSN is the single most damaging string that can come back
 * in a tool result or an error message. The scheme and username survive so a
 * "which role was this?" question is still answerable from a transcript.
 */
const URL_CREDENTIALS = /\b([a-z][a-z0-9+.-]*:\/\/)([^\s:/@]*):([^\s@/]+)@/gi

export function redactText(value: string): string {
  return value
    .replace(HEADER_LINE, '$1: [REDACTED]')
    .replace(URL_CREDENTIALS, '$1$2:[REDACTED]@')
    .replace(TOKEN, '[REDACTED TOKEN]')
    .replace(JWT, '[REDACTED JWT]')
    .replace(OAUTH, '[REDACTED SECRET]')
    .replace(QUERY_SECRET, '$1[REDACTED]')
}

export function redactSensitive<T>(value: T, key?: string): T {
  if (typeof value === 'string') {
    return redactText(SECRET_KEY.test(key ?? '') ? '[REDACTED]' : value) as T
  }
  if (Array.isArray(value)) return value.map((item) => redactSensitive(item)) as T
  if (!value || typeof value !== 'object') return value

  const result: Record<string, unknown> = {}
  for (const [childKey, childValue] of Object.entries(value as Record<string, unknown>)) {
    result[childKey] = SECRET_KEY.test(childKey)
      ? '[REDACTED]'
      : redactSensitive(childValue, childKey)
  }
  return result as T
}
