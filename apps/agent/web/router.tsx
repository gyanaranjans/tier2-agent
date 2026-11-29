import { createRootRoute, createRoute, createRouter, Navigate, Outlet } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { queries } from './lib/api.ts'
import { Shell } from './components/Shell.tsx'
import { Spinner } from './components/ui.tsx'
import { LoginScreen, PasswordScreen, SetupScreen } from './routes/auth.tsx'
import { AgentsPage } from './routes/agents.tsx'
import { AgentLayout } from './routes/agent-layout.tsx'
import { AgentChatPage } from './routes/agent-chat.tsx'
import { AgentSettingsPage } from './routes/agent-settings.tsx'
import { AgentMemoryPage } from './routes/agent-memory.tsx'
import { AgentSkillsPage } from './routes/agent-skills.tsx'
import { AgentConnectorsPage } from './routes/agent-connectors.tsx'
import { AgentChannelsPage } from './routes/agent-channels.tsx'
import { SchedulesPage } from './routes/schedules.tsx'
import { ConversationsPage } from './routes/conversations.tsx'
import { WorkspacePage } from './routes/workspace.tsx'

function Root() {
  const auth = useQuery(queries.auth())
  if (auth.isLoading) {
    return (
      <div className="flex h-screen items-center justify-center">
        <Spinner />
      </div>
    )
  }
  if (auth.error || !auth.data) {
    return <div className="p-8 text-sm text-danger">Could not reach the Worker: {String(auth.error)}</div>
  }
  if (auth.data.needsSetup) return <SetupScreen configured={auth.data.configured} />
  if (!auth.data.user) return <LoginScreen accessMode={auth.data.accessMode} workspace={auth.data.workspace.name} />
  if (auth.data.user.mustChangePassword) return <PasswordScreen forced />
  return (
    <Shell user={auth.data.user} workspace={auth.data.workspace.name}>
      <Outlet />
    </Shell>
  )
}

const rootRoute = createRootRoute({ component: Root })

const indexRoute = createRoute({ getParentRoute: () => rootRoute, path: '/', component: () => <Navigate to="/agents" /> })
const agentsRoute = createRoute({ getParentRoute: () => rootRoute, path: '/agents', component: AgentsPage })
const agentRoute = createRoute({ getParentRoute: () => rootRoute, path: '/agents/$agentId', component: AgentLayout })
const agentIndexRoute = createRoute({
  getParentRoute: () => agentRoute,
  path: '/',
  component: () => {
    const { agentId } = agentRoute.useParams()
    return <Navigate to="/agents/$agentId/chat" params={{ agentId }} />
  },
})
export const agentChatRoute = createRoute({
  getParentRoute: () => agentRoute,
  path: '/chat',
  validateSearch: (search: Record<string, unknown>): { c?: string } => (typeof search.c === 'string' ? { c: search.c } : {}),
  component: AgentChatPage,
})
const agentSettingsRoute = createRoute({ getParentRoute: () => agentRoute, path: '/settings', component: AgentSettingsPage })
const agentMemoryRoute = createRoute({ getParentRoute: () => agentRoute, path: '/memory', component: AgentMemoryPage })
const agentSkillsRoute = createRoute({ getParentRoute: () => agentRoute, path: '/skills', component: AgentSkillsPage })
const agentConnectorsRoute = createRoute({ getParentRoute: () => agentRoute, path: '/connectors', component: AgentConnectorsPage })
const agentChannelsRoute = createRoute({ getParentRoute: () => agentRoute, path: '/channels', component: AgentChannelsPage })
const agentSchedulesRoute = createRoute({
  getParentRoute: () => agentRoute,
  path: '/schedules',
  component: () => {
    const { agentId } = agentRoute.useParams()
    return <SchedulesPage agentId={agentId} />
  },
})
const conversationsRoute = createRoute({ getParentRoute: () => rootRoute, path: '/conversations', component: ConversationsPage })
const schedulesRoute = createRoute({ getParentRoute: () => rootRoute, path: '/schedules', component: () => <SchedulesPage /> })
const workspaceRoute = createRoute({ getParentRoute: () => rootRoute, path: '/workspace', component: WorkspacePage })
const passwordRoute = createRoute({ getParentRoute: () => rootRoute, path: '/password', component: () => <PasswordScreen /> })

export { agentRoute }

const routeTree = rootRoute.addChildren([
  indexRoute,
  agentsRoute,
  agentRoute.addChildren([
    agentIndexRoute,
    agentChatRoute,
    agentSettingsRoute,
    agentMemoryRoute,
    agentSkillsRoute,
    agentConnectorsRoute,
    agentChannelsRoute,
    agentSchedulesRoute,
  ]),
  conversationsRoute,
  schedulesRoute,
  workspaceRoute,
  passwordRoute,
])

export const router = createRouter({ routeTree, defaultPreload: 'intent' })

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
}
