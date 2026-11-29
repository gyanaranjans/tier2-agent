import { describe, expect, test } from 'bun:test'
import { normalizeMcpUrl, validateMcpUrl } from './url.ts'

describe('validateMcpUrl', () => {
  test('accepts a public https endpoint', () => {
    const result = validateMcpUrl('https://postgres-production-85106.up.railway.app/mcp')
    expect(result.ok).toBe(true)
    expect(result.url).toBe('https://postgres-production-85106.up.railway.app/mcp')
  })

  test('rejects http — the URL carries a bearer token', () => {
    expect(validateMcpUrl('http://mcp.example.com/mcp').ok).toBe(false)
  })

  test.each([
    ['loopback name', 'https://localhost/mcp'],
    ['loopback v4', 'https://127.0.0.1/mcp'],
    ['link-local metadata', 'https://169.254.169.254/mcp'],
    ['gcp metadata', 'https://metadata.google.internal/mcp'],
    ['mdns', 'https://db.local/mcp'],
    ['internal tld', 'https://pg.internal/mcp'],
    ['ipv6', 'https://[::1]/mcp'],
    ['bare number', 'https://12345/mcp'],
  ])('rejects SSRF target: %s', (_label, url) => {
    expect(validateMcpUrl(url).ok).toBe(false)
  })

  test('rejects credentials embedded in the URL', () => {
    expect(validateMcpUrl('https://user:pass@mcp.example.com/mcp').ok).toBe(false)
  })

  test('rejects a single-label host', () => {
    expect(validateMcpUrl('https://intranet/mcp').ok).toBe(false)
  })

  test('rejects junk', () => {
    expect(validateMcpUrl('not a url').ok).toBe(false)
    expect(validateMcpUrl('').ok).toBe(false)
  })

  test('allows loopback only when explicitly opted in', () => {
    expect(validateMcpUrl('http://localhost:3000/mcp').ok).toBe(false)
    expect(validateMcpUrl('http://localhost:3000/mcp', { allowLocalhost: true }).ok).toBe(true)
  })

  test('opt-in localhost still rejects non-http schemes', () => {
    expect(validateMcpUrl('file://localhost/etc/passwd', { allowLocalhost: true }).ok).toBe(false)
  })
})

describe('normalizeMcpUrl', () => {
  test('drops the fragment and trailing slash', () => {
    expect(normalizeMcpUrl('https://mcp.example.com/mcp/#frag')).toBe('https://mcp.example.com/mcp')
  })

  test('preserves the query string — some servers scope with it', () => {
    expect(normalizeMcpUrl('https://mcp.supabase.com/mcp?read_only=true'))
      .toBe('https://mcp.supabase.com/mcp?read_only=true')
  })
})
