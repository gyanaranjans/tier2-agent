import { describe, expect, test } from 'bun:test'
import {
  authHeaders,
  buildAuthorizeUrl,
  codeChallenge,
  discoverAuthServer,
  exchangeCode,
  generateCodeVerifier,
  refreshTokens,
  registerClient,
  resourceMetadataUrl,
  tokensExpired,
  type AuthServerMetadata,
} from './oauth.ts'

const MCP_URL = 'https://postgres-production-85106.up.railway.app/mcp'

const METADATA: AuthServerMetadata = {
  issuer: 'https://auth.example.com',
  authorization_endpoint: 'https://auth.example.com/authorize',
  token_endpoint: 'https://auth.example.com/token',
  registration_endpoint: 'https://auth.example.com/register',
}

/** Serve a fixed map of URL -> JSON body; everything else 404s. */
function routes(map: Record<string, unknown>) {
  const seen: string[] = []
  const fetchImpl = (async (url: string | URL) => {
    const key = String(url)
    seen.push(key)
    if (!(key in map)) return new Response('not found', { status: 404 })
    return new Response(JSON.stringify(map[key]), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  }) as unknown as typeof fetch
  return { seen, fetchImpl }
}

describe('resourceMetadataUrl', () => {
  test('extracts a quoted resource_metadata', () => {
    expect(
      resourceMetadataUrl('Bearer resource_metadata="https://x.com/.well-known/oauth-protected-resource"'),
    ).toBe('https://x.com/.well-known/oauth-protected-resource')
  })

  test('extracts an unquoted value', () => {
    expect(resourceMetadataUrl('Bearer realm="x", resource_metadata=https://x.com/prm')).toBe('https://x.com/prm')
  })

  test('returns null when absent', () => {
    expect(resourceMetadataUrl('Bearer realm="x"')).toBeNull()
    expect(resourceMetadataUrl(undefined)).toBeNull()
  })
})

describe('PKCE', () => {
  test('verifier is long and url-safe', () => {
    const verifier = generateCodeVerifier()
    expect(verifier.length).toBeGreaterThanOrEqual(43)
    expect(verifier.length).toBeLessThanOrEqual(128)
    expect(verifier).toMatch(/^[A-Za-z0-9\-._~]+$/)
  })

  test('challenge is a stable S256 of the verifier', async () => {
    // RFC 7636 Appendix B vector.
    expect(await codeChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'))
      .toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM')
  })

  test('two verifiers differ', () => {
    expect(generateCodeVerifier()).not.toBe(generateCodeVerifier())
  })
})

describe('discoverAuthServer', () => {
  test('follows WWW-Authenticate -> protected resource -> AS metadata', async () => {
    const prUrl = 'https://postgres-production-85106.up.railway.app/.well-known/oauth-protected-resource/mcp'
    const { fetchImpl } = routes({
      [prUrl]: {
        resource: MCP_URL,
        authorization_servers: ['https://auth.example.com'],
        scopes_supported: ['mcp:read'],
      },
      'https://auth.example.com/.well-known/oauth-authorization-server': METADATA,
    })

    const result = await discoverAuthServer(MCP_URL, `Bearer resource_metadata="${prUrl}"`, fetchImpl)
    expect(result.metadata.authorization_endpoint).toBe(METADATA.authorization_endpoint)
    expect(result.resource).toBe(MCP_URL)
    expect(result.scopes).toEqual(['mcp:read'])
  })

  test('falls back to the MCP origin when there is no protected-resource doc', async () => {
    const { fetchImpl } = routes({
      'https://postgres-production-85106.up.railway.app/.well-known/oauth-authorization-server/mcp': METADATA,
    })
    const result = await discoverAuthServer(MCP_URL, undefined, fetchImpl)
    expect(result.metadata.token_endpoint).toBe(METADATA.token_endpoint)
    // Resource defaults to the canonical endpoint URL.
    expect(result.resource).toBe(MCP_URL)
  })

  test('accepts an OIDC discovery document', async () => {
    const { fetchImpl } = routes({
      'https://postgres-production-85106.up.railway.app/.well-known/openid-configuration/mcp': METADATA,
    })
    const result = await discoverAuthServer(MCP_URL, undefined, fetchImpl)
    expect(result.metadata.authorization_endpoint).toBe(METADATA.authorization_endpoint)
  })

  test('ignores a metadata doc missing required endpoints', async () => {
    const { fetchImpl } = routes({
      'https://postgres-production-85106.up.railway.app/.well-known/oauth-authorization-server/mcp': { issuer: 'x' },
    })
    await expect(discoverAuthServer(MCP_URL, undefined, fetchImpl)).rejects.toThrow(/does not publish OAuth metadata/)
  })

  test('gives an actionable error when nothing is discoverable', async () => {
    const { fetchImpl } = routes({})
    await expect(discoverAuthServer(MCP_URL, undefined, fetchImpl)).rejects.toThrow(/custom headers/)
  })
})

describe('registerClient', () => {
  test('posts a DCR request and returns the client id', async () => {
    let body: Record<string, unknown> = {}
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      body = JSON.parse(String(init?.body))
      return new Response(JSON.stringify({ client_id: 'client-123', client_secret: 'shh' }), {
        headers: { 'Content-Type': 'application/json' },
      })
    }) as unknown as typeof fetch

    const client = await registerClient(METADATA, 'https://agent.example.com/auth/mcp/callback', 'tier2-agent', fetchImpl)
    expect(client.client_id).toBe('client-123')
    expect(body.redirect_uris).toEqual(['https://agent.example.com/auth/mcp/callback'])
    expect(body.grant_types).toContain('refresh_token')
  })

  test('tells the admin to supply a client id when DCR is unsupported', async () => {
    const { registration_endpoint: _drop, ...noDcr } = METADATA
    await expect(registerClient(noDcr, 'https://agent.example.com/cb', 'tier2-agent')).rejects.toThrow(/Advanced settings/)
  })
})

describe('buildAuthorizeUrl', () => {
  test('includes PKCE and the RFC 8707 resource binding', async () => {
    const verifier = generateCodeVerifier()
    const url = new URL(
      await buildAuthorizeUrl({
        metadata: METADATA,
        clientId: 'client-123',
        redirectUri: 'https://agent.example.com/auth/mcp/callback',
        state: 'state-abc',
        codeVerifier: verifier,
        resource: MCP_URL,
        scopes: ['mcp:read'],
      }),
    )
    expect(url.origin + url.pathname).toBe('https://auth.example.com/authorize')
    expect(url.searchParams.get('response_type')).toBe('code')
    expect(url.searchParams.get('code_challenge_method')).toBe('S256')
    expect(url.searchParams.get('code_challenge')).toBe(await codeChallenge(verifier))
    expect(url.searchParams.get('resource')).toBe(MCP_URL)
    expect(url.searchParams.get('scope')).toBe('mcp:read')
    expect(url.searchParams.get('state')).toBe('state-abc')
  })
})

describe('token exchange', () => {
  test('exchanges a code and computes expiry with slack', async () => {
    let form: URLSearchParams = new URLSearchParams()
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      form = new URLSearchParams(String(init?.body))
      return new Response(
        JSON.stringify({ access_token: 'at', refresh_token: 'rt', token_type: 'Bearer', expires_in: 3600 }),
        { headers: { 'Content-Type': 'application/json' } },
      )
    }) as unknown as typeof fetch

    const before = Date.now()
    const tokens = await exchangeCode({
      metadata: METADATA,
      code: 'code-1',
      clientId: 'client-123',
      redirectUri: 'https://agent.example.com/cb',
      codeVerifier: 'verifier',
      resource: MCP_URL,
      fetchImpl,
    })
    expect(tokens.access_token).toBe('at')
    expect(form.get('grant_type')).toBe('authorization_code')
    expect(form.get('code_verifier')).toBe('verifier')
    expect(form.get('resource')).toBe(MCP_URL)
    // 3600s minus the 60s safety margin, bounded by the clock either side of the call.
    expect(tokens.expires_at!).toBeGreaterThanOrEqual(before + 3540 * 1000)
    expect(tokens.expires_at!).toBeLessThanOrEqual(Date.now() + 3540 * 1000)
  })

  test('sends Basic auth when a client secret is configured', async () => {
    let authHeader: string | undefined
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      authHeader = (init?.headers as Record<string, string>).Authorization
      return new Response(JSON.stringify({ access_token: 'at' }), {
        headers: { 'Content-Type': 'application/json' },
      })
    }) as unknown as typeof fetch

    await exchangeCode({
      metadata: METADATA,
      code: 'c',
      clientId: 'client-123',
      clientSecret: 'shh',
      redirectUri: 'https://agent.example.com/cb',
      codeVerifier: 'v',
      resource: MCP_URL,
      fetchImpl,
    })
    expect(authHeader).toBe(`Basic ${btoa('client-123:shh')}`)
  })

  test('reports a failed exchange with the server body', async () => {
    const fetchImpl = (async () =>
      new Response('{"error":"invalid_grant"}', { status: 400 })) as unknown as typeof fetch
    await expect(
      exchangeCode({
        metadata: METADATA,
        code: 'c',
        clientId: 'id',
        redirectUri: 'https://agent.example.com/cb',
        codeVerifier: 'v',
        resource: MCP_URL,
        fetchImpl,
      }),
    ).rejects.toThrow(/invalid_grant/)
  })

  test('refresh keeps the original token when the server does not rotate', async () => {
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ access_token: 'at2', expires_in: 600 }), {
        headers: { 'Content-Type': 'application/json' },
      })) as unknown as typeof fetch

    const tokens = await refreshTokens({
      metadata: METADATA,
      refreshToken: 'rt-original',
      clientId: 'id',
      resource: MCP_URL,
      fetchImpl,
    })
    expect(tokens.access_token).toBe('at2')
    expect(tokens.refresh_token).toBe('rt-original')
  })

  test('refresh adopts a rotated refresh token', async () => {
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ access_token: 'at2', refresh_token: 'rt-new' }), {
        headers: { 'Content-Type': 'application/json' },
      })) as unknown as typeof fetch

    const tokens = await refreshTokens({
      metadata: METADATA,
      refreshToken: 'rt-old',
      clientId: 'id',
      resource: MCP_URL,
      fetchImpl,
    })
    expect(tokens.refresh_token).toBe('rt-new')
  })
})

describe('tokensExpired', () => {
  test('missing token counts as expired', () => {
    expect(tokensExpired(undefined)).toBe(true)
  })
  test('no expiry means never expires', () => {
    expect(tokensExpired({ access_token: 'a' })).toBe(false)
  })
  test('past expiry is expired', () => {
    expect(tokensExpired({ access_token: 'a', expires_at: Date.now() - 1 })).toBe(true)
  })
  test('future expiry is live', () => {
    expect(tokensExpired({ access_token: 'a', expires_at: Date.now() + 60_000 })).toBe(false)
  })
})

describe('authHeaders', () => {
  test('normalizes a lowercase token_type to the RFC 6750 spelling', () => {
    // mcp.cloudflare.com's token endpoint replies "bearer"; echoing that back
    // verbatim was rejected with 401 by the resource server.
    expect(authHeaders({ access_token: 'abc', token_type: 'bearer' }))
      .toEqual({ Authorization: 'Bearer abc' })
  })

  test('leaves the canonical spelling alone', () => {
    expect(authHeaders({ access_token: 'abc', token_type: 'Bearer' }))
      .toEqual({ Authorization: 'Bearer abc' })
  })

  test('defaults to Bearer when token_type is absent', () => {
    expect(authHeaders({ access_token: 'abc' })).toEqual({ Authorization: 'Bearer abc' })
  })

  test('passes a genuinely different scheme through untouched', () => {
    expect(authHeaders({ access_token: 'abc', token_type: 'DPoP' }))
      .toEqual({ Authorization: 'DPoP abc' })
  })
})
