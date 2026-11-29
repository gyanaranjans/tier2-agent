/**
 * E2B sandbox adapter (agent sandbox mode "e2b"). A lean port of Tier2's
 * production adapter (apps/agent/src/sandbox/e2b-adapter.ts), without the
 * egress allowlist (a v1.1 item).
 *
 * Lifecycle lessons kept from production:
 * - The sandbox id lives in conversation persistent state, so a Durable
 *   Object eviction reconnects instead of creating a second VM.
 * - The E2B-side lifetime is re-armed on every connect and is deliberately
 *   longer than the gap between a crashed turn and its retry. When the two
 *   were equal, a resumed turn found its sandbox already killed and lost the
 *   work it had installed and rendered, three times in one session.
 * - Binary writes never round-trip through TextDecoder, which corrupts
 *   archives before tar sees them.
 */
import { Sandbox } from 'e2b'
import { sandboxFromDriver, type SandboxDriver, type SandboxFactory } from '@flue/runtime'

const SANDBOX_LIFETIME_MS = 30 * 60 * 1000

export interface E2bOptions {
  apiKey: string
  template?: string
  domain?: string
  sandboxId: string | null
  setSandboxId: (id: string | null) => void
}

export function e2bSandbox(opts: E2bOptions): SandboxFactory {
  let current: Sandbox | null = null
  let sandboxId = opts.sandboxId

  async function ensure(): Promise<Sandbox> {
    if (current) return current
    const common = { apiKey: opts.apiKey, ...(opts.domain ? { domain: opts.domain } : {}) }
    if (sandboxId) {
      try {
        current = await Sandbox.connect(sandboxId, { ...common, timeoutMs: SANDBOX_LIFETIME_MS })
        return current
      } catch (error) {
        console.warn(`[e2b] could not reconnect ${sandboxId}, creating a new sandbox`, error)
      }
    }
    current = await Sandbox.create(opts.template ?? 'base', { ...common, timeoutMs: SANDBOX_LIFETIME_MS })
    sandboxId = current.sandboxId
    opts.setSandboxId(sandboxId)
    return current
  }

  function shell(command: string, options?: { cwd?: string; env?: Record<string, string> }): string {
    let cmd = command
    if (options?.cwd) cmd = `cd ${JSON.stringify(options.cwd)} && ${cmd}`
    if (options?.env) {
      const exports = Object.entries(options.env).map(([k, v]) => `export ${k}=${JSON.stringify(v)}`).join(' && ')
      if (exports) cmd = `${exports} && ${cmd}`
    }
    return cmd
  }

  const driver: SandboxDriver = {
    async exec(command, options) {
      const sbx = await ensure()
      try {
        const result = await sbx.commands.run(shell(command, options), { timeoutMs: options?.timeoutMs ?? 120_000 })
        return { stdout: result.stdout ?? '', stderr: result.stderr ?? '', exitCode: result.exitCode ?? 0 }
      } catch (error: any) {
        // CommandExitError carries the result of a non-zero exit; that is a result, not a failure.
        if (typeof error?.exitCode === 'number') return { stdout: error.stdout ?? '', stderr: error.stderr ?? String(error), exitCode: error.exitCode }
        throw error
      }
    },
    async readFile(path) {
      return (await ensure()).files.read(path)
    },
    async readFileBuffer(path) {
      return (await ensure()).files.read(path, { format: 'bytes' })
    },
    async writeFile(path, content) {
      const sbx = await ensure()
      if (typeof content === 'string') {
        await sbx.files.write(path, content)
        return
      }
      const buffer = content.byteOffset === 0 && content.byteLength === content.buffer.byteLength
        ? content.buffer
        : content.buffer.slice(content.byteOffset, content.byteOffset + content.byteLength)
      await sbx.files.write(path, buffer as ArrayBuffer)
    },
    async stat(path) {
      const info = await (await ensure()).files.getInfo(path)
      const isDirectory = info.type === 'dir'
      return { isFile: !isDirectory, isDirectory, size: info.size, mtime: info.modifiedTime }
    },
    async readdir(path) {
      return (await (await ensure()).files.list(path)).map((entry) => entry.name)
    },
    async exists(path) {
      try {
        await (await ensure()).files.getInfo(path)
        return true
      } catch {
        return false
      }
    },
    async mkdir(path, options) {
      await (await ensure()).commands.run(`mkdir ${options?.recursive ? '-p ' : ''}${JSON.stringify(path)}`)
    },
    async rm(path, options) {
      const flags = [options?.recursive ? '-r' : '', options?.force ? '-f' : ''].filter(Boolean).join(' ')
      await (await ensure()).commands.run(`rm ${flags} ${JSON.stringify(path)}`)
    },
  }

  return {
    async createSandbox() {
      return sandboxFromDriver(driver, '/home/user')
    },
  }
}
