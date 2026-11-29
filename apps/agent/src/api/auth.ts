import type { Hono } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import * as v from 'valibot'
import { getDb, getEnv } from '../env.ts'
import { countUsers, findUserByEmail, getWorkspace, insertUser, setSetting, updateUser } from '../db/misc.ts'
import { newId } from '../lib/ids.ts'
import { hashPassword, signSession, timingSafeEqualString, verifyPassword, verifySessionToken } from '../auth/crypto.ts'
import { SESSION_COOKIE, SESSION_TTL_MS, accessMode, requireUser, resolveUser, type AppVariables } from '../auth/middleware.ts'
import { parseBody } from './validate.ts'

const Credentials = v.object({
  email: v.pipe(v.string(), v.trim(), v.email('Enter a valid email address.')),
  password: v.pipe(v.string(), v.minLength(10, 'Use at least 10 characters.'), v.maxLength(200)),
})

async function startSession(c: any, userId: string): Promise<void> {
  const env = getEnv()
  const id = newId('ses')
  const now = Date.now()
  await getDb().prepare('INSERT INTO user_sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').bind(id, userId, now, now + SESSION_TTL_MS).run()
  setCookie(c, SESSION_COOKIE, await signSession(id, env.SECRET_KEY!), {
    httpOnly: true,
    secure: new URL(c.req.url).protocol === 'https:',
    sameSite: 'Lax',
    path: '/',
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
  })
}

export function setupAuthRoutes(app: Hono<{ Variables: AppVariables }>) {
  app.get('/api/auth/state', async (c) => {
    const env = getEnv()
    const db = getDb()
    const [users, workspace, user] = await Promise.all([countUsers(db), getWorkspace(db), resolveUser(c)])
    return c.json({
      configured: Boolean(env.SECRET_KEY),
      needsSetup: users === 0 && !accessMode(),
      accessMode: accessMode(),
      workspace,
      user,
    })
  })

  app.post('/api/auth/setup', async (c) => {
    const env = getEnv()
    const db = getDb()
    if (!env.SECRET_KEY) return c.json({ error: 'SECRET_KEY is not set on the Worker. Run `bun run setup`.' }, 500)
    if ((await countUsers(db)) > 0) return c.json({ error: 'This workspace is already set up. Sign in instead.' }, 409)
    const body = await parseBody(c, v.object({
      ...Credentials.entries,
      name: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(80)),
      workspaceName: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(80)),
      timezone: v.optional(v.string()),
      setupToken: v.string(),
    }))
    if (!body.ok) return body.response
    if (!env.SETUP_TOKEN || !timingSafeEqualString(body.data.setupToken.trim(), env.SETUP_TOKEN)) {
      return c.json({ error: 'That setup token does not match SETUP_TOKEN on the Worker.' }, 403)
    }
    const id = newId('usr')
    await insertUser(db, { id, email: body.data.email, name: body.data.name, passwordHash: await hashPassword(body.data.password), role: 'owner', mustChangePassword: false })
    await setSetting(db, 'workspace_name', body.data.workspaceName)
    if (body.data.timezone) await setSetting(db, 'timezone', body.data.timezone)
    await startSession(c, id)
    return c.json({ ok: true })
  })

  app.post('/api/auth/login', async (c) => {
    if (accessMode()) return c.json({ error: 'Sign-in is handled by Cloudflare Access.' }, 400)
    const body = await parseBody(c, v.object({ email: v.pipe(v.string(), v.trim()), password: v.string() }))
    if (!body.ok) return body.response
    const user = await findUserByEmail(getDb(), body.data.email)
    // Same error and roughly the same work either way, so the response does not reveal which emails exist.
    const ok = await verifyPassword(body.data.password, user?.passwordHash ?? 'pbkdf2$100000$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')
    if (!user || !ok) return c.json({ error: 'Wrong email or password.' }, 401)
    await startSession(c, user.id)
    return c.json({ ok: true, mustChangePassword: user.mustChangePassword })
  })

  app.post('/api/auth/logout', async (c) => {
    const token = getCookie(c, SESSION_COOKIE)
    const env = getEnv()
    if (token && env.SECRET_KEY) {
      const sessionId = await verifySessionToken(token, env.SECRET_KEY)
      if (sessionId) await getDb().prepare('UPDATE user_sessions SET revoked_at = ? WHERE id = ?').bind(Date.now(), sessionId).run()
    }
    deleteCookie(c, SESSION_COOKIE, { path: '/' })
    return c.json({ ok: true })
  })

  app.post('/api/auth/password', requireUser, async (c) => {
    const body = await parseBody(c, v.object({ current: v.optional(v.string()), password: Credentials.entries.password }))
    if (!body.ok) return body.response
    const user = c.get('user')
    const db = getDb()
    const full = await findUserByEmail(db, user.email)
    if (!user.mustChangePassword && !(await verifyPassword(body.data.current ?? '', full?.passwordHash))) {
      return c.json({ error: 'Your current password is wrong.' }, 403)
    }
    await updateUser(db, user.id, { passwordHash: await hashPassword(body.data.password), mustChangePassword: false })
    return c.json({ ok: true })
  })
}
