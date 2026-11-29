import { describe, expect, test } from 'bun:test'
import { chunkForSlack, fromSlackMrkdwn, stripBotMention, stripLongDashes, toSlackMrkdwn } from './format.ts'
import { verifySlackSignature } from './verify.ts'
import { buildSlackManifest } from './manifest.ts'

async function sign(body: string, ts: string, secret: string) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`v0:${ts}:${body}`))
  return `v0=${Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, '0')).join('')}`
}

describe('slack verify', () => {
  test('accepts a valid signature', async () => {
    const ts = String(Math.floor(Date.now() / 1000))
    expect(await verifySlackSignature('{"a":1}', await sign('{"a":1}', ts, 's3cret'), ts, 's3cret')).toBe(true)
  })

  test('rejects a tampered body, wrong secret and stale timestamp', async () => {
    const ts = String(Math.floor(Date.now() / 1000))
    const sig = await sign('{"a":1}', ts, 's3cret')
    expect(await verifySlackSignature('{"a":2}', sig, ts, 's3cret')).toBe(false)
    expect(await verifySlackSignature('{"a":1}', sig, ts, 'other')).toBe(false)
    const old = String(Math.floor(Date.now() / 1000) - 600)
    expect(await verifySlackSignature('{"a":1}', await sign('{"a":1}', old, 's3cret'), old, 's3cret')).toBe(false)
  })
})

describe('slack format', () => {
  test('inbound', () => {
    expect(fromSlackMrkdwn('see <https://x.com|x.com> &amp; <#C1|eng>')).toBe('see x.com & #eng')
    expect(stripBotMention('<@U1> hello <@U2>', 'U1')).toBe('hello <@U2>')
  })

  test('outbound', () => {
    expect(toSlackMrkdwn('**bold** and [link](https://a.b)')).toBe('*bold* and <https://a.b|link>')
    expect(toSlackMrkdwn('## Title\n- one')).toBe('*Title*\n• one')
    expect(toSlackMrkdwn('`a < b` and <@U1>')).toBe('`a < b` and <@U1>')
  })

  test('chunks long text', () => {
    const chunks = chunkForSlack('a'.repeat(5000), 3500)
    expect(chunks.length).toBe(2)
    expect(chunks.join('')).toBe('a'.repeat(5000))
  })

  test('strips long dashes', () => {
    expect(stripLongDashes('fast — really fast, 10–20 items')).toBe('fast, really fast, 10-20 items')
  })

  test('manifest', () => {
    const manifest = buildSlackManifest({ name: 'Ops', description: 'x', eventsUrl: 'https://a.b/channels/slack/ops/events' }) as any
    expect(manifest.settings.event_subscriptions.request_url).toBe('https://a.b/channels/slack/ops/events')
    expect(manifest.oauth_config.scopes.bot).toContain('chat:write')
  })
})
