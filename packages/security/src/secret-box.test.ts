import { describe, expect, test } from 'bun:test'
import { decryptJson, decryptSecret, encryptJson, encryptSecret } from './secret-box.ts'

describe('secret-box', () => {
  test('round-trips a secret', async () => {
    const sealed = await encryptSecret('xoxb-123', ['key-a'])
    expect(sealed.ciphertext).not.toContain('xoxb')
    expect(await decryptSecret(sealed.ciphertext, sealed.iv, ['key-a'])).toBe('xoxb-123')
  })

  test('decrypts with a rotated key list', async () => {
    const sealed = await encryptSecret('value', ['old'])
    expect(await decryptSecret(sealed.ciphertext, sealed.iv, ['new', 'old'])).toBe('value')
  })

  test('returns undefined for the wrong key', async () => {
    const sealed = await encryptSecret('value', ['a'])
    expect(await decryptSecret(sealed.ciphertext, sealed.iv, ['b'])).toBeUndefined()
  })

  test('refuses to encrypt without a key', async () => {
    await expect(encryptSecret('v', [undefined, ''])).rejects.toThrow('SECRET_KEY')
  })

  test('json helpers', async () => {
    const sealed = await encryptJson({ a: 1 }, ['k'])
    expect(await decryptJson<{ a: number }>(sealed.ciphertext, sealed.iv, ['k'])).toEqual({ a: 1 })
  })
})
