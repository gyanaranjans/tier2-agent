import { useEffect, useState } from 'react'
import { Link, useParams } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Brain, FileText, Plus, ShieldAlert, Trash2 } from 'lucide-react'
import type { MemoryFact } from '../../src/shared/types.ts'
import { api, isAdmin, queries, relativeTime } from '../lib/api.ts'
import { Badge, Button, Card, CardHeader, EmptyState, ErrorText, Input, Spinner, Tabs, Textarea, cx } from '../components/ui.tsx'

type View = 'facts' | 'review' | 'files'

export function AgentMemoryPage() {
  const { agentId } = useParams({ strict: false }) as { agentId: string }
  const memory = useQuery(queries.memory(agentId))
  const [view, setView] = useState<View>('facts')

  useEffect(() => {
    if (memory.data && memory.data.proposed > 0 && view === 'facts' && memory.data.facts.every((f) => f.status !== 'approved')) setView('review')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [memory.data?.proposed])

  if (!memory.data) return <Spinner />
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Tabs
          value={view}
          onChange={setView}
          items={[
            { id: 'facts', label: 'Facts' },
            { id: 'review', label: <span className="flex items-center gap-1.5">Review {memory.data.proposed > 0 && <Badge tone="warn">{memory.data.proposed}</Badge>}</span> },
            { id: 'files', label: 'Files' },
          ]}
        />
        <p className="text-xs text-ink-3">Approved facts and top-level files are in every prompt. Notes are searched on demand.</p>
      </div>
      {view === 'facts' && <FactsView agentId={agentId} facts={memory.data.facts.filter((f) => f.status === 'approved')} />}
      {view === 'review' && <ReviewView agentId={agentId} facts={memory.data.facts.filter((f) => f.status !== 'approved')} />}
      {view === 'files' && <FilesView agentId={agentId} files={memory.data.files} />}
    </div>
  )
}

function useMemoryMutation<T>(agentId: string, fn: (input: T) => Promise<unknown>) {
  const queryClient = useQueryClient()
  return useMutation({ mutationFn: fn, onSuccess: () => queryClient.invalidateQueries({ queryKey: ['memory', agentId] }) })
}

function FactsView({ agentId, facts }: { agentId: string; facts: MemoryFact[] }) {
  const auth = useQuery(queries.auth())
  const admin = isAdmin(auth.data?.user)
  const [content, setContent] = useState('')
  const add = useMemoryMutation(agentId, (text: string) => api(`/api/agents/${agentId}/memory/facts`, { body: { content: text } }))
  const remove = useMemoryMutation(agentId, (id: string) => api(`/api/agents/${agentId}/memory/facts/${id}`, { method: 'DELETE' }))

  return (
    <Card>
      <CardHeader title="What the agent knows" description="One durable fact per row, newest first. The agent adds these with remember_fact; you can too." />
      {admin && (
        <form
          className="mb-4 flex gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            if (content.trim()) add.mutate(content.trim(), { onSuccess: () => setContent('') })
          }}
        >
          <Input placeholder="Deploys freeze on Fridays after 3pm." value={content} onChange={(e) => setContent(e.target.value)} />
          <Button type="submit" loading={add.isPending}><Plus className="size-4" />Add</Button>
        </form>
      )}
      <ErrorText error={add.error} />
      {facts.length === 0 ? (
        <EmptyState icon={<Brain className="size-7" />} title="No facts yet" description="Tell the agent something worth remembering in chat, or add a fact here." />
      ) : (
        <ul className="divide-y divide-line">
          {[...facts].reverse().map((fact) => (
            <li key={fact.id} className="group flex items-start gap-3 py-2.5">
              <div className="min-w-0 flex-1">
                <p className="text-sm text-ink">{fact.content}</p>
                <p className="mt-0.5 text-xs text-ink-3">
                  {fact.source || 'no source'} · {relativeTime(fact.createdAt)}
                  {fact.reviewedBy && ` · reviewed by ${fact.reviewedBy}`}
                </p>
              </div>
              {admin && (
                <button
                  onClick={() => remove.mutate(fact.id)}
                  className="rounded p-1 text-ink-3 opacity-0 transition-opacity hover:bg-surface-2 hover:text-danger group-hover:opacity-100"
                  aria-label="Delete fact"
                >
                  <Trash2 className="size-3.5" />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  )
}

function ReviewRow({ agentId, fact, admin }: { agentId: string; fact: MemoryFact; admin: boolean }) {
  const [editing, setEditing] = useState(false)
  const [content, setContent] = useState(fact.content)
  const review = useMemoryMutation(agentId, (input: { status: 'approved' | 'rejected'; content?: string }) =>
    api(`/api/agents/${agentId}/memory/facts/${fact.id}/review`, { body: input }),
  )
  const rejected = fact.status === 'rejected'
  return (
    <li className={cx('rounded-lg border p-3.5', rejected ? 'border-line opacity-60' : 'border-warn/40 bg-warn-soft/40')}>
      {editing ? (
        <Textarea aria-label="Fact" rows={3} value={content} onChange={(e) => setContent(e.target.value)} />
      ) : (
        <p className="text-sm text-ink">{fact.content}</p>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-3">
        <span>Source: {fact.source || 'none given'}</span>
        {fact.provenance.speaker && <span>From {fact.provenance.speaker}</span>}
        {fact.provenance.conversationId && (
          <Link to="/agents/$agentId/chat" params={{ agentId }} search={{ c: fact.provenance.conversationId }} className="text-accent-text underline">
            Open conversation
          </Link>
        )}
        <span>{relativeTime(fact.createdAt)}</span>
      </div>
      {(fact.provenance.taintedBy ?? []).length > 0 && (
        <div className="mt-1.5 flex items-start gap-1.5 text-xs text-warn">
          <ShieldAlert className="mt-px size-3.5 shrink-0" />
          Held for review: {fact.provenance.taintedBy!.join('; ')}
        </div>
      )}
      {admin && (
        <div className="mt-3 flex gap-2">
          {editing ? (
            <>
              <Button size="sm" variant="primary" loading={review.isPending} onClick={() => review.mutate({ status: 'approved', content })}>Save and approve</Button>
              <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>Cancel</Button>
            </>
          ) : (
            <>
              <Button size="sm" variant="primary" loading={review.isPending} onClick={() => review.mutate({ status: 'approved' })}>Approve</Button>
              <Button size="sm" onClick={() => setEditing(true)}>Edit</Button>
              {!rejected && <Button size="sm" variant="danger" onClick={() => review.mutate({ status: 'rejected' })}>Reject</Button>}
            </>
          )}
        </div>
      )}
    </li>
  )
}

function ReviewView({ agentId, facts }: { agentId: string; facts: MemoryFact[] }) {
  const auth = useQuery(queries.auth())
  const admin = isAdmin(auth.data?.user)
  const proposed = facts.filter((f) => f.status === 'proposed')
  const rejected = facts.filter((f) => f.status === 'rejected')
  return (
    <div className="flex flex-col gap-5">
      <Card>
        <CardHeader
          title="Waiting for review"
          description="Facts the agent learned while it was reading outside content (web pages, connectors, other channels) or from someone outside the team. They are not used until approved."
        />
        {proposed.length === 0 ? (
          <EmptyState icon={<ShieldAlert className="size-7" />} title="Nothing to review" description="Quarantined facts appear here." />
        ) : (
          <ul className="flex flex-col gap-2.5">{proposed.map((fact) => <ReviewRow key={fact.id} agentId={agentId} fact={fact} admin={admin} />)}</ul>
        )}
      </Card>
      {rejected.length > 0 && (
        <Card>
          <CardHeader title="Rejected" description="Kept for audit. Rejected facts never reach a prompt, and the agent cannot re-propose the same text." />
          <ul className="flex flex-col gap-2.5">{rejected.map((fact) => <ReviewRow key={fact.id} agentId={agentId} fact={fact} admin={admin} />)}</ul>
        </Card>
      )}
    </div>
  )
}

function FilesView({ agentId, files }: { agentId: string; files: Array<{ path: string; content: string; updatedAt: number; updatedBy: string | null }> }) {
  const auth = useQuery(queries.auth())
  const admin = isAdmin(auth.data?.user)
  const [selected, setSelected] = useState(files[0]?.path ?? '')
  const [content, setContent] = useState('')
  const [newPath, setNewPath] = useState('')
  const file = files.find((f) => f.path === selected)

  useEffect(() => setContent(file?.content ?? ''), [file?.path, file?.updatedAt])

  const save = useMemoryMutation(agentId, (input: { path: string; content: string }) => api(`/api/agents/${agentId}/memory/files`, { method: 'PUT', body: input }))
  const remove = useMemoryMutation(agentId, (path: string) => api(`/api/agents/${agentId}/memory/files?path=${encodeURIComponent(path)}`, { method: 'DELETE' }))

  return (
    <div className="grid gap-5 md:grid-cols-[220px_1fr]">
      <Card padded={false} className="h-fit p-2">
        {files.map((f) => (
          <button
            key={f.path}
            onClick={() => setSelected(f.path)}
            className={cx('flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm', selected === f.path ? 'bg-surface-2 font-medium' : 'text-ink-2 hover:bg-surface-2')}
          >
            <FileText className="size-3.5 shrink-0 text-ink-3" />
            <span className="truncate font-mono text-[12px]">{f.path}</span>
          </button>
        ))}
        {admin && (
          <form
            className="mt-2 flex gap-1 border-t border-line pt-2"
            onSubmit={(event) => {
              event.preventDefault()
              const path = newPath.trim()
              if (!path) return
              save.mutate({ path, content: '' }, { onSuccess: () => { setSelected(path); setNewPath('') } })
            }}
          >
            <Input placeholder="notes/new.md" value={newPath} onChange={(e) => setNewPath(e.target.value)} className="h-8 font-mono text-[12px]" />
            <Button size="sm" type="submit" aria-label="Add file"><Plus className="size-3.5" /></Button>
          </form>
        )}
      </Card>
      {file ? (
        <Card>
          <CardHeader
            title={<span className="font-mono text-sm">{file.path}</span>}
            description={file.path.startsWith('notes/') ? 'A note: found by memory_search, not loaded every turn.' : 'Loaded into every prompt (first 8,000 characters).'}
            actions={
              admin && (
                <>
                  <Button size="sm" variant="danger" onClick={() => confirm(`Delete ${file.path}?`) && remove.mutate(file.path)}>Delete</Button>
                  <Button size="sm" variant="primary" loading={save.isPending} disabled={content === file.content} onClick={() => save.mutate({ path: file.path, content })}>Save</Button>
                </>
              )
            }
          />
          <Textarea aria-label={file.path} rows={20} value={content} onChange={(e) => setContent(e.target.value)} className="font-mono text-[13px]" disabled={!admin} />
          <p className="mt-1.5 text-xs text-ink-3">Last edited {relativeTime(file.updatedAt)}{file.updatedBy ? ` by ${file.updatedBy}` : ''}.</p>
          <ErrorText error={save.error} />
        </Card>
      ) : (
        <EmptyState icon={<FileText className="size-7" />} title="No files" description="Add TEAM.md to tell the agent who is on the team and how you work." />
      )}
    </div>
  )
}
