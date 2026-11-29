import { useEffect, useState } from 'react'
import { Link, useNavigate, useSearch } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Bot, Plus, Hash } from 'lucide-react'
import type { AgentConfig } from '../../src/shared/types.ts'
import { api, isAdmin, queries, relativeTime } from '../lib/api.ts'
import { Badge, Button, Card, EmptyState, ErrorText, Field, Input, Modal, PageHeader, Spinner, cx } from '../components/ui.tsx'

export function AgentsPage() {
  const agents = useQuery(queries.agents())
  const auth = useQuery(queries.auth())
  const search = useSearch({ strict: false }) as { new?: boolean }
  const [creating, setCreating] = useState(false)
  const admin = isAdmin(auth.data?.user)

  useEffect(() => {
    if (search.new && admin) setCreating(true)
  }, [search.new, admin])

  return (
    <div className="mx-auto max-w-5xl px-8 py-8">
      <PageHeader
        title="Agents"
        description="Each agent has its own persona, memory, tools and Slack bot. Agents cost nothing while idle."
        actions={admin && <Button variant="primary" onClick={() => setCreating(true)}><Plus className="size-4" />New agent</Button>}
      />
      {agents.isLoading ? (
        <Spinner />
      ) : agents.data?.length === 0 ? (
        <EmptyState
          icon={<Bot className="size-8" />}
          title="No agents yet"
          description="Start from a persona: an assistant for the whole team, an engineer with its own Linux sandbox, a researcher, and more. You can change everything later."
          action={admin && <Button variant="primary" onClick={() => setCreating(true)}><Plus className="size-4" />Create your first agent</Button>}
        />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {agents.data?.map((agent) => (
            <Link key={agent.id} to="/agents/$agentId/chat" params={{ agentId: agent.id }} className="group">
              <Card className="h-full transition-colors group-hover:border-line-strong">
                <div className="flex items-start gap-3">
                  <div className="grid size-10 shrink-0 place-items-center rounded-xl bg-surface-2 text-xl">{agent.emoji}</div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <h2 className="truncate font-semibold">{agent.name}</h2>
                      {!agent.enabled && <Badge>Off</Badge>}
                    </div>
                    <p className="mt-0.5 line-clamp-2 text-sm text-ink-2">{agent.description || 'No description.'}</p>
                  </div>
                </div>
                <div className="mt-4 flex flex-wrap items-center gap-1.5">
                  <Badge>{agent.model.split('/').slice(-1)[0]}</Badge>
                  {agent.sandbox !== 'none' && <Badge tone="accent">sandbox</Badge>}
                  {agent.slack?.status === 'connected' ? (
                    <Badge tone="ok" dot><Hash className="size-3" />Slack</Badge>
                  ) : null}
                </div>
                <div className="mt-3 text-xs text-ink-3 tabular">
                  {agent.conversations} conversation{agent.conversations === 1 ? '' : 's'} · active {relativeTime(agent.lastActiveAt)}
                </div>
              </Card>
            </Link>
          ))}
        </div>
      )}
      <NewAgentModal open={creating} onClose={() => setCreating(false)} />
    </div>
  )
}

function NewAgentModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const meta = useQuery(queries.meta())
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const [template, setTemplate] = useState('assistant')
  const [name, setName] = useState('')
  const persona = meta.data?.personas.find((p) => p.id === template)

  const create = useMutation({
    mutationFn: () => api<AgentConfig>('/api/agents', { body: { template, name: name.trim() || persona?.name } }),
    onSuccess: async (agent) => {
      await queryClient.invalidateQueries({ queryKey: ['agents'] })
      onClose()
      setName('')
      navigate({ to: '/agents/$agentId/chat', params: { agentId: agent.id } })
    },
  })

  const sandboxUnavailable = persona?.sandbox === 'cloudflare' && !meta.data?.sandboxes.cloudflare

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="New agent"
      wide
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={create.isPending} onClick={() => create.mutate()}>Create agent</Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        <div>
          <div className="mb-2 text-sm font-medium">Start from a persona</div>
          <div className="grid gap-2 sm:grid-cols-2">
            {meta.data?.personas.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => setTemplate(p.id)}
                className={cx(
                  'flex items-start gap-3 rounded-lg border p-3 text-left transition-colors',
                  template === p.id ? 'border-accent bg-accent-soft' : 'border-line hover:border-line-strong',
                )}
              >
                <span className="text-xl leading-none">{p.emoji}</span>
                <span className="min-w-0">
                  <span className="block text-sm font-medium">{p.name}</span>
                  <span className="block text-xs text-ink-2">{p.description}</span>
                </span>
              </button>
            ))}
          </div>
        </div>
        <Field label="Name" hint="How the agent introduces itself, and its name in Slack. The id is derived from it.">
          <Input placeholder={persona?.name} value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        {sandboxUnavailable && (
          <p className="rounded-md bg-warn-soft px-3 py-2 text-sm text-warn">
            This persona uses a Cloudflare sandbox, which is not configured on this deployment. It will be created without one; see the README to enable it.
          </p>
        )}
        <p className="text-xs text-ink-3">
          Model: <span className="font-mono">{meta.data?.defaultModel}</span>. Runs on Workers AI with no API key. Change it in Settings.
        </p>
        <ErrorText error={create.error} />
      </div>
    </Modal>
  )
}
