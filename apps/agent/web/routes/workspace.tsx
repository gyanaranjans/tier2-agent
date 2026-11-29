import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, Circle, UserPlus } from 'lucide-react'
import { api, isAdmin, queries } from '../lib/api.ts'
import { Badge, Button, Card, CardHeader, CopyButton, ErrorText, Field, Input, Modal, Mono, PageHeader, Select, cx } from '../components/ui.tsx'

export function WorkspacePage() {
  const auth = useQuery(queries.auth())
  const admin = isAdmin(auth.data?.user)
  return (
    <div className="mx-auto max-w-4xl px-8 py-8">
      <PageHeader title="Workspace" description="Settings shared by every agent in this deployment." />
      <div className="flex flex-col gap-6">
        <SetupChecklist />
        <WorkspaceSettings admin={admin} />
        <Members admin={admin} currentUserId={auth.data?.user?.id ?? ''} accessMode={auth.data?.accessMode ?? false} />
      </div>
    </div>
  )
}

function SetupChecklist() {
  const meta = useQuery(queries.meta())
  const agents = useQuery(queries.agents())
  if (!meta.data) return null
  const anyProvider = Object.values(meta.data.providers).some(Boolean)
  const items = [
    { done: (agents.data?.length ?? 0) > 0, label: 'Create an agent', detail: 'Start from a persona on the Agents page.' },
    { done: agents.data?.some((a) => a.slack?.status === 'connected') ?? false, label: 'Connect an agent to Slack', detail: 'Agent, then Channels. One Slack app per agent.' },
    { done: meta.data.sandboxes.cloudflare || meta.data.sandboxes.e2b, label: 'Enable a sandbox (optional)', detail: 'Cloudflare Containers on Workers Paid, or set E2B_API_KEY.' },
    { done: anyProvider, label: 'Add a model provider key (optional)', detail: 'Workers AI works with no key. For Claude or GPT: wrangler secret put ANTHROPIC_API_KEY.' },
  ]
  return (
    <Card>
      <CardHeader title="Setup" />
      <ul className="flex flex-col gap-3">
        {items.map((item) => (
          <li key={item.label} className="flex items-start gap-3">
            {item.done ? <Check className="mt-0.5 size-4 text-ok" /> : <Circle className="mt-0.5 size-4 text-ink-3" />}
            <div>
              <div className={cx('text-sm', item.done ? 'text-ink-2 line-through decoration-line-strong' : 'font-medium text-ink')}>{item.label}</div>
              <div className="text-xs text-ink-3">{item.detail}</div>
            </div>
          </li>
        ))}
      </ul>
      <div className="mt-4 flex flex-wrap gap-1.5 border-t border-line pt-4">
        {Object.entries(meta.data.providers).map(([key, set]) => <Badge key={key} tone={set ? 'ok' : 'neutral'} dot>{key}</Badge>)}
      </div>
    </Card>
  )
}

function WorkspaceSettings({ admin }: { admin: boolean }) {
  const queryClient = useQueryClient()
  const auth = useQuery(queries.auth())
  const [name, setName] = useState('')
  const [timezone, setTimezone] = useState('')
  useEffect(() => {
    if (auth.data) {
      setName(auth.data.workspace.name)
      setTimezone(auth.data.workspace.timezone)
    }
  }, [auth.data])
  const save = useMutation({
    mutationFn: () => api('/api/workspace', { method: 'PATCH', body: { name, timezone } }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['auth'] }),
  })
  return (
    <Card>
      <CardHeader title="General" description="The workspace name appears in the agents' context. The timezone is the default for new agents and schedules." />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Workspace name"><Input value={name} onChange={(e) => setName(e.target.value)} disabled={!admin} /></Field>
        <Field label="Default timezone"><Input value={timezone} onChange={(e) => setTimezone(e.target.value)} disabled={!admin} /></Field>
      </div>
      {admin && (
        <div className="mt-4 flex items-center gap-3">
          <Button variant="primary" loading={save.isPending} onClick={() => save.mutate()}>Save</Button>
          {save.isSuccess && <span className="text-sm text-ok">Saved</span>}
          <ErrorText error={save.error} />
        </div>
      )}
    </Card>
  )
}

function Members({ admin, currentUserId, accessMode }: { admin: boolean; currentUserId: string; accessMode: boolean }) {
  const queryClient = useQueryClient()
  const members = useQuery(queries.members())
  const [inviting, setInviting] = useState(false)
  const [email, setEmail] = useState('')
  const [name, setName] = useState('')
  const [role, setRole] = useState<'member' | 'admin'>('member')
  const [temporary, setTemporary] = useState<string | null>(null)
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ['members'] })
  const invite = useMutation({
    mutationFn: () => api<{ temporaryPassword: string }>('/api/members', { body: { email, name, role } }),
    onSuccess: async ({ temporaryPassword }) => { setTemporary(temporaryPassword); await invalidate() },
  })
  const changeRole = useMutation({ mutationFn: (input: { id: string; role: string }) => api(`/api/members/${input.id}`, { method: 'PATCH', body: { role: input.role } }), onSuccess: invalidate })
  const remove = useMutation({ mutationFn: (id: string) => api(`/api/members/${id}`, { method: 'DELETE' }), onSuccess: invalidate })

  return (
    <Card>
      <CardHeader
        title="Members"
        description={accessMode ? 'Sign-in is handled by Cloudflare Access. Anyone Access lets in joins as a member on first visit.' : 'Members chat with agents and read conversations. Admins also configure agents, credentials and memory.'}
        actions={admin && !accessMode && <Button onClick={() => { setInviting(true); setTemporary(null); setEmail(''); setName('') }}><UserPlus className="size-4" />Add member</Button>}
      />
      <ul className="divide-y divide-line">
        {members.data?.map((m) => (
          <li key={m.id} className="flex items-center gap-3 py-2.5">
            <div className="grid size-8 place-items-center rounded-full bg-surface-2 text-xs font-semibold uppercase text-ink-2">{(m.name || m.email).slice(0, 1)}</div>
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-medium">{m.name || m.email}{m.id === currentUserId && <span className="ml-1.5 text-xs font-normal text-ink-3">(you)</span>}</div>
              <div className="truncate text-xs text-ink-3">{m.email}{m.mustChangePassword ? ' · has not signed in yet' : ''}</div>
            </div>
            {admin && m.role !== 'owner' && m.id !== currentUserId ? (
              <>
                <Select value={m.role} onChange={(e) => changeRole.mutate({ id: m.id, role: e.target.value })} className="h-8 w-28 text-xs">
                  <option value="member">member</option>
                  <option value="admin">admin</option>
                </Select>
                <Button size="sm" variant="danger" onClick={() => confirm(`Remove ${m.email}?`) && remove.mutate(m.id)}>Remove</Button>
              </>
            ) : (
              <Badge tone={m.role === 'owner' ? 'accent' : 'neutral'}>{m.role}</Badge>
            )}
          </li>
        ))}
      </ul>
      <ErrorText error={changeRole.error ?? remove.error} />
      <Modal
        open={inviting}
        onClose={() => setInviting(false)}
        title="Add member"
        footer={temporary ? <Button variant="primary" onClick={() => setInviting(false)}>Done</Button> : <Button variant="primary" loading={invite.isPending} onClick={() => invite.mutate()}>Add member</Button>}
      >
        {temporary ? (
          <div className="flex flex-col gap-3">
            <p className="text-sm">Send {email} this temporary password. They choose their own on first sign-in. It is not shown again.</p>
            <div className="flex items-center gap-2"><Mono>{temporary}</Mono><CopyButton value={temporary} /></div>
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            <Field label="Email"><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
            <Field label="Name"><Input value={name} onChange={(e) => setName(e.target.value)} /></Field>
            <Field label="Role">
              <Select value={role} onChange={(e) => setRole(e.target.value as 'member' | 'admin')}>
                <option value="member">Member</option>
                <option value="admin">Admin</option>
              </Select>
            </Field>
            <ErrorText error={invite.error} />
          </div>
        )}
      </Modal>
    </Card>
  )
}
