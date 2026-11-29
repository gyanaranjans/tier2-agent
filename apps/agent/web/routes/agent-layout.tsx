import { Link, Outlet, useParams, useRouterState } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { queries } from '../lib/api.ts'
import { Badge, Spinner, cx } from '../components/ui.tsx'

const TABS = [
  { to: 'chat', label: 'Chat' },
  { to: 'settings', label: 'Settings' },
  { to: 'memory', label: 'Memory' },
  { to: 'skills', label: 'Skills' },
  { to: 'connectors', label: 'Connectors' },
  { to: 'channels', label: 'Channels' },
  { to: 'schedules', label: 'Schedules' },
] as const

export function AgentLayout() {
  const { agentId } = useParams({ strict: false }) as { agentId: string }
  const path = useRouterState({ select: (s) => s.location.pathname })
  const agent = useQuery(queries.agent(agentId))
  const memory = useQuery({ ...queries.memory(agentId), staleTime: 30_000 })

  if (agent.isLoading) return <div className="p-8"><Spinner /></div>
  if (!agent.data) return <div className="p-8 text-sm text-ink-2">Agent not found.</div>
  const isChat = path.endsWith('/chat')

  return (
    <div className={cx('flex flex-col', isChat && 'h-full')}>
      <div className="border-b border-line bg-surface px-8">
        <div className="flex items-center gap-3 pt-5">
          <div className="grid size-9 place-items-center rounded-xl bg-surface-2 text-lg">{agent.data.emoji}</div>
          <div className="min-w-0">
            <h1 className="flex items-center gap-2 text-lg font-semibold tracking-tight">
              {agent.data.name}
              {!agent.data.enabled && <Badge>Off</Badge>}
            </h1>
            <div className="font-mono text-[11px] text-ink-3">{agent.data.id} · {agent.data.model}</div>
          </div>
        </div>
        <nav className="-mb-px mt-4 flex gap-1 overflow-x-auto">
          {TABS.map((tab) => {
            const active = path.endsWith(`/${tab.to}`)
            return (
              <Link
                key={tab.to}
                to={`/agents/$agentId/${tab.to}`}
                params={{ agentId }}
                className={cx(
                  'flex items-center gap-1.5 border-b-2 px-3 pb-2.5 pt-1 text-sm transition-colors',
                  active ? 'border-accent font-medium text-ink' : 'border-transparent text-ink-2 hover:text-ink',
                )}
              >
                {tab.label}
                {tab.to === 'memory' && (memory.data?.proposed ?? 0) > 0 && <Badge tone="warn">{memory.data!.proposed}</Badge>}
              </Link>
            )
          })}
        </nav>
      </div>
      <div className={cx('min-h-0 flex-1', !isChat && 'mx-auto w-full max-w-4xl px-8 py-8')}>
        <Outlet />
      </div>
    </div>
  )
}
