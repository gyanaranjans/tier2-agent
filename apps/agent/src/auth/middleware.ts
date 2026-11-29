import type { Context, MiddlewareHandler } from 'hono'
import { getCookie } from 'hono/cookie'
import type { Role, UserRecord } from '../shared/types.ts'
import { getDb, getEnv } from '../env.ts'
import { countUsers, findUserByEmail, getUser, insertUser } from '../db/misc.ts'
import { newId } from '../lib/ids.ts'
import { verifySessionToken } from './crypto.ts'

export const SESSION_COOKIE = 't2a_session'
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000

export type AppVariables = { user: UserRecord }
export type AppContext = Context<{ Variables: AppVariables }>

// ── Cloudflare Access (optional SSO) ────────────────────────────────────────

let jwksCache: { at: number; keys: Array<JsonWebKey & { kid?: string }> } | null = null

async function accessKeys(teamDomain: string) {
  if (jwksCache && Date.now() - jwksCache.at < 10 * 60_000) return jwksCache.keys
  const response = await fetch(`https://${teamDomain}/cdn-cgi/access/certs`)
  if (!response.ok) throw new Error(`Access certs answered ${response.status}`)
  const body = (await response.json()) as { keys: Array<JsonWebKey & { kid?: string }> }
  jwksCache = { at: Date.now(), keys: body.keys }
  return body.keys
}

function decodePart(part: string): any {
  const json = atob(part.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (part.length % 4)) % 4))
  return JSON.parse(json)
}

async function verifyAccessJwt(token: string, teamDomain: string, aud: string): Promise<string | null> {
  const [h, p, s] = token.split('.')
  if (!h || !p || !s) return null
  const header = decodePart(h)
  const payload = decodePart(p)
  const jwk = (await accessKeys(teamDomain)).find((key) => key.kid === header.kid)
  if (!jwk) return null
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify'])
  const signature = Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4)), (c) => c.charCodeAt(0))
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, signature, new TextEncoder().encode(`${h}.${p}`))
  if (!ok) return null
  const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud]
  if (!audiences.includes(aud)) return null
  if (typeof payload.exp === 'number' && payload.exp * 1000 < Date.now()) return null
  return typeof payload.email === 'string' ? payload.email : null
}

export function accessMode(): boolean {
  const env = getEnv()
  return Boolean(env.CF_ACCESS_TEAM_DOMAIN && env.CF_ACCESS_AUD)
}

// ── session resolution ──────────────────────────────────────────────────────

export async function resolveUser(c: Context): Promise<UserRecord | null> {
  const env = getEnv()
  const db = getDb()
  if (accessMode()) {
    const assertion = c.req.header('Cf-Access-Jwt-Assertion')
    if (!assertion) return null
    const email = await verifyAccessJwt(assertion, env.CF_ACCESS_TEAM_DOMAIN!, env.CF_ACCESS_AUD!).catch(() => null)
    if (!email) return null
    const existing = await findUserByEmail(db, email)
    if (existing) return existing
    // First Access user becomes the owner; everyone after joins as a member.
    const role: Role = (await countUsers(db)) === 0 ? 'owner' : 'member'
    const id = newId('usr')
    await insertUser(db, { id, email, name: email.split('@')[0] ?? email, passwordHash: null, role, mustChangePassword: false })
    return getUser(db, id)
  }
  const token = getCookie(c, SESSION_COOKIE)
  if (!token || !env.SECRET_KEY) return null
  const sessionId = await verifySessionToken(token, env.SECRET_KEY)
  if (!sessionId) return null
  const row = await db
    .prepare('SELECT user_id FROM user_sessions WHERE id = ? AND revoked_at IS NULL AND expires_at > ?')
    .bind(sessionId, Date.now())
    .first<{ user_id: string }>()
  return row ? getUser(db, row.user_id) : null
}

/** Session required. Also enforces a same-origin JSON body on state changes (CSRF). */
export const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (c, next) => {
  const method = c.req.method
  if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
    const origin = c.req.header('Origin')
    if (origin && new URL(origin).host !== new URL(c.req.url).host) return c.json({ error: 'Cross-origin request refused.' }, 403)
  }
  const user = await resolveUser(c)
  if (!user) return c.json({ error: 'Sign in required.' }, 401)
  c.set('user', user)
  await next()
}

export function requireRole(...roles: Role[]): MiddlewareHandler<{ Variables: AppVariables }> {
  return async (c, next) => {
    const user = c.get('user')
    if (!user || !roles.includes(user.role)) return c.json({ error: 'You do not have permission to do that.' }, 403)
    await next()
  }
}

export const requireAdmin = requireRole('owner', 'admin')
