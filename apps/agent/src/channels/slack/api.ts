/**
 * A thin Slack Web API client over fetch. Every call is made with one agent's
 * own bot token, so an agent can only ever act as itself.
 */
import { getDb, getEnv, secretKeys } from '../../env.ts'
import { getSecret } from '../../db/misc.ts'
import { chunkForSlack, stripLongDashes, toSlackMrkdwn } from './format.ts'

export const THINKING_REACTION = 'hourglass_flowing_sand'

export class SlackApiError extends Error {
  constructor(readonly method: string, readonly code: string) {
    super(`Slack ${method} failed: ${code}`)
  }
}

export async function slackCall<T = any>(token: string, method: string, body: Record<string, unknown> = {}, form = false): Promise<T> {
  const init: RequestInit = form
    ? {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(Object.entries(body).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)])),
      }
    : {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify(body),
      }
  // SLACK_API_URL exists for the local end-to-end test (scripts/mock-services.ts).
  const base = (getEnv().SLACK_API_URL as string | undefined) ?? 'https://slack.com/api'
  const response = await fetch(`${base}/${method}`, init)
  const json = (await response.json().catch(() => ({ ok: false, error: `http_${response.status}` }))) as { ok: boolean; error?: string } & T
  if (!json.ok) throw new SlackApiError(method, json.error ?? 'unknown_error')
  return json
}

export async function botTokenFor(agentId: string): Promise<string> {
  const token = await getSecret(getDb(), secretKeys(), agentId, 'slack_bot_token')
  if (!token) throw new Error('This agent is not connected to Slack.')
  return token
}

/** Post markdown as one or more mrkdwn messages. Returns the first message ts. */
export async function postMessage(token: string, input: { channel: string; text: string; threadTs?: string }): Promise<string | null> {
  let first: string | null = null
  for (const chunk of chunkForSlack(toSlackMrkdwn(stripLongDashes(input.text)))) {
    const result = await slackCall<{ ts: string }>(token, 'chat.postMessage', {
      channel: input.channel,
      text: chunk,
      thread_ts: input.threadTs,
      unfurl_links: false,
      unfurl_media: false,
    })
    first ??= result.ts
  }
  return first
}

export async function addReaction(token: string, channel: string, ts: string, name: string): Promise<void> {
  await slackCall(token, 'reactions.add', { channel, timestamp: ts, name }).catch((error) => {
    if (!(error instanceof SlackApiError && error.code === 'already_reacted')) throw error
  })
}

export async function removeReaction(token: string, channel: string, ts: string, name: string): Promise<void> {
  await slackCall(token, 'reactions.remove', { channel, timestamp: ts, name }).catch(() => {})
}

export async function setAssistantStatus(token: string, channel: string, threadTs: string, status: string): Promise<void> {
  await slackCall(token, 'assistant.threads.setStatus', { channel_id: channel, thread_ts: threadTs, status }).catch(() => {})
}

export async function authTest(token: string): Promise<{ team_id: string; team: string; user_id: string; bot_id?: string }> {
  return slackCall(token, 'auth.test')
}

export async function userName(token: string, userId: string): Promise<string> {
  try {
    const result = await slackCall<{ user: { real_name?: string; name?: string; profile?: { display_name?: string } } }>(token, 'users.info', { user: userId }, true)
    return result.user.profile?.display_name || result.user.real_name || result.user.name || userId
  } catch {
    return userId
  }
}

/** Upload text or bytes as a file into a channel or thread (files.getUploadURLExternal flow). */
export async function uploadFile(
  token: string,
  input: { channel: string; threadTs?: string; filename: string; bytes: Uint8Array; title?: string; comment?: string },
): Promise<void> {
  const { upload_url, file_id } = await slackCall<{ upload_url: string; file_id: string }>(
    token,
    'files.getUploadURLExternal',
    { filename: input.filename, length: input.bytes.byteLength },
    true,
  )
  const put = await fetch(upload_url, { method: 'POST', body: input.bytes })
  if (!put.ok) throw new Error(`Slack upload failed with ${put.status}`)
  await slackCall(token, 'files.completeUploadExternal', {
    files: [{ id: file_id, title: input.title ?? input.filename }],
    channel_id: input.channel,
    thread_ts: input.threadTs,
    initial_comment: input.comment ? toSlackMrkdwn(stripLongDashes(input.comment)) : undefined,
  })
}

/** Download a private Slack file with the bot token. Capped, because it lands in model context. */
export async function downloadFile(token: string, url: string, maxBytes = 5 * 1024 * 1024): Promise<{ bytes: Uint8Array; mimeType: string } | null> {
  const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` } })
  if (!response.ok) return null
  const length = Number(response.headers.get('content-length') ?? 0)
  if (length > maxBytes) return null
  const bytes = new Uint8Array(await response.arrayBuffer())
  if (bytes.byteLength > maxBytes) return null
  return { bytes, mimeType: response.headers.get('content-type') ?? 'application/octet-stream' }
}

export function toBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(binary)
}
