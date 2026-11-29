/**
 * One-time setup: creates the D1 database, writes its id into wrangler.jsonc,
 * generates SECRET_KEY and SETUP_TOKEN into .dev.vars, and applies migrations
 * locally. With --remote it also uploads the secrets to the deployed Worker.
 *
 *   bun run setup            # local dev
 *   bun run setup --remote   # also create remote secrets (needs wrangler login)
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { $ } from 'bun'

const app = join(import.meta.dir, '..', 'apps', 'agent')
const wranglerPath = join(app, 'wrangler.jsonc')
const devVarsPath = join(app, '.dev.vars')
const remote = process.argv.includes('--remote')
const wrangler = join(app, 'node_modules', '.bin', 'wrangler')

function random(bytes: number): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString('hex')
}

function readVars(): Record<string, string> {
  if (!existsSync(devVarsPath)) return {}
  const vars: Record<string, string> = {}
  for (const line of readFileSync(devVarsPath, 'utf8').split('\n')) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim())
    if (match) vars[match[1]!] = match[2]!
  }
  return vars
}

// 1. Secrets for local dev.
const vars = readVars()
let changed = false
if (!vars.SECRET_KEY) { vars.SECRET_KEY = random(32); changed = true }
if (!vars.SETUP_TOKEN) { vars.SETUP_TOKEN = random(12); changed = true }
if (changed) {
  writeFileSync(devVarsPath, Object.entries(vars).map(([k, v]) => `${k}=${v}`).join('\n') + '\n')
  console.log('✓ wrote SECRET_KEY and SETUP_TOKEN to apps/agent/.dev.vars')
} else {
  console.log('✓ .dev.vars already has SECRET_KEY and SETUP_TOKEN')
}

// 2. D1 database (remote only; local dev uses a local SQLite file automatically).
const config = readFileSync(wranglerPath, 'utf8')
if (remote) {
  if (config.includes('00000000-0000-0000-0000-000000000000')) {
    const out = await $`${wrangler} d1 create tier2-agent`.cwd(app).nothrow().text()
    const id = /"database_id":\s*"([0-9a-f-]{36})"/.exec(out)?.[1] ?? /database_id\s*=\s*"([0-9a-f-]{36})"/.exec(out)?.[1]
    if (!id) {
      console.error(out)
      console.error('✗ could not create the D1 database. If it already exists, put its id into wrangler.jsonc (wrangler d1 list).')
      process.exit(1)
    }
    writeFileSync(wranglerPath, config.replace('00000000-0000-0000-0000-000000000000', id))
    console.log(`✓ created D1 database tier2-agent (${id})`)
  } else {
    console.log('✓ wrangler.jsonc already has a database id')
  }
  for (const key of ['SECRET_KEY', 'SETUP_TOKEN'] as const) {
    await $`echo ${vars[key]!} | ${wrangler} secret put ${key}`.cwd(app).quiet().nothrow()
    console.log(`✓ uploaded ${key} as a Worker secret`)
  }
}

// 3. Local migrations.
await $`${wrangler} d1 migrations apply DB --local`.cwd(app).quiet().nothrow()
console.log('✓ applied migrations to the local database')

console.log(`
Next:
  bun run dev        then open the printed URL and create your workspace
  setup token:       ${vars.SETUP_TOKEN}
${remote ? '  bun run deploy     to ship it\n' : '  bun run setup --remote && bun run deploy   to ship it to Cloudflare\n'}`)
