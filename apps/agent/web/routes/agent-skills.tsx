import { useState } from 'react'
import { useParams } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { BookOpen, Plus } from 'lucide-react'
import type { SkillRecord } from '../../src/shared/types.ts'
import { api, isAdmin, queries } from '../lib/api.ts'
import { Badge, Button, Card, CardHeader, EmptyState, ErrorText, Field, Input, Modal, Spinner, Textarea, Toggle } from '../components/ui.tsx'

const EXAMPLE = `When asked to write release notes:

1. Read the merged PR titles the human gives you (or ask for the list).
2. Group them under Features, Fixes and Internal.
3. One line per change, written for users, no PR numbers.
4. End with the version and date.`

export function AgentSkillsPage() {
  const { agentId } = useParams({ strict: false }) as { agentId: string }
  const skills = useQuery(queries.skills(agentId))
  const auth = useQuery(queries.auth())
  const admin = isAdmin(auth.data?.user)
  const [editing, setEditing] = useState<Partial<SkillRecord> | null>(null)

  return (
    <div className="flex flex-col gap-5">
      <Card>
        <CardHeader
          title="Skills"
          description="Procedures the agent loads only when a task needs one. Only the name and description sit in the prompt, so you can add many without slowing it down. Same format as Agent Skills (SKILL.md)."
          actions={admin && <Button variant="primary" onClick={() => setEditing({ enabled: true })}><Plus className="size-4" />New skill</Button>}
        />
        {skills.isLoading ? (
          <Spinner />
        ) : skills.data?.length === 0 ? (
          <EmptyState icon={<BookOpen className="size-7" />} title="No custom skills" description="Built-in skills for web research, scheduling and the sandbox are added automatically with their tools." />
        ) : (
          <ul className="divide-y divide-line">
            {skills.data?.map((skill) => (
              <li key={skill.name} className="flex items-start gap-3 py-3">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-sm font-medium">{skill.name}</span>
                    {!skill.enabled && <Badge>Off</Badge>}
                  </div>
                  <p className="mt-0.5 text-sm text-ink-2">{skill.description}</p>
                </div>
                {admin && <Button size="sm" onClick={() => setEditing(skill)}>Edit</Button>}
              </li>
            ))}
          </ul>
        )}
      </Card>
      {editing && <SkillEditor agentId={agentId} skill={editing} onClose={() => setEditing(null)} />}
    </div>
  )
}

function SkillEditor({ agentId, skill, onClose }: { agentId: string; skill: Partial<SkillRecord>; onClose: () => void }) {
  const queryClient = useQueryClient()
  const isNew = !skill.name
  const [draft, setDraft] = useState({ name: skill.name ?? '', description: skill.description ?? '', instructions: skill.instructions ?? EXAMPLE, enabled: skill.enabled ?? true })
  const done = () => queryClient.invalidateQueries({ queryKey: ['skills', agentId] }).then(onClose)
  const save = useMutation({ mutationFn: () => api(`/api/agents/${agentId}/skills`, { method: 'PUT', body: draft }), onSuccess: done })
  const remove = useMutation({ mutationFn: () => api(`/api/agents/${agentId}/skills/${skill.name}`, { method: 'DELETE' }), onSuccess: done })

  return (
    <Modal
      open
      wide
      onClose={onClose}
      title={isNew ? 'New skill' : `Edit ${skill.name}`}
      footer={
        <>
          {!isNew && <Button variant="danger" loading={remove.isPending} onClick={() => remove.mutate()}>Delete</Button>}
          <span className="flex-1" />
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={save.isPending} onClick={() => save.mutate()}>Save skill</Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Field label="Name" hint="Lowercase with dashes, for example release-notes.">
          <Input value={draft.name} disabled={!isNew} onChange={(e) => setDraft({ ...draft, name: e.target.value })} className="font-mono" />
        </Field>
        <Field label="Description" hint='What it does and when to use it. This is all the agent sees until it opens the skill. Example: "Write release notes. Use when asked for a changelog or release notes."'>
          <Input value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
        </Field>
        <Field label="Instructions" hint="Markdown. Loaded only when the agent activates the skill.">
          <Textarea rows={14} value={draft.instructions} onChange={(e) => setDraft({ ...draft, instructions: e.target.value })} className="font-mono text-[13px]" />
        </Field>
        <Toggle label="Enabled" checked={draft.enabled} onChange={(enabled) => setDraft({ ...draft, enabled })} />
        <ErrorText error={save.error ?? remove.error} />
      </div>
    </Modal>
  )
}
