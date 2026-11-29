import { useState } from 'react'
import { useParams } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ExternalLink, KeyRound, Plus, Hash } from 'lucide-react'
import { api, isAdmin, queries, relativeTime } from '../lib/api.ts'
import { Badge, Button, Card, CardHeader, CodeBlock, CopyButton, EmptyState, ErrorText, Field, Input, Mono, Spinner } from '../components/ui.tsx'

export function AgentChannelsPage() {
  const { agentId } = useParams({ strict: false }) as { agentId: string }
  const auth = useQuery(queries.auth())
  const admin = isAdmin(auth.data?.user)
  return (
    <div className="flex flex-col gap-6">
      <SlackCard agentId={agentId} admin={admin} />
      {admin && <ApiCard agentId={agentId} />}
    </div>
  )
}

function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className="grid size-6 shrink-0 place-items-center rounded-full bg-accent-soft text-xs font-semibold text-accent-text">{n}</span>
      <div className="min-w-0 flex-1">
        <div className="text-sm font-medium">{title}</div>
        <div className="mt-1.5 text-sm text-ink-2">{children}</div>
      </div>
    </li>
  )
}

function SlackCard({ agentId, admin }: { agentId: string; admin: boolean }) {
  const queryClient = useQueryClient()
  const slack = useQuery(queries.slack(agentId))
  const [botToken, setBotToken] = useState('')
  const [signingSecret, setSigningSecret] = useState('')
  const [testChannel, setTestChannel] = useState('')
  const [replacing, setReplacing] = useState(false)
  const invalidate = async () => {
    await queryClient.invalidateQueries({ queryKey: ['slack', agentId] })
    await queryClient.invalidateQueries({ queryKey: ['agents'] })
  }
  const connect = useMutation({
    mutationFn: () => api(`/api/agents/${agentId}/slack`, { method: 'PUT', body: { botToken, signingSecret } }),
    onSuccess: async () => { setBotToken(''); setSigningSecret(''); setReplacing(false); await invalidate() },
  })
  const test = useMutation({ mutationFn: () => api(`/api/agents/${agentId}/slack/test`, { body: { channel: testChannel } }) })
  const disconnect = useMutation({ mutationFn: () => api(`/api/agents/${agentId}/slack`, { method: 'DELETE' }), onSuccess: invalidate })

  if (!slack.data) return <Card><Spinner /></Card>
  const s = slack.data
  const manifestJson = JSON.stringify(s.manifest, null, 2)
  const createUrl = `https://api.slack.com/apps?new_app=1&manifest_json=${encodeURIComponent(JSON.stringify(s.manifest))}`
  const connected = s.status === 'connected'

  return (
    <Card>
      <CardHeader
        title={<span className="flex items-center gap-2"><Hash className="size-4" />Slack</span>}
        description="This agent gets its own Slack app, with its own name. People mention it in channels or DM it, and it replies in the thread."
        actions={connected ? <Badge tone="ok" dot>Connected{s.teamName ? ` to ${s.teamName}` : ''}</Badge> : <Badge>Not connected</Badge>}
      />

      {connected && !replacing ? (
        <div className="flex flex-col gap-4">
          <div className="grid gap-3 text-sm sm:grid-cols-3">
            <div><div className="text-xs text-ink-3">Workspace</div>{s.teamName ?? s.teamId}</div>
            <div><div className="text-xs text-ink-3">Bot user</div><Mono>{s.botUserId}</Mono></div>
            <div><div className="text-xs text-ink-3">Last event</div>{relativeTime(s.lastEventAt)}</div>
          </div>
          {admin && (
            <>
              <div className="flex items-end gap-2">
                <Field label="Send a test message" hint="Channel ID, for example C0123ABCD. Invite the app to the channel first.">
                  <Input value={testChannel} onChange={(e) => setTestChannel(e.target.value)} placeholder="C0123ABCD" className="font-mono" />
                </Field>
                <Button loading={test.isPending} onClick={() => test.mutate()} disabled={!testChannel.trim()}>Send</Button>
              </div>
              {test.isSuccess && <p className="text-sm text-ok">Sent. Check the channel.</p>}
              <ErrorText error={test.error ?? disconnect.error} />
              <div className="flex gap-2 border-t border-line pt-4">
                <Button size="sm" onClick={() => setReplacing(true)}>Replace credentials</Button>
                <Button size="sm" variant="danger" loading={disconnect.isPending} onClick={() => confirm('Disconnect Slack? The agent stops answering there.') && disconnect.mutate()}>Disconnect</Button>
              </div>
            </>
          )}
        </div>
      ) : admin ? (
        <ol className="flex flex-col gap-5">
          <Step n={1} title="Create the Slack app from a manifest">
            <p>The manifest already has the right scopes, events and request URL for this agent.</p>
            <div className="mt-2 flex flex-wrap gap-2">
              <a href={createUrl} target="_blank" rel="noreferrer"><Button variant="primary" size="sm">Create app in Slack<ExternalLink className="size-3.5" /></Button></a>
              <CopyButton value={manifestJson} label="Copy manifest" />
            </div>
            <details className="mt-2">
              <summary className="cursor-pointer text-xs text-ink-3">Show manifest</summary>
              <div className="mt-2"><CodeBlock code={manifestJson} /></div>
            </details>
          </Step>
          <Step n={2} title="Install it to your workspace">
            In the app's settings, open <b>Install App</b> and click <b>Install to Workspace</b>. Then copy the <b>Bot User OAuth Token</b> (starts with <Mono>xoxb-</Mono>) and, under <b>Basic Information</b>, the <b>Signing Secret</b>.
          </Step>
          <Step n={3} title="Paste the credentials">
            <div className="flex flex-col gap-3">
              <Field label="Bot token">
                <Input type="password" value={botToken} onChange={(e) => setBotToken(e.target.value)} placeholder="xoxb-..." className="font-mono" autoComplete="off" />
              </Field>
              <Field label="Signing secret">
                <Input type="password" value={signingSecret} onChange={(e) => setSigningSecret(e.target.value)} placeholder="32 hex characters" className="font-mono" autoComplete="off" />
              </Field>
              <ErrorText error={connect.error} />
              <div className="flex gap-2">
                <Button variant="primary" loading={connect.isPending} onClick={() => connect.mutate()} disabled={!botToken || !signingSecret}>Connect</Button>
                {replacing && <Button variant="ghost" onClick={() => setReplacing(false)}>Cancel</Button>}
              </div>
            </div>
          </Step>
          <Step n={4} title="Verify events">
            Slack verifies <Mono>{s.eventsUrl}</Mono> when you save Event Subscriptions. If the manifest's URL was set before you connected, click <b>Retry</b> there now.
            {s.eventsUrl.includes('localhost') || s.eventsUrl.includes('127.0.0.1') ? (
              <p className="mt-1.5 text-warn">This URL is local, so Slack cannot reach it. Deploy first, or use a tunnel such as cloudflared.</p>
            ) : null}
          </Step>
        </ol>
      ) : (
        <p className="text-sm text-ink-2">An admin can connect this agent to Slack.</p>
      )}
    </Card>
  )
}

function ApiCard({ agentId }: { agentId: string }) {
  const queryClient = useQueryClient()
  const keys = useQuery(queries.apiKeys(agentId))
  const meta = useQuery(queries.meta())
  const [name, setName] = useState('')
  const [created, setCreated] = useState<string | null>(null)
  const create = useMutation({
    mutationFn: () => api<{ key: string }>(`/api/agents/${agentId}/api-keys`, { body: { name } }),
    onSuccess: async ({ key }) => { setCreated(key); setName(''); await queryClient.invalidateQueries({ queryKey: ['api-keys', agentId] }) },
  })
  const revoke = useMutation({
    mutationFn: (id: string) => api(`/api/agents/${agentId}/api-keys/${id}`, { method: 'DELETE' }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['api-keys', agentId] }),
  })
  const origin = meta.data?.origin ?? location.origin
  const curl = `curl -X POST ${origin}/api/v1/agents/${agentId}/messages \\
  -H "Authorization: Bearer ${created ?? 't2a_...'}" \\
  -H "Content-Type: application/json" \\
  -d '{"text": "Summarize yesterday in #eng", "conversationId": "daily-1", "wait": true}'`

  return (
    <Card>
      <CardHeader title={<span className="flex items-center gap-2"><KeyRound className="size-4" />HTTP API</span>} description="Call this agent from your own code. A key only reaches this agent. Messages from the API are treated as outside input, so memory they produce is held for review." />
      <form className="mb-4 flex gap-2" onSubmit={(event) => { event.preventDefault(); if (name.trim()) create.mutate() }}>
        <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Key name, for example backend" />
        <Button type="submit" loading={create.isPending}><Plus className="size-4" />Create key</Button>
      </form>
      {created && (
        <div className="mb-4 rounded-lg border border-accent bg-accent-soft p-3">
          <div className="mb-1.5 text-sm font-medium">Copy this key now. It is not shown again.</div>
          <div className="flex items-center gap-2"><Mono className="truncate">{created}</Mono><CopyButton value={created} /></div>
        </div>
      )}
      <ErrorText error={create.error} />
      {keys.data?.length === 0 ? (
        <EmptyState title="No API keys" />
      ) : (
        <ul className="mb-4 divide-y divide-line">
          {keys.data?.map((key) => (
            <li key={key.id} className="flex items-center gap-3 py-2 text-sm">
              <span className="font-medium">{key.name}</span>
              <Mono>{key.prefix}…</Mono>
              <span className="text-xs text-ink-3">used {relativeTime(key.lastUsedAt)}</span>
              <span className="flex-1" />
              {key.revokedAt ? <Badge>Revoked</Badge> : <Button size="sm" variant="danger" onClick={() => revoke.mutate(key.id)}>Revoke</Button>}
            </li>
          ))}
        </ul>
      )}
      <CodeBlock code={curl} />
    </Card>
  )
}
