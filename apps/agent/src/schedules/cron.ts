/**
 * Five-field cron (minute hour day-of-month month day-of-week), evaluated in an
 * IANA timezone. Supports `*`, lists, ranges, steps, and the names jan-dec and
 * sun-sat. Day-of-month and day-of-week follow Vixie cron: when both are
 * restricted, a day matches if either does.
 */

interface CronSpec {
  minute: Set<number>
  hour: Set<number>
  dom: Set<number>
  month: Set<number>
  dow: Set<number>
  domStar: boolean
  dowStar: boolean
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']

const ALIASES: Record<string, string> = {
  '@hourly': '0 * * * *',
  '@daily': '0 0 * * *',
  '@midnight': '0 0 * * *',
  '@weekly': '0 0 * * 0',
  '@monthly': '0 0 1 * *',
  '@yearly': '0 0 1 1 *',
  '@annually': '0 0 1 1 *',
}

function parseField(field: string, min: number, max: number, names?: string[]): Set<number> {
  const out = new Set<number>()
  const toNumber = (token: string): number => {
    const named = names?.indexOf(token.toLowerCase()) ?? -1
    const value = named >= 0 ? named + (names === MONTHS ? 1 : 0) : Number(token)
    if (!Number.isInteger(value)) throw new Error(`Invalid cron value "${token}"`)
    return value
  }
  for (const part of field.split(',')) {
    const [range, stepRaw] = part.split('/')
    const step = stepRaw === undefined ? 1 : Number(stepRaw)
    if (!Number.isInteger(step) || step < 1) throw new Error(`Invalid cron step "${part}"`)
    let lo = min
    let hi = max
    if (range !== '*') {
      const [a, b] = range!.split('-')
      lo = toNumber(a!)
      hi = b === undefined ? (stepRaw === undefined ? lo : max) : toNumber(b)
    }
    if (lo < min || hi > max || lo > hi) throw new Error(`Cron value out of range in "${part}" (${min}-${max})`)
    for (let v = lo; v <= hi; v += step) out.add(v)
  }
  return out
}

export function parseCron(expression: string): CronSpec {
  const expanded = ALIASES[expression.trim().toLowerCase()] ?? expression.trim()
  const fields = expanded.split(/\s+/)
  if (fields.length !== 5) throw new Error('Cron needs five fields: minute hour day-of-month month day-of-week')
  const [minute, hour, dom, month, dow] = fields as [string, string, string, string, string]
  const dowSet = parseField(dow, 0, 7, DAYS)
  if (dowSet.has(7)) { dowSet.delete(7); dowSet.add(0) }
  return {
    minute: parseField(minute, 0, 59),
    hour: parseField(hour, 0, 23),
    dom: parseField(dom, 1, 31),
    month: parseField(month, 1, 12, MONTHS),
    dow: dowSet,
    domStar: dom === '*',
    dowStar: dow === '*',
  }
}

export function isValidCron(expression: string): boolean {
  try {
    parseCron(expression)
    return true
  } catch {
    return false
  }
}

const formatters = new Map<string, Intl.DateTimeFormat>()

function localParts(ms: number, timeZone: string) {
  let fmt = formatters.get(timeZone)
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      weekday: 'short',
    })
    formatters.set(timeZone, fmt)
  }
  const parts: Record<string, string> = {}
  for (const part of fmt.formatToParts(new Date(ms))) parts[part.type] = part.value
  return {
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    dow: DAYS.indexOf((parts.weekday ?? 'Sun').slice(0, 3).toLowerCase()),
  }
}

export function isValidTimezone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone })
    return true
  } catch {
    return false
  }
}

/** The first matching minute strictly after `after`, or null within a year. */
export function nextCronRun(expression: string, timeZone: string, after: number = Date.now()): number | null {
  const spec = parseCron(expression)
  const MINUTE = 60_000
  let t = Math.floor(after / MINUTE) * MINUTE + MINUTE
  const limit = after + 366 * 24 * 60 * MINUTE
  while (t <= limit) {
    const p = localParts(t, timeZone)
    const domOk = spec.dom.has(p.day)
    const dowOk = spec.dow.has(p.dow)
    const dayOk = spec.domStar && spec.dowStar ? true : spec.domStar ? dowOk : spec.dowStar ? domOk : domOk || dowOk
    if (!spec.month.has(p.month) || !dayOk) {
      t += ((23 - p.hour) * 60 + (60 - p.minute)) * MINUTE
      continue
    }
    if (!spec.hour.has(p.hour)) {
      t += (60 - p.minute) * MINUTE
      continue
    }
    if (!spec.minute.has(p.minute)) {
      t += MINUTE
      continue
    }
    return t
  }
  return null
}

/** Plain-language description for the console, best effort. */
export function describeCron(expression: string): string {
  const expanded = ALIASES[expression.trim().toLowerCase()] ?? expression.trim()
  const [minute, hour, dom, month, dow] = expanded.split(/\s+/)
  if (minute === '*' && hour === '*') return 'Every minute'
  if (/^\*\/\d+$/.test(minute ?? '') && hour === '*') return `Every ${minute!.slice(2)} minutes`
  if (/^\d+$/.test(minute ?? '') && hour === '*') return `Every hour at :${minute!.padStart(2, '0')}`
  if (/^\d+$/.test(minute ?? '') && /^\d+$/.test(hour ?? '')) {
    const time = `${hour!.padStart(2, '0')}:${minute!.padStart(2, '0')}`
    if (dom === '*' && month === '*' && dow === '*') return `Every day at ${time}`
    if (dom === '*' && month === '*' && dow === '1-5') return `Weekdays at ${time}`
    if (dom === '*' && month === '*' && /^\d$/.test(dow ?? '')) return `Every ${['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][Number(dow) % 7]} at ${time}`
    if (/^\d+$/.test(dom ?? '') && month === '*' && dow === '*') return `Monthly on day ${dom} at ${time}`
  }
  return expression
}
