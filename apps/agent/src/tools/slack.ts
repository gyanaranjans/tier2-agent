/**
 * Slack actions, mounted only on Slack conversations (and schedules that post
 * to Slack). Every call uses this agent's own bot token. The default target is
 * the conversation's own channel and thread, bound in code, never chosen by
 * the model unless it names another channel explicitly.
 */
import * as v from 'valibot'
import { defineTool } from '@flue/runtime'
import { guardUntrusted, redactText } from '@tier2-agent/security'
import { addReaction, botTokenFor, postMessage, slackCall, uploadFile } from '../channels/slack/api.ts'
import { fromSlackMrkdwn } from '../channels/slack/format.ts'
import type { ToolContext } from './context.ts'

export function slackTools(ctx: ToolContext, opts: { hasSandbox: boolean; currentMessageTs: () => string | null }) {
  const target = ctx.slackTarget

  const reply = defineTool({
    name: 'reply',
    description: [
      'Send a message to the people in this Slack conversation. Your plain text output is NOT visible in Slack:',
      'only what you send with this tool reaches them. Write normal Markdown; it is converted for Slack.',
      'For a progress update on long work, send it with final: false and keep working.',
      'For your answer, send it with final: true (the default) once, at the end.',
      'Pass channel only to post somewhere other than this conversation.',
    ].join(' '),
    input: v.object({
      text: v.pipe(v.string(), v.minLength(1), v.maxLength(30_000)),
      final: v.optional(v.boolean(), true),
      channel: v.optional(v.pipe(v.string(), v.description('Another channel id. Omit to reply in this conversation.'))),
    }),
    async run({ data }) {
      const channel = data.channel ?? target?.channel
      if (!channel) return { output: { ok: false, error: 'No Slack destination for this conversation. Pass a channel id.' } }
      const token = await botTokenFor(ctx.agentId)
      const ts = await postMessage(token, { channel, text: data.text, threadTs: data.channel ? undefined : target?.threadTs })
      if (!data.channel) {
        if (data.final) ctx.onHandover(data.text)
        else ctx.onStatus(data.text)
      }
      return { output: { ok: true, ts, final: data.final } }
    },
  })

  const history = defineTool({
    name: 'slack_read_history',
    description: 'Read recent messages from this Slack conversation (or another channel by id) to catch up on context you were not mentioned in.',
    input: v.object({
      channel: v.optional(v.string()),
      limit: v.optional(v.pipe(v.number(), v.minValue(1), v.maxValue(100)), 30),
    }),
    async run({ data }) {
      const channel = data.channel ?? target?.channel
      if (!channel) return { output: { ok: false, error: 'No Slack channel for this conversation.' } }
      const token = await botTokenFor(ctx.agentId)
      const inThread = !data.channel && target?.threadTs
      const result = inThread
        ? await slackCall<{ messages: any[] }>(token, 'conversations.replies', { channel, ts: target!.threadTs, limit: data.limit }, true)
        : await slackCall<{ messages: any[] }>(token, 'conversations.history', { channel, limit: data.limit }, true)
      const messages = (result.messages ?? [])
        .map((m) => ({
          ts: m.ts as string,
          user: (m.user ?? m.bot_id ?? 'unknown') as string,
          text: fromSlackMrkdwn(String(m.text ?? '')).slice(0, 2000),
          files: (m.files ?? []).map((f: any) => f.name).filter(Boolean),
        }))
        .sort((a, b) => Number(a.ts) - Number(b.ts))
      const text = messages.map((m) => `[${m.ts}] <@${m.user}>: ${m.text}${m.files.length ? ` (files: ${m.files.join(', ')})` : ''}`).join('\n')
      // Another channel is other people's words: fence it like any outside content.
      const body = data.channel ? guardUntrusted(redactText(text), `slack:${channel}`).text : redactText(text)
      return { output: { ok: true, channel, count: messages.length, messages: body } }
    },
  })

  const react = defineTool({
    name: 'slack_react',
    description: 'Add an emoji reaction to a message, by default the one you are answering. Use the emoji name without colons, e.g. "white_check_mark".',
    input: v.object({ emoji: v.pipe(v.string(), v.regex(/^[a-z0-9_+-]+$/)), ts: v.optional(v.string()) }),
    async run({ data }) {
      const ts = data.ts ?? opts.currentMessageTs()
      if (!target || !ts) return { output: { ok: false, error: 'No message to react to.' } }
      await addReaction(await botTokenFor(ctx.agentId), target.channel, ts, data.emoji)
      return { output: { ok: true } }
    },
  })

  const upload = defineTool({
    name: 'slack_upload_file',
    description: opts.hasSandbox
      ? 'Upload a file into this Slack conversation, either from a path in your sandbox or from text content you provide. Counts as handing over a deliverable.'
      : 'Upload a text file (a report, CSV, code) into this Slack conversation from content you provide. Counts as handing over a deliverable.',
    input: v.object({
      filename: v.pipe(v.string(), v.minLength(1), v.maxLength(120)),
      content: v.optional(v.pipe(v.string(), v.maxLength(1_000_000))),
      sandbox_path: v.optional(v.string()),
      comment: v.optional(v.pipe(v.string(), v.maxLength(4000))),
    }),
    harness: true,
    async run({ data, harness }) {
      if (!target) return { output: { ok: false, error: 'No Slack destination for this conversation.' } }
      let bytes: Uint8Array
      if (data.sandbox_path) {
        if (!opts.hasSandbox) return { output: { ok: false, error: 'You have no sandbox. Pass content instead.' } }
        bytes = await harness.sandbox.readFileBuffer(data.sandbox_path)
      } else if (data.content !== undefined) {
        bytes = new TextEncoder().encode(data.content)
      } else {
        return { output: { ok: false, error: 'Pass content or sandbox_path.' } }
      }
      if (bytes.byteLength > 50 * 1024 * 1024) return { output: { ok: false, error: 'Files over 50 MB cannot be uploaded.' } }
      await uploadFile(await botTokenFor(ctx.agentId), { channel: target.channel, threadTs: target.threadTs, filename: data.filename, bytes, comment: data.comment })
      ctx.onHandover(`uploaded ${data.filename}`)
      return { output: { ok: true, filename: data.filename, bytes: bytes.byteLength } }
    },
  })

  return { reply, extras: [history, react, upload] }
}
