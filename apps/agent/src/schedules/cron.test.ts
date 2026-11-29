import { describe, expect, test } from 'bun:test'
import { describeCron, isValidCron, nextCronRun } from './cron.ts'

const at = (iso: string) => Date.parse(iso)

describe('cron', () => {
  test('every 15 minutes', () => {
    expect(nextCronRun('*/15 * * * *', 'UTC', at('2026-01-01T10:07:30Z'))).toBe(at('2026-01-01T10:15:00Z'))
  })

  test('is strictly after', () => {
    expect(nextCronRun('0 9 * * *', 'UTC', at('2026-01-01T09:00:00Z'))).toBe(at('2026-01-02T09:00:00Z'))
  })

  test('weekdays at 9 in a timezone', () => {
    // 2026-01-03 is a Saturday. Next weekday 09:00 in Kolkata is Monday 03:30Z.
    expect(nextCronRun('0 9 * * 1-5', 'Asia/Kolkata', at('2026-01-03T00:00:00Z'))).toBe(at('2026-01-05T03:30:00Z'))
  })

  test('names and aliases', () => {
    expect(nextCronRun('30 8 * * mon', 'UTC', at('2026-01-01T00:00:00Z'))).toBe(at('2026-01-05T08:30:00Z'))
    expect(nextCronRun('@daily', 'UTC', at('2026-01-01T00:00:01Z'))).toBe(at('2026-01-02T00:00:00Z'))
  })

  test('dom or dow when both restricted', () => {
    // 1st of month OR Friday. 2026-01-02 is a Friday.
    expect(nextCronRun('0 0 1 * 5', 'UTC', at('2026-01-01T00:00:00Z'))).toBe(at('2026-01-02T00:00:00Z'))
  })

  test('daylight saving in New York', () => {
    expect(nextCronRun('0 9 * * *', 'America/New_York', at('2026-03-08T12:00:00Z'))).toBe(at('2026-03-08T13:00:00Z'))
  })

  test('validation', () => {
    expect(isValidCron('0 9 * * 1-5')).toBe(true)
    expect(isValidCron('61 * * * *')).toBe(false)
    expect(isValidCron('* * *')).toBe(false)
  })

  test('describe', () => {
    expect(describeCron('0 9 * * 1-5')).toBe('Weekdays at 09:00')
    expect(describeCron('*/5 * * * *')).toBe('Every 5 minutes')
  })
})
