import { useState, type FormEvent, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { Bot } from 'lucide-react'
import { api } from '../lib/api.ts'
import { Button, ErrorText, Field, Input } from '../components/ui.tsx'

function AuthFrame({ title, subtitle, children }: { title: string; subtitle?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-h-screen items-center justify-center p-6">
      <div className="rise-in w-full max-w-sm">
        <div className="mb-6 flex items-center gap-2.5">
          <div className="grid size-9 place-items-center rounded-xl bg-accent text-accent-ink">
            <Bot className="size-5" />
          </div>
          <span className="text-sm font-semibold tracking-tight">tier2-agent</span>
        </div>
        <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-ink-2">{subtitle}</p>}
        <div className="mt-6">{children}</div>
      </div>
    </div>
  )
}

export function LoginScreen({ accessMode, workspace }: { accessMode: boolean; workspace: string }) {
  const queryClient = useQueryClient()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<unknown>(null)
  const [busy, setBusy] = useState(false)

  if (accessMode) {
    return (
      <AuthFrame title="Sign in through Cloudflare Access" subtitle="This workspace uses Cloudflare Access. Reload the page after signing in with your identity provider.">
        <Button variant="primary" onClick={() => location.reload()}>Reload</Button>
      </AuthFrame>
    )
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await api('/api/auth/login', { body: { email, password } })
      await queryClient.invalidateQueries({ queryKey: ['auth'] })
    } catch (err) {
      setError(err)
    } finally {
      setBusy(false)
    }
  }

  return (
    <AuthFrame title={`Sign in to ${workspace}`}>
      <form onSubmit={submit} className="flex flex-col gap-4">
        <Field label="Email">
          <Input type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
        <Field label="Password">
          <Input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        <ErrorText error={error} />
        <Button variant="primary" type="submit" loading={busy}>Sign in</Button>
      </form>
    </AuthFrame>
  )
}

export function SetupScreen({ configured }: { configured: boolean }) {
  const queryClient = useQueryClient()
  const [form, setForm] = useState({
    workspaceName: '',
    name: '',
    email: '',
    password: '',
    setupToken: '',
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
  })
  const [error, setError] = useState<unknown>(null)
  const [busy, setBusy] = useState(false)
  const set = (key: keyof typeof form) => (event: { target: { value: string } }) => setForm({ ...form, [key]: event.target.value })

  if (!configured) {
    return (
      <AuthFrame title="Almost there" subtitle="The Worker has no SECRET_KEY yet.">
        <p className="text-sm text-ink-2">
          Run <code className="font-mono text-xs">bun run setup</code> locally, or set the <code className="font-mono text-xs">SECRET_KEY</code> and{' '}
          <code className="font-mono text-xs">SETUP_TOKEN</code> secrets with <code className="font-mono text-xs">wrangler secret put</code>, then reload.
        </p>
      </AuthFrame>
    )
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await api('/api/auth/setup', { body: form })
      await queryClient.invalidateQueries()
    } catch (err) {
      setError(err)
    } finally {
      setBusy(false)
    }
  }

  return (
    <AuthFrame title="Set up your workspace" subtitle="Create the owner account. You can invite the rest of the team afterwards.">
      <form onSubmit={submit} className="flex flex-col gap-4">
        <Field label="Workspace name">
          <Input required placeholder="Acme engineering" value={form.workspaceName} onChange={set('workspaceName')} />
        </Field>
        <Field label="Your name">
          <Input required value={form.name} onChange={set('name')} />
        </Field>
        <Field label="Email">
          <Input type="email" required autoComplete="email" value={form.email} onChange={set('email')} />
        </Field>
        <Field label="Password" hint="At least 10 characters.">
          <Input type="password" required minLength={10} autoComplete="new-password" value={form.password} onChange={set('password')} />
        </Field>
        <Field label="Timezone" hint="Used for schedules and the agent's sense of today.">
          <Input required value={form.timezone} onChange={set('timezone')} />
        </Field>
        <Field label="Setup token" hint={<>Printed by <code className="font-mono">bun run setup</code>, also the SETUP_TOKEN secret.</>}>
          <Input required value={form.setupToken} onChange={set('setupToken')} className="font-mono" />
        </Field>
        <ErrorText error={error} />
        <Button variant="primary" type="submit" loading={busy}>Create workspace</Button>
      </form>
    </AuthFrame>
  )
}

export function PasswordScreen({ forced }: { forced?: boolean }) {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const [current, setCurrent] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<unknown>(null)
  const [done, setDone] = useState(false)
  const [busy, setBusy] = useState(false)

  async function submit(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await api('/api/auth/password', { body: { current: forced ? undefined : current, password } })
      setDone(true)
      await queryClient.invalidateQueries({ queryKey: ['auth'] })
      if (!forced) setTimeout(() => navigate({ to: '/agents' }), 800)
    } catch (err) {
      setError(err)
    } finally {
      setBusy(false)
    }
  }

  const form = (
    <form onSubmit={submit} className="flex max-w-sm flex-col gap-4">
      {!forced && (
        <Field label="Current password">
          <Input type="password" required autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
        </Field>
      )}
      <Field label="New password" hint="At least 10 characters.">
        <Input type="password" required minLength={10} autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
      </Field>
      <ErrorText error={error} />
      {done && <p className="text-sm text-ok">Password updated.</p>}
      <Button variant="primary" type="submit" loading={busy}>Save password</Button>
    </form>
  )

  if (forced) return <AuthFrame title="Choose a password" subtitle="You signed in with a temporary password. Pick your own to continue.">{form}</AuthFrame>
  return (
    <div className="mx-auto max-w-3xl px-8 py-8">
      <h1 className="mb-6 text-xl font-semibold tracking-tight">Change password</h1>
      {form}
    </div>
  )
}
