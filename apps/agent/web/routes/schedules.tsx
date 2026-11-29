import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CalendarClock, Play, Plus } from 'lucide-react'
import { api, isAdmin, queries, relativeTime, type ScheduleWithDescription } from '../lib/api.ts'
import { Badge, Button, Card, CardHeader, EmptyState, ErrorText, Field, Input, Modal, PageHeader, Select, Spinner, Tabs, Textarea } from '../components/ui.tsx'

const PRESETS = [
  { label: 'Weekdays 09:00', cron: '0 9 * * 1-5' },
  { label: 'Every day 09:00', cron: '0 9 * * *' },
  { label: 'Mondays 10:00', cron: '0 10 * * 1' },
  { label: 'Every hour', cron: '0 * * * *' },
]

export function SchedulesPage({ agentId }: { agentId?: string }) {
  const schedules = useQuery({ ...queries.schedules(agentId), refetchInterval: 30_000 })
  const agents = useQuery(queries.agents())
  const auth = useQuery(queries.auth())
  const admin = isAdmin(auth.data?.user)
  const [editing, setEditing] = useState<ScheduleWithDescription | 'new' | null>(null)
  const agentName = (id: string) => agents.data?.find((a) => a.id === id)?.name ?? id

  const body = (
    <Card>
      <CardHeader
        title={agentId ? 'Schedules' : 'All schedules'}
        description="Work the agent does on its own: daily digests, weekly checks, one-off reminders. Each run is a conversation you can open, and the result can post to Slack. Agents also create these themselves when asked."
        actions={admin && (agentId || agents.data?.length) ? <Button variant="primary" onClick={() => setEditing('new')}><Plus className="size-4" />New schedule</Button> : null}
      />
      {schedules.isLoading ? (
        <Spinner />
      ) : schedules.data?.length === 0 ? (
        <EmptyState icon={<CalendarClock className="size-7" />} title="No schedules" description='Try asking an agent in Slack: "every weekday at 9, post a summary of open PRs here".' />
      ) : (
        <ul className="divide-y divide-line">
          {schedules.data?.map((s) => (
            <ScheduleRow key={s.id} schedule={s} admin={admin} agentName={agentId ? null : agentName(s.agentId)} onEdit={() => setEditing(s)} />
          ))}
        </ul>
      )}
      {editing && <ScheduleEditor agentId={agentId} schedule={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </Card>
  )
  if (agentId) return body
  return (
    <div className="mx-auto max-w-4xl px-8 py-8">
      <PageHeader title="Schedules" description="Every scheduled job across your agents." />
      {body}
    </div>
  )
}

function ScheduleRow({ schedule: s, admin, agentName, onEdit }: { schedule: ScheduleWithDescription; admin: boolean; agentName: string | null; onEdit: () => void }) {
  const queryClient = useQueryClient()
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ['schedules'] })
  const run = useMutation({ mutationFn: () => api(`/api/schedules/${s.id}/run`, { body: {} }), onSuccess: invalidate })
  const toggle = useMutation({ mutationFn: () => api(`/api/schedules/${s.id}`, { method: 'PATCH', body: { status: s.status === 'paused' ? 'active' : 'paused' } }), onSuccess: invalidate })
  return (
    <li className="flex items-start gap-3 py-3">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-medium">{s.name || 'Untitled'}</span>
          <Badge tone={s.status === 'paused' ? 'neutral' : s.status === 'running' ? 'accent' : 'ok'} dot>{s.status}</Badge>
          {agentName && <Badge>{agentName}</Badge>}
          {s.target.slack && <Badge>Slack {s.target.slack.channel}</Badge>}
        </div>
        <p className="mt-0.5 line-clamp-2 text-sm text-ink-2">{s.prompt}</p>
        <p className="mt-1 text-xs text-ink-3 tabular">
          {s.description ?? (s.runAt ? `Once, ${new Date(s.runAt).toLocaleString()}` : '')} ({s.timezone})
          {s.nextRunAt && s.status === 'active' ? ` · next ${relativeTime(s.nextRunAt)}` : ''}
          {s.lastRunAt ? ` · last ${relativeTime(s.lastRunAt)}${s.lastStatus === 'failed' ? ' (failed)' : ''}` : ''}
          {' · '}
          <Link to="/agents/$agentId/chat" params={{ agentId: s.agentId }} search={{ c: `${s.agentId}~sched~${s.id}` }} className="text-accent-text hover:underline">runs</Link>
        </p>
        {s.lastError && <p className="mt-1 text-xs text-danger">{s.lastError}</p>}
      </div>
      {admin && (
        <div className="flex shrink-0 gap-1.5">
          <Button size="sm" loading={run.isPending} onClick={() => run.mutate()} title="Run now"><Play className="size-3.5" /></Button>
          <Button size="sm" loading={toggle.isPending} onClick={() => toggle.mutate()}>{s.status === 'paused' ? 'Resume' : 'Pause'}</Button>
          <Button size="sm" onClick={onEdit}>Edit</Button>
        </div>
      )}
    </li>
  )
}

function ScheduleEditor({ agentId, schedule, onClose }: { agentId?: string; schedule: ScheduleWithDescription | null; onClose: () => void }) {
  const queryClient = useQueryClient()
  const agents = useQuery(queries.agents())
  const workspace = useQuery(queries.auth())
  const [form, setForm] = useState({
    agentId: schedule?.agentId ?? agentId ?? agents.data?.[0]?.id ?? '',
    name: schedule?.name ?? '',
    prompt: schedule?.prompt ?? '',
    kind: (schedule && !schedule.cron ? 'once' : 'repeat') as 'repeat' | 'once',
    cron: schedule?.cron ?? '0 9 * * 1-5',
    runAt: schedule?.runAt ? new Date(schedule.runAt - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 16) : '',
    timezone: schedule?.timezone ?? workspace.data?.workspace.timezone ?? 'UTC',
    slackChannel: schedule?.target.slack?.channel ?? '',
  })
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [key]: e.target.value })
  const done = () => queryClient.invalidateQueries({ queryKey: ['schedules'] }).then(onClose)
  const payload = () => ({
    name: form.name,
    prompt: form.prompt,
    cron: form.kind === 'repeat' ? form.cron : null,
    runAt: form.kind === 'once' && form.runAt ? new Date(form.runAt).getTime() : null,
    timezone: form.timezone,
    slackChannel: form.slackChannel.trim() || null,
  })
  const save = useMutation({
    mutationFn: () => schedule
      ? api(`/api/schedules/${schedule.id}`, { method: 'PATCH', body: payload() })
      : api(`/api/agents/${form.agentId}/schedules`, { body: payload() }),
    onSuccess: done,
  })
  const remove = useMutation({ mutationFn: () => api(`/api/schedules/${schedule!.id}`, { method: 'DELETE' }), onSuccess: done })

  return (
    <Modal
      open
      onClose={onClose}
      title={schedule ? 'Edit schedule' : 'New schedule'}
      footer={
        <>
          {schedule && <Button variant="danger" loading={remove.isPending} onClick={() => remove.mutate()}>Delete</Button>}
          <span className="flex-1" />
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={save.isPending} onClick={() => save.mutate()}>Save</Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {!agentId && !schedule && (
          <Field label="Agent">
            <Select value={form.agentId} onChange={set('agentId')}>
              {agents.data?.map((a) => <option key={a.id} value={a.id}>{a.emoji} {a.name}</option>)}
            </Select>
          </Field>
        )}
        <Field label="Name">
          <Input value={form.name} onChange={set('name')} placeholder="Morning PR digest" />
        </Field>
        <Field label="What to do" hint="Write it as a complete instruction. The agent gets only this, plus its memory and the previous runs.">
          <Textarea rows={5} value={form.prompt} onChange={set('prompt')} placeholder="Summarize the open pull requests in acme/api: title, author, age, and anything blocked. If there are none, say so in one line." />
        </Field>
        <Tabs value={form.kind} onChange={(kind) => setForm({ ...form, kind })} items={[{ id: 'repeat', label: 'Repeats' }, { id: 'once', label: 'Once' }]} />
        {form.kind === 'repeat' ? (
          <Field label="Cron" hint="minute hour day-of-month month day-of-week">
            <Input value={form.cron} onChange={set('cron')} className="font-mono" />
            <div className="flex flex-wrap gap-1.5 pt-1">
              {PRESETS.map((p) => (
                <button key={p.cron} type="button" onClick={() => setForm({ ...form, cron: p.cron })} className="rounded-full border border-line px-2 py-0.5 text-xs text-ink-2 hover:border-line-strong">{p.label}</button>
              ))}
            </div>
          </Field>
        ) : (
          <Field label="Run at">
            <Input type="datetime-local" value={form.runAt} onChange={set('runAt')} />
          </Field>
        )}
        <Field label="Timezone">
          <Input value={form.timezone} onChange={set('timezone')} />
        </Field>
        <Field label="Post the result to Slack (optional)" hint="A channel ID the agent's Slack app is in. Leave empty to keep results in the console.">
          <Input value={form.slackChannel} onChange={set('slackChannel')} placeholder="C0123ABCD" className="font-mono" />
        </Field>
        <ErrorText error={save.error ?? remove.error} />
      </div>
    </Modal>
  )
}
