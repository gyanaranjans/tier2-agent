import { useEffect, useState } from 'react'
import { useNavigate, useParams, useSearch } from '@tanstack/react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Clock, Globe, MessageSquarePlus, Hash, Terminal } from 'lucide-react'
import type { Channel } from '../../src/shared/types.ts'
import { api, formatTokens, queries, relativeTime } from '../lib/api.ts'
import { Chat } from '../components/Chat.tsx'
import { Button, Spinner, cx } from '../components/ui.tsx'

export const CHANNEL_ICON: Record<Channel, typeof Hash> = { web: Globe, slack: Hash, api: Terminal, schedule: Clock }

const READ_ONLY: Record<Channel, string | null> = {
  web: null,
  slack: 'This conversation happens in Slack. Reply there; it is shown here read-only.',
  api: 'This conversation comes from the HTTP API and is read-only here.',
  schedule: 'This is a scheduled run. Edit the schedule to change what it does.',
}

export function AgentChatPage() {
  const { agentId } = useParams({ strict: false }) as { agentId: string }
  const search = useSearch({ strict: false }) as { c?: string }
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const agent = useQuery(queries.agent(agentId))
  const sessions = useQuery({ ...queries.sessions({ agentId }), refetchInterval: 15_000 })
  const [fresh, setFresh] = useState<{ conversationId: string; initialData: unknown } | null>(null)
  const [starting, setStarting] = useState(false)

  async function newChat() {
    setStarting(true)
    try {
      const created = await api<{ conversationId: string; initialData: unknown }>(`/api/agents/${agentId}/conversations`, { body: {} })
      setFresh(created)
      navigate({ to: '/agents/$agentId/chat', params: { agentId }, search: { c: created.conversationId } })
    } finally {
      setStarting(false)
    }
  }

  // Open a fresh console chat when nothing is selected.
  useEffect(() => {
    if (!search.c && !starting) void newChat()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search.c, agentId])

  const current = search.c
  const channel = (current?.split('~')[1] === 'sched' ? 'schedule' : current?.split('~')[1]) as Channel | undefined

  return (
    <div className="flex h-full min-h-0">
      <aside className="flex w-64 shrink-0 flex-col border-r border-line bg-surface">
        <div className="p-3">
          <Button className="w-full" onClick={newChat} loading={starting}>
            <MessageSquarePlus className="size-4" />New chat
          </Button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
          {sessions.isLoading && <div className="p-3"><Spinner /></div>}
          {sessions.data?.length === 0 && <div className="px-3 py-2 text-xs text-ink-3">No conversations yet.</div>}
          {sessions.data?.map((session) => {
            const Icon = CHANNEL_ICON[session.channel] ?? Globe
            return (
              <button
                key={session.id}
                type="button"
                onClick={() => navigate({ to: '/agents/$agentId/chat', params: { agentId }, search: { c: session.id } })}
                className={cx(
                  'flex w-full flex-col gap-0.5 rounded-md px-2.5 py-2 text-left transition-colors',
                  current === session.id ? 'bg-surface-2' : 'hover:bg-surface-2',
                )}
              >
                <span className="flex items-center gap-1.5">
                  <Icon className="size-3.5 shrink-0 text-ink-3" />
                  <span className="truncate text-sm text-ink">{session.title || 'Untitled'}</span>
                </span>
                <span className="pl-5 text-[11px] text-ink-3 tabular">
                  {relativeTime(session.lastActiveAt)} · {formatTokens(session.tokensIn + session.tokensOut)} tokens
                  {session.status === 'running' && <span className="ml-1 text-accent-text">· working</span>}
                </span>
              </button>
            )
          })}
        </div>
      </aside>
      <div className="min-w-0 flex-1">
        {current && agent.data ? (
          <Chat
            key={current}
            conversationId={current}
            agentName={agent.data.name}
            initialData={fresh?.conversationId === current ? fresh.initialData : undefined}
            readOnly={channel ? READ_ONLY[channel] : null}
            onFirstMessage={() => [1500, 5000].forEach((ms) => setTimeout(() => queryClient.invalidateQueries({ queryKey: ['sessions'] }), ms))}
          />
        ) : (
          <div className="p-8"><Spinner /></div>
        )}
      </div>
    </div>
  )
}
