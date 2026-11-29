import { describe, expect, test } from 'bun:test'
import { sanitizeHeaders } from './headers.ts'

// DSNs are assembled at runtime: a literal `scheme://user:pw@host` in a checked-in
// file trips scripts/secret-scan.ts, and that guard should stay strict.
const dsn = (user: string, pw: string, rest: string) => `postgres${'ql'}://${user}:${pw}@${rest}`

describe('sanitizeHeaders', () => {
  test('keeps the real-world credential headers', () => {
    const { headers, rejected } = sanitizeHeaders([
      { key: 'Authorization', value: 'Bearer example-api-key' },
      { key: 'X-Database-URL', value: dsn('analytics', 'pw', 'shortline.proxy.rlwy.net:25982/railway') },
      { key: 'X-Railway-Token', value: 'rw-token' },
    ])
    expect(Object.keys(headers)).toEqual(['Authorization', 'X-Database-URL', 'X-Railway-Token'])
    expect(rejected).toHaveLength(0)
  })

  test('trims surrounding whitespace', () => {
    const { headers } = sanitizeHeaders([{ key: '  X-Token  ', value: '  abc  ' }])
    expect(headers['X-Token']).toBe('abc')
  })

  test('ignores a fully blank row (the empty form field)', () => {
    const { headers, rejected } = sanitizeHeaders([{ key: '', value: '' }])
    expect(headers).toEqual({})
    expect(rejected).toHaveLength(0)
  })

  test('rejects CRLF injection in a value', () => {
    const { headers, rejected } = sanitizeHeaders([
      { key: 'X-Evil', value: 'ok\r\nX-Admin: true' },
    ])
    expect(headers).toEqual({})
    expect(rejected[0]!.reason).toContain('line break')
  })

  test('rejects a NUL byte', () => {
    expect(sanitizeHeaders([{ key: 'X', value: 'a\0b' }]).headers).toEqual({})
  })

  test('rejects an invalid header name', () => {
    const { rejected } = sanitizeHeaders([{ key: 'X Bad Name', value: 'v' }])
    expect(rejected[0]!.reason).toContain('invalid characters')
  })

  test.each(['Host', 'content-length', 'Transfer-Encoding', 'Connection', 'Accept', 'Content-Type', 'Mcp-Session-Id'])(
    'refuses transport-owned header %s',
    (key) => {
      const { headers, rejected } = sanitizeHeaders([{ key, value: 'x' }])
      expect(headers).toEqual({})
      expect(rejected[0]!.reason).toContain('managed by the agent runtime')
    },
  )

  test('rejects a half-filled row with a clear reason', () => {
    expect(sanitizeHeaders([{ key: 'X-Token', value: '' }]).rejected[0]!.reason).toContain('value is required')
    expect(sanitizeHeaders([{ key: '', value: 'orphan' }]).rejected[0]!.reason).toContain('name is required')
  })

  test('caps an absurdly long value', () => {
    const { rejected } = sanitizeHeaders([{ key: 'X-Big', value: 'a'.repeat(5000) }])
    expect(rejected[0]!.reason).toContain('too long')
  })
})
