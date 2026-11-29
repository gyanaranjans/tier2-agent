/**
 * Wraps any Flue sandbox factory with two behaviors the harness needs.
 *
 * 1. Lazy start. Flue's harness init looks for AGENTS.md, .agents/skills and a
 *    directory listing in the sandbox's cwd. Against a container or a VM that
 *    is a full boot, on every message, before any tool runs: Tier2 measured one
 *    E2B VM spawned per "hii". Until the first real operation, discovery
 *    lookups answer "nothing here" without touching the backend.
 *
 * 2. Accounting. Every exec is charged to the work budget and recorded as a
 *    tool use (memory trust treats shell output as outside content). A budget
 *    refusal throws, which surfaces to the model as a tool error.
 */
import type { Sandbox, SandboxFactory } from '@flue/runtime'

const DISCOVERY = /(^|\/)(AGENTS\.md|\.agents(\/.*)?)$/

export function trackedSandbox(inner: SandboxFactory, hooks: { onExec: (command: string) => void; cwd?: string }): SandboxFactory {
  return {
    ...(inner.tools ? { tools: inner.tools } : {}),
    async createSandbox(options) {
      let real: Sandbox | null = null
      let started = false
      const backend = async () => (real ??= await inner.createSandbox(options))
      const use = async () => {
        started = true
        return backend()
      }
      // cwd and resolvePath are needed synchronously at init; ask the backend
      // for them only once something real happens, and use the conventional
      // default until then.
      let cwd = hooks.cwd ?? '/workspace'
      const resolve = (p: string) => (p.startsWith('/') ? p : `${cwd.replace(/\/$/, '')}/${p}`)
      const isDiscovery = (p: string) => !started && (DISCOVERY.test(resolve(p)) || resolve(p) === cwd)

      const sandbox: Sandbox = {
        get cwd() {
          return real?.cwd ?? cwd
        },
        set cwd(value: string) {
          cwd = value
        },
        resolvePath: (p: string) => (real ? real.resolvePath(p) : resolve(p)),
        async exec(command, execOptions) {
          hooks.onExec(command)
          return (await use()).exec(command, execOptions)
        },
        async readFile(path) {
          return (await use()).readFile(path)
        },
        async readFileBuffer(path) {
          return (await use()).readFileBuffer(path)
        },
        async writeFile(path, content) {
          return (await use()).writeFile(path, content)
        },
        async stat(path) {
          if (isDiscovery(path) && resolve(path) !== cwd) throw new Error(`ENOENT: ${path}`)
          if (isDiscovery(path)) return { isFile: false, isDirectory: true }
          return (await use()).stat(path)
        },
        async readdir(path) {
          if (isDiscovery(path)) return []
          return (await use()).readdir(path)
        },
        async exists(path) {
          if (isDiscovery(path)) return resolve(path) === cwd
          return (await use()).exists(path)
        },
        async mkdir(path, mkdirOptions) {
          return (await use()).mkdir(path, mkdirOptions)
        },
        async rm(path, rmOptions) {
          return (await use()).rm(path, rmOptions)
        },
      }
      return sandbox
    },
  }
}
