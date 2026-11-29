import type { FactProvenance, FactStatus, MemoryFact, MemoryFile } from '../shared/types.ts'
import { newId } from '../lib/ids.ts'
import { factHash } from '../memory/trust.ts'

interface FactRow {
  id: string
  content: string
  source: string
  provenance_json: string
  status: FactStatus
  created_at: number
  reviewed_by: string | null
  reviewed_at: number | null
}

function toFact(row: FactRow): MemoryFact {
  let provenance: FactProvenance = {}
  try {
    provenance = JSON.parse(row.provenance_json)
  } catch {}
  return {
    id: row.id,
    content: row.content,
    source: row.source,
    provenance,
    status: row.status,
    createdAt: row.created_at,
    reviewedBy: row.reviewed_by,
    reviewedAt: row.reviewed_at,
  }
}

export async function listFacts(db: D1Database, agentId: string, status?: FactStatus): Promise<MemoryFact[]> {
  const rows = status
    ? await db.prepare('SELECT * FROM memory_facts WHERE agent_id = ? AND status = ? ORDER BY created_at ASC').bind(agentId, status).all<FactRow>()
    : await db.prepare('SELECT * FROM memory_facts WHERE agent_id = ? ORDER BY created_at DESC LIMIT 500').bind(agentId).all<FactRow>()
  return (rows.results ?? []).map(toFact)
}

/**
 * Insert a fact, or return the decision already recorded for the same text.
 * A repeated fact never overwrites a human's rejection.
 */
export async function upsertFact(
  db: D1Database,
  agentId: string,
  fact: { content: string; source: string; provenance: FactProvenance; status: FactStatus },
): Promise<{ id: string; status: FactStatus; existing: boolean }> {
  const hash = factHash(fact.content)
  const id = newId('fact')
  await db
    .prepare(
      `INSERT INTO memory_facts (id, agent_id, content, content_hash, source, provenance_json, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (agent_id, content_hash) DO NOTHING`,
    )
    .bind(id, agentId, fact.content.trim(), hash, fact.source, JSON.stringify(fact.provenance), fact.status, Date.now())
    .run()
  const winner = await db
    .prepare('SELECT id, status FROM memory_facts WHERE agent_id = ? AND content_hash = ?')
    .bind(agentId, hash)
    .first<{ id: string; status: FactStatus }>()
  return { id: winner?.id ?? id, status: winner?.status ?? fact.status, existing: winner?.id !== id }
}

export async function reviewFact(
  db: D1Database,
  agentId: string,
  id: string,
  decision: { status: 'approved' | 'rejected'; content?: string; reviewer: string },
): Promise<boolean> {
  const content = decision.content?.trim()
  const result = content
    ? await db
        .prepare('UPDATE memory_facts SET status = ?, content = ?, content_hash = ?, reviewed_by = ?, reviewed_at = ? WHERE id = ? AND agent_id = ?')
        .bind(decision.status, content, factHash(content), decision.reviewer, Date.now(), id, agentId)
        .run()
    : await db
        .prepare('UPDATE memory_facts SET status = ?, reviewed_by = ?, reviewed_at = ? WHERE id = ? AND agent_id = ?')
        .bind(decision.status, decision.reviewer, Date.now(), id, agentId)
        .run()
  return (result.meta.changes ?? 0) > 0
}

export async function deleteFact(db: D1Database, agentId: string, id: string): Promise<void> {
  await db.prepare('DELETE FROM memory_facts WHERE id = ? AND agent_id = ?').bind(id, agentId).run()
}

export async function countProposed(db: D1Database, agentId: string): Promise<number> {
  const row = await db
    .prepare("SELECT COUNT(*) AS n FROM memory_facts WHERE agent_id = ? AND status = 'proposed'")
    .bind(agentId)
    .first<{ n: number }>()
  return row?.n ?? 0
}

/** MEMORY.md is assembled from approved facts, oldest first, so the tail is the newest. */
export function assembleMemory(facts: Pick<MemoryFact, 'content' | 'createdAt'>[]): string {
  return facts.map((fact) => `- ${fact.content.replace(/\n+/g, ' ')}`).join('\n')
}

export async function listFiles(db: D1Database, agentId: string): Promise<MemoryFile[]> {
  const rows = await db
    .prepare('SELECT path, content, updated_at, updated_by FROM memory_files WHERE agent_id = ? ORDER BY path')
    .bind(agentId)
    .all<{ path: string; content: string; updated_at: number; updated_by: string | null }>()
  return (rows.results ?? []).map((row) => ({ path: row.path, content: row.content, updatedAt: row.updated_at, updatedBy: row.updated_by }))
}

export async function getFile(db: D1Database, agentId: string, path: string): Promise<string | null> {
  const row = await db.prepare('SELECT content FROM memory_files WHERE agent_id = ? AND path = ?').bind(agentId, path).first<{ content: string }>()
  return row?.content ?? null
}

export async function putFile(db: D1Database, agentId: string, path: string, content: string, updatedBy: string): Promise<void> {
  await db
    .prepare(
      `INSERT INTO memory_files (agent_id, path, content, updated_at, updated_by) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (agent_id, path) DO UPDATE SET content = excluded.content, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
    )
    .bind(agentId, path, content, Date.now(), updatedBy)
    .run()
}

export async function deleteFile(db: D1Database, agentId: string, path: string): Promise<void> {
  await db.prepare('DELETE FROM memory_files WHERE agent_id = ? AND path = ?').bind(agentId, path).run()
}

export interface MemoryHit {
  kind: 'fact' | 'file'
  ref: string
  excerpt: string
}

/** Keyword search over approved facts and files. Semantic search is a v1.1 item (PRD §14). */
export async function searchMemory(db: D1Database, agentId: string, query: string, limit = 12): Promise<MemoryHit[]> {
  const terms = query.toLowerCase().split(/\s+/).filter((t) => t.length > 2).slice(0, 6)
  if (terms.length === 0) return []
  const like = terms.map(() => 'LOWER(content) LIKE ?').join(' OR ')
  const args = terms.map((t) => `%${t}%`)
  const [facts, files] = await Promise.all([
    db.prepare(`SELECT id, content FROM memory_facts WHERE agent_id = ? AND status = 'approved' AND (${like}) ORDER BY created_at DESC LIMIT ?`)
      .bind(agentId, ...args, limit).all<{ id: string; content: string }>(),
    db.prepare(`SELECT path, content FROM memory_files WHERE agent_id = ? AND (${like}) LIMIT ?`)
      .bind(agentId, ...args, limit).all<{ path: string; content: string }>(),
  ])
  const hits: MemoryHit[] = []
  for (const fact of facts.results ?? []) hits.push({ kind: 'fact', ref: fact.id, excerpt: fact.content.slice(0, 400) })
  for (const file of files.results ?? []) {
    const lower = file.content.toLowerCase()
    for (const term of terms) {
      const at = lower.indexOf(term)
      if (at < 0) continue
      const start = Math.max(0, at - 160)
      hits.push({ kind: 'file', ref: file.path, excerpt: `${start > 0 ? '…' : ''}${file.content.slice(start, at + 240)}…` })
      break
    }
  }
  const score = (hit: MemoryHit) => terms.filter((t) => hit.excerpt.toLowerCase().includes(t)).length
  return hits.sort((a, b) => score(b) - score(a)).slice(0, limit)
}
