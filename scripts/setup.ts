/**
 * One-time setup. Local setup creates local-only secrets and runs migrations.
 * Remote setup provisions D1 only. Set production secrets separately on your
 * Worker to avoid copying local secrets or rotating deployed credentials.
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

if (remote) {
  const config = readFileSync(wranglerPath, 'utf8')
  const existingWorker = /"name":\s*"([^"]+)"/.exec(config)?.[1]
  const existingDb = /"database_name":\s*"([^"]+)"/.exec(config)?.[1]
  const pendingId = '00000000-0000-0000-0000-000000000000'
  const installedId = /"database_id":\s*"([^"]+)"/.exec(config)?.[1]
  const installName = process.env.TIER2_INSTALL_NAME ?? existingWorker
  if (!existingWorker || !existingDb || !installedId || !installName ||
      !/^[a-z][a-z0-9-]{0,61}[a-z0-9]$/.test(installName) || installName === 'tier2-agent') {
    throw new Error('Use a distinct lowercase Worker and D1 name (2-63 letters, digits or hyphens), not tier2-agent.')
  }
  if (installedId === pendingId) {
    // Provision a new database. If the name already exists, Wrangler stops;
    // this never looks up or adopts an existing database by its name.
    const out = await $`${wrangler} d1 create ${installName} --update-config=false`.cwd(app).text()
    const id = /"database_id":\s*"([0-9a-f-]{36})"/.exec(out)?.[1] ?? /database_id\s*=\s*"([0-9a-f-]{36})"/.exec(out)?.[1]
    if (!id || id === pendingId) throw new Error('Cloudflare did not return a new D1 database ID. Check D1 for the newly created resource before retrying.')
    const next = config
      .replace(/("name":\s*")[^"]+(")/, `$1${installName}$2`)
      .replace(/("database_name":\s*")[^"]+(")/, `$1${installName}$2`)
      .replace(pendingId, id)
    writeFileSync(wranglerPath, next)
    console.log(`✓ created and bound a fresh D1 database for ${installName}`)
  } else {
    if (installName !== existingWorker || existingDb !== existingWorker) {
      throw new Error('This checkout already binds a database. Use a fresh checkout to choose a different installation name.')
    }
    console.log(`✓ kept the existing D1 binding for ${installName}; verify it belongs to this installation`)
  }
  console.log('Check Workers & Pages in the signed-in account to make sure this Worker name is unused on a first install.')
  console.log('Next: bun run deploy, then configure separate production secrets as described in the README.')
} else {
  const vars = readVars()
  let changed = false
  if (!vars.SECRET_KEY) { vars.SECRET_KEY = random(32); changed = true }
  if (!vars.SETUP_TOKEN) { vars.SETUP_TOKEN = random(12); changed = true }
  if (changed) {
    writeFileSync(devVarsPath, Object.entries(vars).map(([k, v]) => `${k}=${v}`).join('\n') + '\n', { mode: 0o600 })
    console.log('✓ wrote SECRET_KEY and SETUP_TOKEN to apps/agent/.dev.vars')
  } else {
    console.log('✓ .dev.vars already has SECRET_KEY and SETUP_TOKEN')
  }

  await $`${wrangler} d1 migrations apply DB --local`.cwd(app).quiet()
  console.log('✓ applied migrations to the local database')
  console.log('Next: bun run dev, then use the SETUP_TOKEN in apps/agent/.dev.vars to create a workspace.')
}
