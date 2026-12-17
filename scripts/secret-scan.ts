/**
 * Fails if a tracked file looks like it contains a real credential or an
 * internal Tier2 identifier. Run before every push, and before going public.
 */
import { $ } from 'bun'

const PATTERNS: Array<[string, RegExp]> = [
  ['Slack token', /xox[baprs]-[0-9A-Za-z-]{10,}/],
  ['Anthropic key', /sk-ant-[A-Za-z0-9_-]{20,}/],
  ['OpenAI key', /sk-(?:proj-)?[A-Za-z0-9]{32,}/],
  ['E2B key', /e2b_[A-Za-z0-9]{20,}/],
  ['GitHub token', /gh[pousr]_[A-Za-z0-9]{30,}/],
  ['Private key', /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/],
  ['Vercel AI Gateway key', /vck_[A-Za-z0-9]{20,}/],
  ['Supabase project URL', /[a-z0-9]{20}\.supabase\.co/],
]

/** Obvious fixtures used by the tests. */
const ALLOWED = ['xoxb-test-token']

const files = (await $`git ls-files --cached --others --exclude-standard`.text()).split('\n').filter((f) => f && !f.endsWith('bun.lock') && f !== 'scripts/secret-scan.ts')
let hits = 0
for (const file of files) {
  const text = await Bun.file(file).text().catch(() => '')
  text.split('\n').forEach((line, i) => {
    for (const [name, re] of PATTERNS) {
      if (re.test(ALLOWED.reduce((l, a) => l.replaceAll(a, ''), line))) {
        hits++
        console.error(`${file}:${i + 1}: possible ${name}`)
      }
    }
  })
}
if (hits) {
  console.error(`\n✗ ${hits} possible secret(s). Remove them (and rotate them) before committing.`)
  process.exit(1)
}
console.log(`✓ no secrets found in ${files.length} tracked and unignored files`)
