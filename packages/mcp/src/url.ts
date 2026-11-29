/**
 * MCP endpoint URL validation.
 *
 * An admin types this URL into a form and our Worker then fetches it, so
 * it is an SSRF sink. The rules mirror `apps/agent/src/probes/registry.ts`'s
 * `normalizeProbeHost` — public DNS names only, no IP literals, no loopback, no
 * `.local`/`.internal` — with HTTPS additionally required because the URL
 * carries a bearer token.
 *
 * The one deliberate exception is localhost over plain HTTP, allowed only when
 * `allowLocalhost` is set, so `wrangler dev` can be pointed at a locally-run
 * MCP server during development. Callers pass it from an env check, never from
 * user input.
 */

const HOSTNAME_PATTERN = /^(?=.{1,253}$)(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)*[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/
const RESERVED_HOSTS = new Set(['localhost', 'localhost.localdomain', 'metadata.google.internal'])

export interface UrlValidation {
  ok: boolean
  url?: string
  error?: string
}

export function validateMcpUrl(raw: string, options: { allowLocalhost?: boolean } = {}): UrlValidation {
  const trimmed = raw?.trim()
  if (!trimmed) return { ok: false, error: 'Enter the server URL.' }

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return { ok: false, error: 'That is not a valid URL. It should look like https://mcp.example.com/mcp' }
  }

  const host = parsed.hostname.toLowerCase().replace(/\.$/, '')
  const isLocal = RESERVED_HOSTS.has(host) || host === '127.0.0.1' || host === '[::1]' || host === '::1'

  if (options.allowLocalhost && isLocal) {
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { ok: false, error: 'The URL must use http:// or https://' }
    }
    return { ok: true, url: parsed.toString() }
  }

  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'The URL must use https://, because the connection carries credentials.' }
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Remove the username/password from the URL and use Advanced settings instead.' }
  }
  if (isLocal || host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.localhost')) {
    return { ok: false, error: 'Private and loopback hosts are not allowed.' }
  }
  // IPv4 literal, bare number, or IPv6 (brackets survive in `hostname`).
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || /^\d+$/.test(host) || host.includes(':')) {
    return { ok: false, error: 'Use a public DNS name, not an IP address.' }
  }
  if (!HOSTNAME_PATTERN.test(host) || !host.includes('.')) {
    return { ok: false, error: 'Use a fully-qualified public DNS name.' }
  }

  return { ok: true, url: parsed.toString() }
}

/** Canonical form used for storage and as the OAuth `resource` parameter. */
export function normalizeMcpUrl(raw: string): string {
  try {
    const parsed = new URL(raw.trim())
    parsed.hash = ''
    return parsed.toString().replace(/\/$/, '')
  } catch {
    return raw.trim()
  }
}
