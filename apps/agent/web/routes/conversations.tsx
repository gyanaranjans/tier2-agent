import { useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { MessagesSquare } from 'lucide-react'
import { formatTokens, queries, relativeTime } from '../lib/api.ts'
import { Badge, Card, EmptyState, PageHeader, Select, Spinner, Stat, Tabs } from '../components/ui.tsx'
import { CHANNEL_ICON } from './agent-chat.tsx'

export function ConversationsPage() {
  const navigate = useNavigate()
  const [agentId, setAgentId] = useState('')
  const [channel, setChannel] = useState('')
  const [days, setDays] = useState<'7' | '30'>('7')
  const agents = useQuery(queries.agents())
  const sessions = useQuery({ ...queries.sessions({ agentId: agentId || undefined, channel: channel || undefined }), refetchInterval: 15_000 })
  const usage = useQuery(queries.usage(Number(days)))
  const agent = (id: string) => agents.data?.find((a) => a.id === id)
  const totals = (usage.data?.agents ?? []).reduce(
    (sum, row) => ({ conversations: sum.conversations + row.conversations, tokens: sum.tokens + row.tokensIn + row.tokensOut, cost: sum.cost + row.costUsd }),
    { conversations: 0, tokens: 0, cost: 0 },
  )

  return (
    <div className="mx-auto max-w-5xl px-8 py-8">
      <PageHeader title="Conversations" description="Every conversation across your agents: console chats, Slack threads, API calls and scheduled runs." />

      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-sm font-semibold">Usage</h2>
        <Tabs value={days} onChange={setDays} items={[{ id: '7', label: '7 days' }, { id: '30', label: '30 days' }]} />
      </div>
      <div className="mb-8 grid gap-4 sm:grid-cols-3">
        <Stat label="Active conversations" value={totals.conversations.toLocaleString()} />
        <Stat label="Tokens" value={formatTokens(totals.tokens)} />
        <Stat label="Model cost" value={`$${totals.cost.toFixed(2)}`} hint="As reported by the provider. Workers AI usage is billed by Cloudflare." />
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Select value={agentId} onChange={(e) => setAgentId(e.target.value)} className="w-48">
          <option value="">All agents</option>
          {agents.data?.map((a) => <option key={a.id} value={a.id}>{a.emoji} {a.name}</option>)}
        </Select>
        <Select value={channel} onChange={(e) => setChannel(e.target.value)} className="w-40">
          <option value="">All channels</option>
          <option value="web">Console</option>
          <option value="slack">Slack</option>
          <option value="api">API</option>
          <option value="schedule">Schedules</option>
        </Select>
      </div>

      <Card padded={false}>
        {sessions.isLoading ? (
          <div className="p-5"><Spinner /></div>
        ) : sessions.data?.length === 0 ? (
          <div className="p-5"><EmptyState icon={<MessagesSquare className="size-7" />} title="No conversations yet" /></div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-line text-left text-xs text-ink-3">
                  <th className="px-4 py-2.5 font-medium">Conversation</th>
                  <th className="px-4 py-2.5 font-medium">Agent</th>
                  <th className="px-4 py-2.5 text-right font-medium">Turns</th>
                  <th className="px-4 py-2.5 text-right font-medium">Tokens</th>
                  <th className="px-4 py-2.5 text-right font-medium">Cost</th>
                  <th className="px-4 py-2.5 text-right font-medium">Active</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {sessions.data?.map((s) => {
                  const Icon = CHANNEL_ICON[s.channel]
                  const a = agent(s.agentId)
                  return (
                    <tr
                      key={s.id}
                      className="cursor-pointer hover:bg-surface-2"
                      onClick={() => navigate({ to: '/agents/$agentId/chat', params: { agentId: s.agentId }, search: { c: s.id } })}
                    >
                      <td className="max-w-xs px-4 py-2.5">
                        <div className="flex items-center gap-2">
                          <Icon className="size-3.5 shrink-0 text-ink-3" />
                          <span className="truncate">{s.title || 'Untitled'}</span>
                          {s.status === 'running' && <Badge tone="accent" dot>working</Badge>}
                          {s.lastError && <Badge tone="danger">error</Badge>}
                        </div>
                        {s.startedBy && <div className="pl-5 text-xs text-ink-3">{s.startedBy}</div>}
                      </td>
                      <td className="whitespace-nowrap px-4 py-2.5 text-ink-2">{a ? `${a.emoji} ${a.name}` : s.agentId}</td>
                      <td className="px-4 py-2.5 text-right tabular text-ink-2">{s.turns}</td>
                      <td className="px-4 py-2.5 text-right tabular text-ink-2">{formatTokens(s.tokensIn + s.tokensOut)}</td>
                      <td className="px-4 py-2.5 text-right tabular text-ink-2">${s.costUsd.toFixed(3)}</td>
                      <td className="whitespace-nowrap px-4 py-2.5 text-right text-ink-3">{relativeTime(s.lastActiveAt)}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  )
}
