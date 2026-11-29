import { useState } from 'react'
import { useParams, useSearch } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Plug, Plus, RefreshCw, Trash2, X } from 'lucide-react'
import type { ConnectorRecord } from '../../src/shared/types.ts'
import { api, isAdmin, queries } from '../lib/api.ts'
import { Badge, Button, Card, CardHeader, EmptyState, ErrorText, Field, Input, Modal, Spinner, Tabs } from '../components/ui.tsx'

const STATUS_TONE: Record<string, 'ok' | 'warn' | 'danger' | 'neutral'> = { connected: 'ok', needs_auth: 'warn', error: 'danger', pending: 'neutral' }

export function AgentConnectorsPage() {
  const { agentId } = useParams({ strict: false }) as { agentId: string }
  const search = useSearch({ strict: false }) as { connected?: string }
  const connectors = useQuery(queries.connectors(agentId))
  const agent = useQuery(queries.agent(agentId))
  const auth = useQuery(queries.auth())
  const admin = isAdmin(auth.data?.user)
  const [adding, setAdding] = useState(false)
  const mcpOff = agent.data && !agent.data.tools.includes('mcp')

  return (
    <div className="flex flex-col gap-5">
      {search.connected && <p className="rounded-md bg-ok-soft px-3 py-2 text-sm text-ok">Connected. The agent can use it from its next message.</p>}
      {mcpOff && (connectors.data?.length ?? 0) > 0 && (
        <p className="rounded-md bg-warn-soft px-3 py-2 text-sm text-warn">The Connectors tool group is off in Settings, so the agent cannot use these yet.</p>
      )}
      <Card>
        <CardHeader
          title="Connectors"
          description="Remote MCP servers this agent can call: Linear, Notion, GitHub, Sentry, your own APIs. The agent sees one line per server and asks for tool details only when it needs them. Credentials are encrypted and never enter the sandbox."
          actions={admin && <Button variant="primary" onClick={() => setAdding(true)}><Plus className="size-4" />Add connector</Button>}
        />
        {connectors.isLoading ? (
          <Spinner />
        ) : connectors.data?.length === 0 ? (
          <EmptyState icon={<Plug className="size-7" />} title="No connectors" description="Add an MCP server by URL. OAuth servers (like Linear and Notion) sign in with a click; others take a header such as Authorization." />
        ) : (
          <ul className="flex flex-col gap-3">{connectors.data?.map((c) => <ConnectorRow key={c.id} agentId={agentId} connector={c} admin={admin} />)}</ul>
        )}
      </Card>
      {adding && <AddConnector agentId={agentId} onClose={() => setAdding(false)} />}
    </div>
  )
}

function ConnectorRow({ agentId, connector, admin }: { agentId: string; connector: ConnectorRecord; admin: boolean }) {
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ['connectors', agentId] })
  const refresh = useMutation({ mutationFn: () => api(`/api/agents/${agentId}/connectors/${connector.id}/refresh`, { body: {} }), onSuccess: invalidate })
  const remove = useMutation({ mutationFn: () => api(`/api/agents/${agentId}/connectors/${connector.id}`, { method: 'DELETE' }), onSuccess: invalidate })
  const reauth = useMutation({
    mutationFn: () => api<{ authorizeUrl: string }>(`/api/agents/${agentId}/connectors/${connector.id}/oauth`, { body: {} }),
    onSuccess: ({ authorizeUrl }) => { location.href = authorizeUrl },
  })
  return (
    <li className="rounded-lg border border-line p-3.5">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="font-mono text-sm font-medium">{connector.name}</span>
            <Badge tone={STATUS_TONE[connector.status] ?? 'neutral'} dot>{connector.status.replace('_', ' ')}</Badge>
            <Badge>{connector.authType}</Badge>
          </div>
          <div className="mt-0.5 truncate font-mono text-[12px] text-ink-3">{connector.url}</div>
          {connector.lastError && <div className="mt-1 text-xs text-danger">{connector.lastError}</div>}
          <button type="button" onClick={() => setOpen(!open)} className="mt-1.5 text-xs text-accent-text hover:underline">
            {connector.toolCount} tool{connector.toolCount === 1 ? '' : 's'}{connector.toolCount ? (open ? ', hide' : ', show') : ''}
          </button>
        </div>
        {admin && (
          <div className="flex shrink-0 gap-1.5">
            {connector.authType === 'oauth' && connector.status !== 'connected' && (
              <Button size="sm" variant="primary" loading={reauth.isPending} onClick={() => reauth.mutate()}>Authorize</Button>
            )}
            <Button size="sm" loading={refresh.isPending} onClick={() => refresh.mutate()} aria-label="Refresh tools"><RefreshCw className="size-3.5" /></Button>
            <Button size="sm" variant="danger" loading={remove.isPending} onClick={() => confirm(`Remove ${connector.name}?`) && remove.mutate()} aria-label="Remove"><Trash2 className="size-3.5" /></Button>
          </div>
        )}
      </div>
      {open && connector.tools.length > 0 && (
        <ul className="mt-3 grid gap-1.5 border-t border-line pt-3 sm:grid-cols-2">
          {connector.tools.map((tool) => (
            <li key={tool.name} className="min-w-0">
              <div className="truncate font-mono text-[12px] text-ink">{tool.name}</div>
              <div className="line-clamp-2 text-xs text-ink-3">{tool.description}</div>
            </li>
          ))}
        </ul>
      )}
      <ErrorText error={refresh.error ?? remove.error ?? reauth.error} />
    </li>
  )
}

function AddConnector({ agentId, onClose }: { agentId: string; onClose: () => void }) {
  const queryClient = useQueryClient()
  const [authType, setAuthType] = useState<'oauth' | 'headers' | 'none'>('oauth')
  const [name, setName] = useState('')
  const [url, setUrl] = useState('')
  const [headers, setHeaders] = useState([{ key: 'Authorization', value: 'Bearer ' }])
  const create = useMutation({
    mutationFn: () =>
      api<{ id: string; authorizeUrl?: string; ok?: boolean; error?: string }>(`/api/agents/${agentId}/connectors`, {
        body: { name: name.trim(), url: url.trim(), authType, headers: authType === 'headers' ? headers.filter((h) => h.key.trim()) : undefined },
      }),
    onSuccess: async (result) => {
      if (result.authorizeUrl) {
        location.href = result.authorizeUrl
        return
      }
      await queryClient.invalidateQueries({ queryKey: ['connectors', agentId] })
      onClose()
    },
  })

  return (
    <Modal
      open
      onClose={onClose}
      title="Add connector"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={create.isPending} onClick={() => create.mutate()}>{authType === 'oauth' ? 'Continue to sign in' : 'Connect'}</Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Field label="Name" hint="Short and lowercase; the agent refers to it by this, for example linear.">
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="linear" className="font-mono" />
        </Field>
        <Field label="Server URL" hint="The remote MCP endpoint (streamable HTTP). Must be https and a public host.">
          <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://mcp.linear.app/mcp" className="font-mono text-[13px]" />
        </Field>
        <div>
          <div className="mb-1.5 text-sm font-medium">Authentication</div>
          <Tabs value={authType} onChange={setAuthType} items={[{ id: 'oauth', label: 'OAuth' }, { id: 'headers', label: 'Headers' }, { id: 'none', label: 'None' }]} />
        </div>
        {authType === 'headers' && (
          <div className="flex flex-col gap-2">
            {headers.map((header, i) => (
              <div key={i} className="flex gap-2">
                <Input value={header.key} placeholder="Header" onChange={(e) => setHeaders(headers.map((h, j) => (j === i ? { ...h, key: e.target.value } : h)))} className="w-40 font-mono text-[12px]" />
                <Input value={header.value} type="password" placeholder="Value" onChange={(e) => setHeaders(headers.map((h, j) => (j === i ? { ...h, value: e.target.value } : h)))} className="font-mono text-[12px]" />
                <Button size="sm" variant="ghost" onClick={() => setHeaders(headers.filter((_, j) => j !== i))} aria-label="Remove header"><X className="size-3.5" /></Button>
              </div>
            ))}
            <Button size="sm" variant="ghost" className="self-start" onClick={() => setHeaders([...headers, { key: '', value: '' }])}><Plus className="size-3.5" />Add header</Button>
          </div>
        )}
        {authType === 'oauth' && <p className="text-xs text-ink-3">You will be sent to the provider to approve access, then back here.</p>}
        <ErrorText error={create.error} />
      </div>
    </Modal>
  )
}
