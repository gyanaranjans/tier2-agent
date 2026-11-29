/**
 * MCP authorization — OAuth 2.1 discovery, dynamic client registration, PKCE.
 *
 * Implements the client half of the MCP authorization spec so an admin
 * can paste a URL and get a consent screen, the way Claude's "Add custom
 * connector" does. The sequence:
 *
 *   1. Call the MCP endpoint unauthenticated -> 401 with
 *      `WWW-Authenticate: Bearer resource_metadata="..."` (RFC 9728).
 *   2. Fetch that protected-resource metadata -> `authorization_servers[]`.
 *   3. Fetch the authorization server's metadata (RFC 8414) -> endpoints.
 *   4. Register a client dynamically (RFC 7591) unless the admin supplied a
 *      client id/secret in Advanced settings.
 *   5. Redirect the admin to `authorization_endpoint` with PKCE + `resource`.
 *   6. Exchange the code, store the refresh token.
 *
 * Every step degrades: servers that skip RFC 9728 are probed at the
 * conventional well-known paths, and a server with no discoverable metadata
 * reports a clean error rather than hanging.
 */

export interface AuthServerMetadata {
  issuer?: string
  authorization_endpoint: string
  token_endpoint: string
  registration_endpoint?: string
  scopes_supported?: string[]
  code_challenge_methods_supported?: string[]
  grant_types_supported?: string[]
}

export interface ProtectedResourceMetadata {
  resource?: string
  authorization_servers?: string[]
  scopes_supported?: string[]
}

export interface OAuthTokens {
  access_token: string
  refresh_token?: string
  token_type?: string
  /** Epoch millis. Absent for tokens the server declares non-expiring. */
  expires_at?: number
  scope?: string
}

export interface DiscoveryResult {
  metadata: AuthServerMetadata
  resource: string
  scopes?: string[]
}

const WELL_KNOWN_AS = '/.well-known/oauth-authorization-server'
const WELL_KNOWN_OIDC = '/.well-known/openid-configuration'
const WELL_KNOWN_PR = '/.well-known/oauth-protected-resource'

function base64Url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function generateCodeVerifier(): string {
  return base64Url(crypto.getRandomValues(new Uint8Array(64)))
}

export async function codeChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  return base64Url(new Uint8Array(digest))
}

/** Parse `Bearer resource_metadata="https://..."` out of a WWW-Authenticate header. */
export function resourceMetadataUrl(header: string | undefined | null): string | null {
  if (!header) return null
  const match = header.match(/resource_metadata\s*=\s*"([^"]+)"/i)
    ?? header.match(/resource_metadata\s*=\s*([^\s,]+)/i)
  return match?.[1] ?? null
}

async function getJson<T>(url: string, fetchImpl: typeof fetch): Promise<T | null> {
  try {
    const response = await fetchImpl(url, { headers: { Accept: 'application/json' } })
    if (!response.ok) return null
    return (await response.json()) as T
  } catch {
    return null
  }
}

function isValidMetadata(value: AuthServerMetadata | null): value is AuthServerMetadata {
  return Boolean(value?.authorization_endpoint && value?.token_endpoint)
}

/**
 * RFC 8414 puts the well-known segment *before* the issuer path; a lot of
 * servers instead append it. Try both, plus the OIDC variant.
 */
function metadataCandidates(issuer: string): string[] {
  let url: URL
  try {
    url = new URL(issuer)
  } catch {
    return []
  }
  const path = url.pathname.replace(/\/$/, '')
  const origin = url.origin
  const candidates = [
    `${origin}${WELL_KNOWN_AS}${path}`,
    `${origin}${WELL_KNOWN_OIDC}${path}`,
    `${origin}${WELL_KNOWN_AS}`,
    `${origin}${WELL_KNOWN_OIDC}`,
  ]
  if (path) {
    candidates.push(`${origin}${path}${WELL_KNOWN_AS}`, `${origin}${path}${WELL_KNOWN_OIDC}`)
  }
  return [...new Set(candidates)]
}

/**
 * Work out where to send the admin, starting from the MCP endpoint URL and
 * whatever the 401 told us.
 */
export async function discoverAuthServer(
  mcpUrl: string,
  wwwAuthenticate?: string | null,
  fetchImpl: typeof fetch = fetch,
): Promise<DiscoveryResult> {
  const endpoint = new URL(mcpUrl)
  let resource = `${endpoint.origin}${endpoint.pathname}`.replace(/\/$/, '')
  let scopes: string[] | undefined
  const issuers: string[] = []

  const prUrl = resourceMetadataUrl(wwwAuthenticate)
    ?? `${endpoint.origin}${WELL_KNOWN_PR}${endpoint.pathname.replace(/\/$/, '')}`
  const pr = await getJson<ProtectedResourceMetadata>(prUrl, fetchImpl)
    ?? await getJson<ProtectedResourceMetadata>(`${endpoint.origin}${WELL_KNOWN_PR}`, fetchImpl)

  if (pr) {
    if (pr.resource) resource = pr.resource
    if (pr.scopes_supported?.length) scopes = pr.scopes_supported
    for (const server of pr.authorization_servers ?? []) issuers.push(server)
  }
  // Fall back to treating the MCP server itself as the auth server. Try the
  // path-qualified form first (RFC 8414 inserts the well-known segment before
  // the resource path) and the bare origin second.
  issuers.push(`${endpoint.origin}${endpoint.pathname.replace(/\/$/, '')}`, endpoint.origin)

  for (const issuer of issuers) {
    for (const candidate of metadataCandidates(issuer)) {
      const metadata = await getJson<AuthServerMetadata>(candidate, fetchImpl)
      if (isValidMetadata(metadata)) {
        return { metadata, resource, scopes: scopes ?? metadata.scopes_supported }
      }
    }
  }

  throw new Error(
    'This server requires authorization but does not publish OAuth metadata. '
    + 'Add an OAuth Client ID/Secret, or use custom headers instead.',
  )
}

export interface RegisteredClient {
  client_id: string
  client_secret?: string
}

/** RFC 7591 dynamic client registration. */
export async function registerClient(
  metadata: AuthServerMetadata,
  redirectUri: string,
  clientName: string,
  fetchImpl: typeof fetch = fetch,
): Promise<RegisteredClient> {
  if (!metadata.registration_endpoint) {
    throw new Error(
      'This server does not support automatic client registration. '
      + 'Enter an OAuth Client ID and Secret under Advanced settings.',
    )
  }
  const response = await fetchImpl(metadata.registration_endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      client_name: clientName,
      redirect_uris: [redirectUri],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      application_type: 'web',
    }),
  })
  if (!response.ok) {
    throw new Error(`Client registration failed (${response.status}): ${(await response.text()).slice(0, 200)}`)
  }
  const registered = (await response.json()) as RegisteredClient
  if (!registered.client_id) throw new Error('Client registration returned no client_id')
  return registered
}

export async function buildAuthorizeUrl(input: {
  metadata: AuthServerMetadata
  clientId: string
  redirectUri: string
  state: string
  codeVerifier: string
  resource: string
  scopes?: string[]
}): Promise<string> {
  const url = new URL(input.metadata.authorization_endpoint)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('client_id', input.clientId)
  url.searchParams.set('redirect_uri', input.redirectUri)
  url.searchParams.set('state', input.state)
  url.searchParams.set('code_challenge', await codeChallenge(input.codeVerifier))
  url.searchParams.set('code_challenge_method', 'S256')
  // RFC 8707 — binds the token to this MCP server so it can't be replayed elsewhere.
  url.searchParams.set('resource', input.resource)
  if (input.scopes?.length) url.searchParams.set('scope', input.scopes.join(' '))
  return url.toString()
}

function toTokens(payload: Record<string, unknown>): OAuthTokens {
  const expiresIn = typeof payload.expires_in === 'number' ? payload.expires_in : undefined
  return {
    access_token: String(payload.access_token ?? ''),
    refresh_token: typeof payload.refresh_token === 'string' ? payload.refresh_token : undefined,
    token_type: typeof payload.token_type === 'string' ? payload.token_type : 'Bearer',
    scope: typeof payload.scope === 'string' ? payload.scope : undefined,
    // 60s of slack so a token isn't presented in the same second it expires.
    expires_at: expiresIn ? Date.now() + (expiresIn - 60) * 1000 : undefined,
  }
}

async function postToken(
  metadata: AuthServerMetadata,
  body: URLSearchParams,
  clientSecret: string | undefined,
  fetchImpl: typeof fetch,
): Promise<OAuthTokens> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/x-www-form-urlencoded',
    Accept: 'application/json',
  }
  if (clientSecret) {
    const clientId = body.get('client_id') ?? ''
    headers.Authorization = `Basic ${btoa(`${clientId}:${clientSecret}`)}`
  }
  const response = await fetchImpl(metadata.token_endpoint, { method: 'POST', headers, body })
  const text = await response.text()
  if (!response.ok) throw new Error(`Token request failed (${response.status}): ${text.slice(0, 200)}`)
  let payload: Record<string, unknown>
  try {
    payload = JSON.parse(text) as Record<string, unknown>
  } catch {
    throw new Error('Token endpoint returned a non-JSON body')
  }
  if (!payload.access_token) throw new Error('Token endpoint returned no access_token')
  return toTokens(payload)
}

export async function exchangeCode(input: {
  metadata: AuthServerMetadata
  code: string
  clientId: string
  clientSecret?: string
  redirectUri: string
  codeVerifier: string
  resource: string
  fetchImpl?: typeof fetch
}): Promise<OAuthTokens> {
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code: input.code,
    redirect_uri: input.redirectUri,
    client_id: input.clientId,
    code_verifier: input.codeVerifier,
    resource: input.resource,
  })
  return postToken(input.metadata, body, input.clientSecret, input.fetchImpl ?? fetch)
}

export async function refreshTokens(input: {
  metadata: AuthServerMetadata
  refreshToken: string
  clientId: string
  clientSecret?: string
  resource: string
  fetchImpl?: typeof fetch
}): Promise<OAuthTokens> {
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: input.refreshToken,
    client_id: input.clientId,
    resource: input.resource,
  })
  const tokens = await postToken(input.metadata, body, input.clientSecret, input.fetchImpl ?? fetch)
  // Servers that rotate refresh tokens return a new one; those that don't
  // expect the original to be reused.
  return { ...tokens, refresh_token: tokens.refresh_token ?? input.refreshToken }
}

export function tokensExpired(tokens: OAuthTokens | undefined): boolean {
  if (!tokens?.access_token) return true
  if (!tokens.expires_at) return false
  return Date.now() >= tokens.expires_at
}

/**
 * Build the Authorization header for a token.
 *
 * RFC 6750 §2.1 defines the scheme as `Bearer`. Token endpoints legitimately
 * reply `"token_type":"bearer"`, and echoing that back verbatim breaks servers
 * that string-compare the scheme rather than casefolding it. Normalize to the
 * canonical spelling, but pass through a genuinely different scheme (DPoP etc.)
 * untouched.
 */
export function authHeaders(tokens: Pick<OAuthTokens, 'access_token' | 'token_type'>): Record<string, string> {
  const declared = tokens.token_type ?? 'Bearer'
  const scheme = declared.toLowerCase() === 'bearer' ? 'Bearer' : declared
  return { Authorization: `${scheme} ${tokens.access_token}` }
}
