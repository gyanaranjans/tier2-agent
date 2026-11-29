import { useEffect, useState } from 'react'
import { useNavigate, useParams } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { AgentConfig, SandboxMode, ThinkingLevel, ToolGroup } from '../../src/shared/types.ts'
import { api, isAdmin, queries } from '../lib/api.ts'
import { Button, Card, CardHeader, ErrorText, Field, Input, Select, Spinner, Textarea, Toggle, cx } from '../components/ui.tsx'

type Draft = Pick<AgentConfig, 'name' | 'emoji' | 'description' | 'persona' | 'model' | 'thinkingLevel' | 'sandbox' | 'tools' | 'timezone' | 'budgetToolCalls' | 'budgetMinutes' | 'enabled'>

export function AgentSettingsPage() {
  const { agentId } = useParams({ strict: false }) as { agentId: string }
  const agent = useQuery(queries.agent(agentId))
  const meta = useQuery(queries.meta())
  const auth = useQuery(queries.auth())
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const [draft, setDraft] = useState<Draft | null>(null)
  const admin = isAdmin(auth.data?.user)

  useEffect(() => {
    if (agent.data) setDraft({ ...agent.data })
  }, [agent.data])

  const save = useMutation({
    mutationFn: (patch: Partial<Draft>) => api<AgentConfig>(`/api/agents/${agentId}`, { method: 'PATCH', body: patch }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['agent', agentId] })
      await queryClient.invalidateQueries({ queryKey: ['agents'] })
    },
  })
  const remove = useMutation({
    mutationFn: () => api(`/api/agents/${agentId}`, { method: 'DELETE' }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['agents'] })
      navigate({ to: '/agents' })
    },
  })

  if (!draft || !meta.data) return <Spinner />
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft({ ...draft, [key]: value })
  const dirty = agent.data && JSON.stringify({ ...agent.data, ...draft }) !== JSON.stringify(agent.data)
  const modelInfo = meta.data.models.find((m) => m.id === draft.model)

  return (
    <form
      className="flex flex-col gap-6"
      onSubmit={(event) => {
        event.preventDefault()
        save.mutate(draft)
      }}
    >
      <Card>
        <CardHeader title="Identity" description="Who the agent is. The name is also its display name in Slack." />
        <div className="grid gap-4 sm:grid-cols-[96px_1fr]">
          <Field label="Emoji">
            <Input value={draft.emoji} maxLength={8} onChange={(e) => set('emoji', e.target.value)} className="text-center text-lg" disabled={!admin} />
          </Field>
          <Field label="Name">
            <Input value={draft.name} onChange={(e) => set('name', e.target.value)} disabled={!admin} />
          </Field>
        </div>
        <div className="mt-4">
          <Field label="Description" hint="One line shown on the agent card and in the Slack app.">
            <Input value={draft.description} onChange={(e) => set('description', e.target.value)} disabled={!admin} />
          </Field>
        </div>
      </Card>

      <Card>
        <CardHeader title="Persona" description="The agent's standing instructions: role, tone, what to do and what not to do. Sent on every turn." />
        <Textarea aria-label="Persona" rows={16} value={draft.persona} onChange={(e) => set('persona', e.target.value)} className="font-mono text-[13px]" disabled={!admin} />
        <div className="mt-1.5 text-right text-xs text-ink-3 tabular">{draft.persona.length.toLocaleString()} characters</div>
      </Card>

      <Card>
        <CardHeader title="Model" description="Any provider/model Flue supports. Workers AI models need no key; others need their provider's API key as a Worker secret." />
        <div className="grid gap-4 sm:grid-cols-[1fr_180px]">
          <Field
            label="Model"
            hint={modelInfo?.needs && !modelInfo.available ? <span className="text-warn">Needs {modelInfo.needs}. Set it with wrangler secret put.</span> : 'Applies from the next message in each conversation.'}
          >
            <Input list="model-suggestions" value={draft.model} onChange={(e) => set('model', e.target.value)} className="font-mono text-[13px]" disabled={!admin} />
            <datalist id="model-suggestions">
              {meta.data.models.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
            </datalist>
          </Field>
          <Field label="Thinking">
            <Select value={draft.thinkingLevel} onChange={(e) => set('thinkingLevel', e.target.value as ThinkingLevel)} disabled={!admin}>
              {['off', 'minimal', 'low', 'medium', 'high'].map((level) => <option key={level} value={level}>{level}</option>)}
            </Select>
          </Field>
        </div>
      </Card>

      <Card>
        <CardHeader title="Sandbox" description="A Linux machine the agent can install anything into and run code on. No credentials ever enter it." />
        <div className="grid gap-2 sm:grid-cols-3">
          {([
            ['none', 'None', 'Chat, tools and memory only.', true],
            ['cloudflare', 'Cloudflare', 'Container per conversation. Needs Workers Paid.', meta.data.sandboxes.cloudflare],
            ['e2b', 'E2B', 'E2B VM per conversation. Needs E2B_API_KEY.', meta.data.sandboxes.e2b],
          ] as Array<[SandboxMode, string, string, boolean]>).map(([mode, label, description, available]) => (
            <button
              key={mode}
              type="button"
              disabled={!admin || (!available && draft.sandbox !== mode)}
              onClick={() => set('sandbox', mode)}
              className={cx(
                'rounded-lg border p-3 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50',
                draft.sandbox === mode ? 'border-accent bg-accent-soft' : 'border-line hover:border-line-strong',
              )}
            >
              <div className="text-sm font-medium">{label}</div>
              <div className="mt-0.5 text-xs text-ink-2">{available ? description : `Not configured. ${description}`}</div>
            </button>
          ))}
        </div>
      </Card>

      <Card>
        <CardHeader title="Tools" description="Memory and task tracking are always on. A tool the agent cannot use is not mounted, which keeps prompts small." />
        <div className="grid gap-4 sm:grid-cols-2">
          {meta.data.toolGroups.map((group) => (
            <Toggle
              key={group.id}
              label={group.label}
              description={group.description}
              checked={draft.tools.includes(group.id)}
              disabled={!admin}
              onChange={(on) => set('tools', on ? [...draft.tools, group.id] : draft.tools.filter((t: ToolGroup) => t !== group.id))}
            />
          ))}
        </div>
      </Card>

      <Card>
        <CardHeader title="Limits and time" description="Budgets bound one request, not the whole conversation. They reset when a task closes or after 20 idle minutes." />
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Tool calls per request">
            <Input type="number" min={1} max={500} value={draft.budgetToolCalls} onChange={(e) => set('budgetToolCalls', Number(e.target.value))} disabled={!admin} />
          </Field>
          <Field label="Minutes per request">
            <Input type="number" min={1} max={240} value={draft.budgetMinutes} onChange={(e) => set('budgetMinutes', Number(e.target.value))} disabled={!admin} />
          </Field>
          <Field label="Timezone">
            <Input value={draft.timezone} onChange={(e) => set('timezone', e.target.value)} disabled={!admin} />
          </Field>
        </div>
        <div className="mt-5">
          <Toggle label="Enabled" description="A disabled agent ignores Slack, API calls and schedules." checked={draft.enabled} disabled={!admin} onChange={(on) => set('enabled', on)} />
        </div>
      </Card>

      {admin && (
        <div className="sticky bottom-0 -mx-8 flex items-center justify-between gap-3 border-t border-line bg-ground/90 px-8 py-3 backdrop-blur">
          <Button
            type="button"
            variant="danger"
            loading={remove.isPending}
            onClick={() => {
              if (confirm(`Delete ${draft.name}? Its memory, skills, connectors, schedules and Slack settings are removed. This cannot be undone.`)) remove.mutate()
            }}
          >
            Delete agent
          </Button>
          <div className="flex items-center gap-3">
            {save.isSuccess && !dirty && <span className="text-sm text-ok">Saved</span>}
            <ErrorText error={save.error ?? remove.error} />
            <Button type="submit" variant="primary" loading={save.isPending} disabled={!dirty}>Save changes</Button>
          </div>
        </div>
      )}
    </form>
  )
}
