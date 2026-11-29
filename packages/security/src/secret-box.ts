/**
 * secret-box: AES-GCM encryption for credentials at rest (Slack tokens, MCP
 * headers and OAuth tokens).
 *
 * The key is SHA-256 of a shared secret. `decryptSecret` tries every key in
 * order, which is what makes rotation survivable: put the new key first, keep
 * the old one second until everything has been re-sealed, then drop it.
 *
 * WebCrypto only, so it runs unchanged on Workers and in Bun tests.
 */

export interface SealedSecret {
  ciphertext: string
  iv: string
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function fromBase64Url(value: string): Uint8Array<ArrayBuffer> {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/')
    + '='.repeat((4 - (value.length % 4)) % 4)
  const binary = atob(padded)
  const bytes = new Uint8Array(new ArrayBuffer(binary.length))
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

async function importAesKey(secret: string): Promise<CryptoKey> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret))
  return crypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'])
}

function usable(keys: Array<string | undefined>): string[] {
  return keys.filter((value): value is string => Boolean(value?.trim()))
}

/** The first key encrypts. */
export async function encryptSecret(plaintext: string, keys: Array<string | undefined>): Promise<SealedSecret> {
  const [secret] = usable(keys)
  if (!secret) throw new Error('SECRET_KEY is not set')
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    await importAesKey(secret),
    new TextEncoder().encode(plaintext),
  )
  return { ciphertext: toBase64Url(new Uint8Array(encrypted)), iv: toBase64Url(iv) }
}

/** Returns undefined rather than throwing; callers treat it as "no credential". */
export async function decryptSecret(
  ciphertext: string | null | undefined,
  iv: string | null | undefined,
  keys: Array<string | undefined>,
): Promise<string | undefined> {
  if (!ciphertext || !iv) return undefined
  for (const secret of usable(keys)) {
    try {
      const decrypted = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: fromBase64Url(iv) },
        await importAesKey(secret),
        fromBase64Url(ciphertext),
      )
      return new TextDecoder().decode(decrypted)
    } catch {
      // try the next key: this is the rotation path, not an error
    }
  }
  return undefined
}

export async function encryptJson(value: unknown, keys: Array<string | undefined>): Promise<SealedSecret> {
  return encryptSecret(JSON.stringify(value), keys)
}

export async function decryptJson<T>(
  ciphertext: string | null | undefined,
  iv: string | null | undefined,
  keys: Array<string | undefined>,
): Promise<T | undefined> {
  const raw = await decryptSecret(ciphertext, iv, keys)
  if (!raw) return undefined
  try {
    return JSON.parse(raw) as T
  } catch {
    return undefined
  }
}
