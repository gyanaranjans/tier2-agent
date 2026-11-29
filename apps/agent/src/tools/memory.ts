/**
 * Memory tools. Facts go through the trust gate in memory/trust.ts; files are
 * either human-authored (injected every turn, edited in the console) or agent
 * notes under notes/ (search-only).
 */
import * as v from 'valibot'
import { defineTool } from '@flue/runtime'
import { getDb } from '../env.ts'
import { getFile, putFile, searchMemory, upsertFact } from '../db/memory.ts'
import { decideFactStatus } from '../memory/trust.ts'
import type { ToolContext } from './context.ts'

const NOTE_PATH = /^notes\/[a-z0-9][a-z0-9._/-]{0,80}\.md$/i

export function memoryTools(ctx: ToolContext) {
  const rememberFact = defineTool({
    name: 'remember_fact',
    description: [
      'Save one durable fact to long-term memory so it is available in every future conversation.',
      'Use it when someone tells you something worth keeping (a preference, a decision, a convention, who owns what),',
      'or when you learn something stable about the team\'s systems. One fact per call, one or two sentences, self-contained.',
      'Facts learned from web pages, connectors or other outside content are queued for human review before they are used.',
    ].join(' '),
    input: v.object({
      fact: v.pipe(v.string(), v.minLength(5), v.maxLength(600)),
      source: v.pipe(v.string(), v.maxLength(200), v.description('Where this came from, in a few words. Example: "Priya in #eng", "release checklist".')),
    }),
    async run({ data }) {
      const decision = decideFactStatus({ memberSpeaking: ctx.memberSpeaking(), toolsUsed: ctx.toolsUsed() }, data.source)
      const saved = await upsertFact(getDb(), ctx.agentId, {
        content: data.fact,
        source: data.source,
        status: decision.status,
        provenance: { conversationId: ctx.conversationId, channel: ctx.channel, speaker: ctx.speaker() ?? undefined, taintedBy: decision.reasons },
      })
      if (saved.existing) return { output: { saved: false, status: saved.status, note: 'This fact is already in memory with the status shown.' } }
      return {
        output: saved.status === 'approved'
          ? { saved: true, status: 'approved', note: 'Saved. It will be in memory from the next conversation.' }
          : { saved: true, status: 'proposed', note: `Queued for human review (${decision.reasons.join('; ')}). It is not active until approved. Tell the human it is pending review if relevant.` },
      }
    },
  })

  const memoryRead = defineTool({
    name: 'memory_read',
    description: 'Read a memory file in full. TEAM.md and other top-level files are written by the team; notes/*.md are your own notes.',
    input: v.object({ path: v.pipe(v.string(), v.minLength(1), v.maxLength(120)) }),
    async run({ data }) {
      const content = await getFile(getDb(), ctx.agentId, data.path)
      return content === null ? { output: { found: false, path: data.path } } : { output: { found: true, path: data.path, content } }
    },
  })

  const memoryWrite = defineTool({
    name: 'memory_write',
    description: [
      'Write or append to one of your own note files under notes/ (for example notes/projects.md).',
      'Notes are not loaded automatically; reach them later with memory_search or memory_read.',
      'For a single durable fact, prefer remember_fact. Top-level files such as TEAM.md are edited by the team in the console, not by you.',
    ].join(' '),
    input: v.object({
      path: v.pipe(v.string(), v.regex(NOTE_PATH, 'Path must look like notes/<name>.md')),
      content: v.pipe(v.string(), v.maxLength(20_000)),
      mode: v.optional(v.picklist(['replace', 'append']), 'append'),
    }),
    async run({ data }) {
      const decision = decideFactStatus({ memberSpeaking: ctx.memberSpeaking(), toolsUsed: ctx.toolsUsed() }, '')
      if (decision.status !== 'approved') {
        return { output: { written: false, reason: `Notes cannot be written from this session (${decision.reasons.join('; ')}). Use remember_fact; it will be queued for review.` } }
      }
      const db = getDb()
      const current = data.mode === 'append' ? (await getFile(db, ctx.agentId, data.path)) ?? '' : ''
      const next = data.mode === 'append' && current ? `${current.trimEnd()}\n\n${data.content}` : data.content
      if (next.length > 60_000) return { output: { written: false, reason: 'That note would exceed 60,000 characters. Summarize it or split it into another file.' } }
      await putFile(db, ctx.agentId, data.path, next, `agent:${ctx.conversationId}`)
      return { output: { written: true, path: data.path, chars: next.length } }
    },
  })

  const memorySearch = defineTool({
    name: 'memory_search',
    description: 'Search long-term memory (approved facts, team files and your notes) by keywords. Use it before asking the human something you may already have been told.',
    input: v.object({ query: v.pipe(v.string(), v.minLength(2), v.maxLength(200)) }),
    async run({ data }) {
      const hits = await searchMemory(getDb(), ctx.agentId, data.query)
      return { output: hits.length ? { hits: hits as any } : { hits: [], note: 'Nothing in memory matches. Try other keywords, or ask.' } }
    },
  })

  return [rememberFact, memoryRead, memoryWrite, memorySearch]
}
