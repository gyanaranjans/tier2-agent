import { describe, expect, test } from 'bun:test'
import { decideFactStatus, factHash } from './trust.ts'

describe('memory trust', () => {
  test('a member with no outside reads is trusted', () => {
    expect(decideFactStatus({ memberSpeaking: true, toolsUsed: ['memory_read'] }, 'told me directly').status).toBe('approved')
  })

  test('reading the web taints the session', () => {
    const result = decideFactStatus({ memberSpeaking: true, toolsUsed: ['web_fetch'] }, 'own analysis')
    expect(result.status).toBe('proposed')
    expect(result.reasons.join(' ')).toContain('web_fetch')
  })

  test('a non-member is never trusted', () => {
    expect(decideFactStatus({ memberSpeaking: false, toolsUsed: [] }, 'x').status).toBe('proposed')
  })

  test('the source text can only make it stricter', () => {
    expect(decideFactStatus({ memberSpeaking: true, toolsUsed: [] }, 'according to https://example.com').status).toBe('proposed')
  })

  test('hash ignores whitespace and case', () => {
    expect(factHash('Deploys  freeze on Fridays')).toBe(factHash('deploys freeze on fridays '))
  })
})
