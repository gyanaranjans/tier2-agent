/**
 * MCP connectors attached to an agent. Ported from Tier2's
 * apps/agent/src/lib/mcp-registry.ts with D1 in place of Postgres.
 *
 * Credentials (custom headers, or an OAuth client + tokens) are one sealed
 * JSON blob per connector. They are opened only inside the Worker, at call
 * time, and never returned by the API.
 */
import {
  McpError,
  McpSession,
  authHeaders,
  buildAuthorizeUrl,
  discoverAuthServer,
  exchangeCode,
  generateCodeVerifier,
  normalizeMcpUrl,
  refreshTokens,
  registerClient,
  tokensExpired,
  validateMcpUrl,
  type AuthServerMetadata,
  type OAuthTokens,
} from '@tier2-agent/mcp'
import { decryptJson, encryptJson } from '@tier2-agent/security'
import type { ConnectorRecord } from '../shared/types.ts'
import { newId, randomToken } from '../lib/ids.ts'

export interface ConnectorCredentials {
  headers?: Record<string, string>
  oauth?: {
    metadata: AuthServerMetadata
    resource: string
    scopes?: string[]
    clientId: string
    clientSecret?: string
    tokens?: OAuthTokens
  }
}

interface ConnectorRow {
  id: string
  agent_id: string
  name: string
  url: string
  auth_type: 'none' | 'headers' | 'oauth'
  ciphertext: string | null
  iv: string | null
  status: string
  last_error: string | null
  created_at: number
}

export const CONNECTOR_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/

export async function listConnectors(db: D1Database, agentId: string): Promise<ConnectorRecord[]> {
  const rows = await db.prepare('SELECT * FROM connectors WHERE agent_id = ? ORDER BY name').bind(agentId).all<ConnectorRow>()
  const tools = await db
    .prepare('SELECT t.connector_id, t.name, t.description FROM connector_tools t JOIN connectors c ON c.id = t.connector_id WHERE c.agent_id = ? ORDER BY t.name')
    .bind(agentId)
    .all<{ connector_id: string; name: string; description: string }>()
  return (rows.results ?? []).map((row) => {
    const own = (tools.results ?? []).filter((t) => t.connector_id === row.id)
    return {
      id: row.id,
      agentId: row.agent_id,
      name: row.name,
      url: row.url,
      authType: row.auth_type,
      status: row.status,
      lastError: row.last_error,
      toolCount: own.length,
      tools: own.map((t) => ({ name: t.name, description: t.description })),
      createdAt: row.created_at,
    }
  })
}

async function getRow(db: D1Database, agentId: string, idOrName: string): Promise<ConnectorRow | null> {
  return db
    .prepare('SELECT * FROM connectors WHERE agent_id = ? AND (id = ? OR name = ?)')
    .bind(agentId, idOrName, idOrName)
    .first<ConnectorRow>()
}

async function saveCredentials(db: D1Database, keys: Array<string | undefined>, id: string, creds: ConnectorCredentials): Promise<void> {
  const sealed = await encryptJson(creds, keys)
  await db.prepare('UPDATE connectors SET ciphertext = ?, iv = ?, updated_at = ? WHERE id = ?').bind(sealed.ciphertext, sealed.iv, Date.now(), id).run()
}

async function setStatus(db: D1Database, id: string, status: string, error: string | null): Promise<void> {
  await db.prepare('UPDATE connectors SET status = ?, last_error = ?, updated_at = ? WHERE id = ?').bind(status, error, Date.now(), id).run()
}

export async function createConnector(
  db: D1Database,
  keys: Array<string | undefined>,
  input: { agentId: string; name: string; url: string; authType: 'none' | 'headers' | 'oauth'; headers?: Record<string, string>; allowLocalhost?: boolean },
): Promise<string> {
  if (!CONNECTOR_NAME_RE.test(input.name)) throw new Error('Name must be lowercase letters, numbers, dashes or underscores.')
  // DEV_ALLOW_LOCAL_URLS lets local development and the e2e test attach a
  // connector on localhost. Never set it on a deployed Worker.
  const check = validateMcpUrl(input.url, { allowLocalhost: input.allowLocalhost })
  if (!check.ok) throw new Error(check.error)
  const id = newId('con')
  const now = Date.now()
  await db
    .prepare('INSERT INTO connectors (id, agent_id, name, url, auth_type, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(id, input.agentId, input.name, normalizeMcpUrl(check.url!), input.authType, input.authType === 'oauth' ? 'needs_auth' : 'pending', now, now)
    .run()
  if (input.authType === 'headers') await saveCredentials(db, keys, id, { headers: input.headers ?? {} })
  return id
}

export async function deleteConnector(db: D1Database, agentId: string, id: string): Promise<void> {
  await db.prepare('DELETE FROM connectors WHERE id = ? AND agent_id = ?').bind(id, agentId).run()
}

/** Headers for one call, refreshing an expired OAuth token first. */
export async function resolveHeaders(db: D1Database, keys: Array<string | undefined>, row: ConnectorRow): Promise<Record<string, string>> {
  if (row.auth_type === 'none') return {}
  const creds = await decryptJson<ConnectorCredentials>(row.ciphertext, row.iv, keys)
  if (!creds) throw new Error(`Connector "${row.name}" has no readable credentials. Reconnect it in the console.`)
  if (row.auth_type === 'headers') return creds.headers ?? {}
  const oauth = creds.oauth
  if (!oauth?.tokens) throw new Error(`Connector "${row.name}" is not authorized yet. Finish OAuth in the console.`)
  if (tokensExpired(oauth.tokens)) {
    if (!oauth.tokens.refresh_token) {
      await setStatus(db, row.id, 'needs_auth', 'Token expired')
      throw new Error(`Connector "${row.name}" needs to be re-authorized in the console.`)
    }
    const fresh = await refreshTokens({
      metadata: oauth.metadata,
      refreshToken: oauth.tokens.refresh_token,
      clientId: oauth.clientId,
      clientSecret: oauth.clientSecret,
      resource: oauth.resource,
    })
    oauth.tokens = { ...fresh, refresh_token: fresh.refresh_token ?? oauth.tokens.refresh_token }
    await saveCredentials(db, keys, row.id, creds)
  }
  return authHeaders(oauth.tokens)
}

export async function openConnectorSession(db: D1Database, keys: Array<string | undefined>, agentId: string, idOrName: string) {
  const row = await getRow(db, agentId, idOrName)
  if (!row) throw new Error(`No connector named "${idOrName}".`)
  const headers = await resolveHeaders(db, keys, row)
  return { row, headers, session: new McpSession({ url: row.url, headers, timeoutMs: 30_000 }) }
}

/** Connect, list tools, and cache them. Used on create, after OAuth, and by "Refresh". */
export async function refreshConnectorTools(db: D1Database, keys: Array<string | undefined>, agentId: string, id: string): Promise<{ ok: boolean; error?: string; tools?: number }> {
  try {
    const { row, session } = await openConnectorSession(db, keys, agentId, id)
    await session.initialize()
    const tools = await session.listTools()
    const statements = [db.prepare('DELETE FROM connector_tools WHERE connector_id = ?').bind(row.id)]
    for (const tool of tools.slice(0, 200)) {
      statements.push(
        db.prepare('INSERT INTO connector_tools (connector_id, name, description, input_schema_json) VALUES (?, ?, ?, ?)')
          .bind(row.id, tool.name, (tool.description ?? '').slice(0, 1000), JSON.stringify(tool.inputSchema ?? {})),
      )
    }
    await db.batch(statements)
    await setStatus(db, row.id, 'connected', null)
    return { ok: true, tools: tools.length }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const needsAuth = error instanceof McpError && error.status === 401
    await setStatus(db, id, needsAuth ? 'needs_auth' : 'error', message.slice(0, 500))
    return { ok: false, error: message }
  }
}

export async function listConnectorTools(db: D1Database, agentId: string, idOrName: string) {
  const row = await getRow(db, agentId, idOrName)
  if (!row) throw new Error(`No connector named "${idOrName}".`)
  const rows = await db
    .prepare('SELECT name, description, input_schema_json FROM connector_tools WHERE connector_id = ? ORDER BY name')
    .bind(row.id)
    .all<{ name: string; description: string; input_schema_json: string }>()
  return (rows.results ?? []).map((t) => ({ name: t.name, description: t.description, inputSchema: JSON.parse(t.input_schema_json || '{}') }))
}

// ── OAuth 2.1 (discovery, dynamic registration, PKCE) ───────────────────────

export async function beginOAuth(
  db: D1Database,
  keys: Array<string | undefined>,
  input: { agentId: string; connectorId: string; redirectUri: string; clientId?: string; clientSecret?: string },
): Promise<string> {
  const row = await getRow(db, input.agentId, input.connectorId)
  if (!row) throw new Error('Connector not found.')
  let wwwAuthenticate: string | null = null
  try {
    const probe = new McpSession({ url: row.url, timeoutMs: 15_000 })
    await probe.initialize()
  } catch (error) {
    if (error instanceof McpError) wwwAuthenticate = error.wwwAuthenticate ?? null
  }
  const discovery = await discoverAuthServer(row.url, wwwAuthenticate)
  const client = input.clientId
    ? { client_id: input.clientId, client_secret: input.clientSecret }
    : await registerClient(discovery.metadata, input.redirectUri, 'tier2-agent')
  const verifier = generateCodeVerifier()
  const state = randomToken(24)
  const creds: ConnectorCredentials = {
    oauth: {
      metadata: discovery.metadata,
      resource: discovery.resource,
      scopes: discovery.scopes,
      clientId: client.client_id,
      clientSecret: client.client_secret,
    },
  }
  await saveCredentials(db, keys, row.id, creds)
  const payload = await encryptJson({ verifier, redirectUri: input.redirectUri, agentId: input.agentId }, keys)
  await db
    .prepare('INSERT INTO oauth_states (state, connector_id, payload_json, created_at) VALUES (?, ?, ?, ?)')
    .bind(state, row.id, JSON.stringify(payload), Date.now())
    .run()
  return buildAuthorizeUrl({
    metadata: discovery.metadata,
    clientId: client.client_id,
    redirectUri: input.redirectUri,
    state,
    codeVerifier: verifier,
    resource: discovery.resource,
    scopes: discovery.scopes,
  })
}

export async function completeOAuth(
  db: D1Database,
  keys: Array<string | undefined>,
  input: { state: string; code: string },
): Promise<{ agentId: string; connectorId: string }> {
  const stateRow = await db.prepare('SELECT * FROM oauth_states WHERE state = ?').bind(input.state).first<{ connector_id: string; payload_json: string; created_at: number }>()
  await db.prepare('DELETE FROM oauth_states WHERE state = ?').bind(input.state).run()
  if (!stateRow || Date.now() - stateRow.created_at > 15 * 60_000) throw new Error('This authorization link expired. Start again from the console.')
  const sealed = JSON.parse(stateRow.payload_json) as { ciphertext: string; iv: string }
  const payload = await decryptJson<{ verifier: string; redirectUri: string; agentId: string }>(sealed.ciphertext, sealed.iv, keys)
  if (!payload) throw new Error('Could not read the authorization state.')
  const row = await getRow(db, payload.agentId, stateRow.connector_id)
  if (!row) throw new Error('Connector not found.')
  const creds = await decryptJson<ConnectorCredentials>(row.ciphertext, row.iv, keys)
  if (!creds?.oauth) throw new Error('OAuth was not started for this connector.')
  creds.oauth.tokens = await exchangeCode({
    metadata: creds.oauth.metadata,
    code: input.code,
    clientId: creds.oauth.clientId,
    clientSecret: creds.oauth.clientSecret,
    redirectUri: payload.redirectUri,
    codeVerifier: payload.verifier,
    resource: creds.oauth.resource,
  })
  await saveCredentials(db, keys, row.id, creds)
  await refreshConnectorTools(db, keys, payload.agentId, row.id)
  return { agentId: payload.agentId, connectorId: row.id }
}

