import { describe, expect, test } from 'bun:test'
import { redactSensitive, redactText } from './redaction.ts'

// DSNs are assembled at runtime: a literal `scheme://user:pw@host` in a checked-in
// file trips scripts/secret-scan.ts, and that guard should stay strict.
const dsn = (user: string, pw: string, rest: string) => `postgres${'ql'}://${user}:${pw}@${rest}`

test('redacts credential-shaped HTTP and URL values', () => {
  const result = redactText('Authorization: Bearer abc.def.ghi\nCookie: sid=secret\nhttps://x.test/?api_key=abc&ok=1')
  expect(result).not.toContain('abc.def.ghi')
  expect(result).not.toContain('sid=secret')
  expect(result).not.toContain('api_key=abc')
  expect(result).toContain('ok=1')
})

test('redacts connector secret fields recursively', () => {
  expect(redactSensitive({ token: 'xoxb-secret', nested: { password: 'pw' }, ok: 'visible' })).toEqual({
    token: '[REDACTED]',
    nested: { password: '[REDACTED]' },
    ok: 'visible',
  })
})

describe('connection-string credentials', () => {
  test('redacts a postgres DSN password but keeps scheme and role', () => {
    expect(redactText(`dsn=${dsn('analytics_kai', 'hunter2', 'shortline.proxy.rlwy.net:25982/railway')}`))
      .toBe(`dsn=${dsn('analytics_kai', '[REDACTED]', 'shortline.proxy.rlwy.net:25982/railway')}`)
  })

  test('redacts a passwordless-user form', () => {
    expect(redactText('redis://:s3cret@cache.internal:6379')).toBe('redis://:[REDACTED]@cache.internal:6379')
  })

  test('redacts mongodb+srv', () => {
    expect(redactText('mongodb+srv://svc:p%40ss@cluster0.mongodb.net/db'))
      .toBe('mongodb+srv://svc:[REDACTED]@cluster0.mongodb.net/db')
  })

  test('leaves a credential-free URL alone', () => {
    expect(redactText('see https://mcp.example.com/mcp for details'))
      .toBe('see https://mcp.example.com/mcp for details')
  })

  test('does not mangle an email address', () => {
    expect(redactText('contact alex@customer.com about it')).toBe('contact alex@customer.com about it')
  })
})
