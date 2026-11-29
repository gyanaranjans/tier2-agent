import { describe, expect, test } from 'bun:test'
import { hashPassword, signSession, verifyPassword, verifySessionToken } from './crypto.ts'

describe('auth crypto', () => {
  test('password round trip', async () => {
    const hash = await hashPassword('correct horse')
    expect(await verifyPassword('correct horse', hash)).toBe(true)
    expect(await verifyPassword('wrong', hash)).toBe(false)
    expect(await verifyPassword('x', null)).toBe(false)
  })

  test('session tokens are bound to the secret', async () => {
    const token = await signSession('ses_1', 'secret')
    expect(await verifySessionToken(token, 'secret')).toBe('ses_1')
    expect(await verifySessionToken(token, 'other')).toBeNull()
    expect(await verifySessionToken(`ses_2.${token.split('.')[1]}`, 'secret')).toBeNull()
  })
})
