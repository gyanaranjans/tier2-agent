/**
 * How much memory rides in every prompt. Ported from Tier2's hooks/use-memory.ts,
 * where two compounding bugs were measured (2026-08-27): a bare "hi" cost
 * ~18,000 tokens because each file had a 25k-char cap, and truncation kept the
 * FIRST N characters of an append-ordered file, so the agent read the oldest
 * facts and dropped the newest.
 *
 * Authored files are read top-down and head-capped. MEMORY.md is append-ordered
 * and tail-capped. Everything else is reachable through memory_search.
 */

export const AUTHORED_CAP = 8_000
export const RECENCY_CAP = 6_000

export function capHead(label: string, content: string, cap = AUTHORED_CAP): string {
  if (content.length <= cap) return content
  const kept = content.slice(0, cap)
  return `${kept}\n\n[${kept.length.toLocaleString()} of ${content.length.toLocaleString()} chars of ${label} shown. Use memory_read for the rest.]`
}

export function capTail(label: string, content: string, cap = RECENCY_CAP): string {
  if (content.length <= cap) return content
  const kept = content.slice(-cap)
  const boundary = kept.indexOf('\n')
  const clean = boundary >= 0 ? kept.slice(boundary + 1) : kept
  return `[Showing the most recent ${clean.length.toLocaleString()} of ${content.length.toLocaleString()} chars of ${label}. Older entries are not here; use memory_search to reach them.]\n${clean}`
}
