import { env as workerEnv } from 'cloudflare:workers'

export interface Env {
  DB: D1Database
  AI: unknown
  ASSETS: Fetcher
  Sandbox?: DurableObjectNamespace
  SECRET_KEY?: string
  SECRET_KEY_PREVIOUS?: string
  SETUP_TOKEN?: string
  E2B_API_KEY?: string
  E2B_TEMPLATE?: string
  E2B_DOMAIN?: string
  PARALLEL_API_KEY?: string
  CF_ACCESS_TEAM_DOMAIN?: string
  CF_ACCESS_AUD?: string
  [key: string]: unknown
}

/** The Worker's bindings, reachable from any module (routes, agents, cron). */
export function getEnv(): Env {
  return workerEnv as unknown as Env
}

export function getDb(): D1Database {
  const db = getEnv().DB
  if (!db) throw new Error('D1 binding DB is missing. Run `bun run setup`.')
  return db
}

/** Encryption keys, newest first. See packages/security/src/secret-box.ts. */
export function secretKeys(): Array<string | undefined> {
  const env = getEnv()
  return [env.SECRET_KEY, env.SECRET_KEY_PREVIOUS]
}
