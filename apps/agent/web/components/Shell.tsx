import type { ReactNode } from 'react'
import { Link, useRouterState } from '@tanstack/react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Bot, CalendarClock, KeyRound, LogOut, MessagesSquare, Plus, Settings } from 'lucide-react'
import type { UserRecord } from '../../src/shared/types.ts'
import { api, queries } from '../lib/api.ts'
import { cx } from './ui.tsx'

function NavItem({ to, icon, children, active }: { to: string; icon: ReactNode; children: ReactNode; active: boolean }) {
  return (
    <Link
      to={to}
      className={cx(
        'flex items-center gap-2.5 rounded-md px-2.5 py-1.5 text-sm transition-colors',
        active ? 'bg-surface-2 font-medium text-ink' : 'text-ink-2 hover:bg-surface-2 hover:text-ink',
      )}
    >
      <span className="text-ink-3">{icon}</span>
      {children}
    </Link>
  )
}

export function Shell({ user, workspace, children }: { user: UserRecord; workspace: string; children: ReactNode }) {
  const path = useRouterState({ select: (s) => s.location.pathname })
  const agents = useQuery(queries.agents())
  const queryClient = useQueryClient()

  return (
    <div className="flex h-screen overflow-hidden">
      <aside className="flex w-60 shrink-0 flex-col border-r border-line bg-surface">
        <div className="flex h-14 items-center gap-2.5 border-b border-line px-4">
          <div className="grid size-7 place-items-center rounded-lg bg-accent text-accent-ink">
            <Bot className="size-4" />
          </div>
          <div className="min-w-0">
            <div className="truncate text-sm font-semibold leading-tight">{workspace}</div>
            <div className="text-[11px] leading-tight text-ink-3">tier2-agent</div>
          </div>
        </div>

        <nav className="flex-1 overflow-y-auto px-2 py-3">
          <div className="mb-1 flex items-center justify-between px-2.5">
            <Link to="/agents" className="text-[11px] font-medium uppercase tracking-wider text-ink-3 hover:text-ink">Agents</Link>
            <Link to="/agents" search={{ new: true } as any} className="rounded p-0.5 text-ink-3 hover:bg-surface-2 hover:text-ink" aria-label="New agent">
              <Plus className="size-3.5" />
            </Link>
          </div>
          <div className="flex flex-col gap-0.5">
            {(agents.data ?? []).map((agent) => (
              <Link
                key={agent.id}
                to="/agents/$agentId/chat"
                params={{ agentId: agent.id }}
                className={cx(
                  'flex items-center gap-2.5 rounded-md px-2.5 py-1.5 text-sm transition-colors',
                  path.startsWith(`/agents/${agent.id}`) ? 'bg-surface-2 font-medium text-ink' : 'text-ink-2 hover:bg-surface-2 hover:text-ink',
                )}
              >
                <span className="w-4 text-center text-base leading-none">{agent.emoji}</span>
                <span className="truncate">{agent.name}</span>
                {!agent.enabled && <span className="ml-auto text-[10px] text-ink-3">off</span>}
              </Link>
            ))}
            {agents.data?.length === 0 && <div className="px-2.5 py-1 text-xs text-ink-3">No agents yet</div>}
          </div>

          <div className="mt-5 flex flex-col gap-0.5">
            <NavItem to="/conversations" icon={<MessagesSquare className="size-4" />} active={path.startsWith('/conversations')}>Conversations</NavItem>
            <NavItem to="/schedules" icon={<CalendarClock className="size-4" />} active={path === '/schedules'}>Schedules</NavItem>
            <NavItem to="/workspace" icon={<Settings className="size-4" />} active={path.startsWith('/workspace')}>Workspace</NavItem>
          </div>
        </nav>

        <div className="border-t border-line p-2">
          <div className="flex items-center gap-2 rounded-md px-2 py-1.5">
            <div className="grid size-7 shrink-0 place-items-center rounded-full bg-surface-2 text-xs font-semibold uppercase text-ink-2">
              {(user.name || user.email).slice(0, 1)}
            </div>
            <div className="min-w-0 flex-1">
              <div className="truncate text-xs font-medium">{user.name || user.email}</div>
              <div className="text-[11px] capitalize text-ink-3">{user.role}</div>
            </div>
            <Link to="/password" className="rounded p-1 text-ink-3 hover:bg-surface-2 hover:text-ink" title="Change password" aria-label="Change password">
              <KeyRound className="size-3.5" />
            </Link>
            <button
              className="rounded p-1 text-ink-3 hover:bg-surface-2 hover:text-ink"
              title="Sign out"
              aria-label="Sign out"
              onClick={async () => {
                await api('/api/auth/logout', { method: 'POST', body: {} })
                await queryClient.invalidateQueries({ queryKey: ['auth'] })
              }}
            >
              <LogOut className="size-3.5" />
            </button>
          </div>
        </div>
      </aside>
      <main className="min-w-0 flex-1 overflow-y-auto">{children}</main>
    </div>
  )
}
