import { describe, expect, test } from 'bun:test'
import { absorbHumanMessage, canCloseTask, closeTask, endsAskingHuman, isSmallTalk, recordHandover } from './open-loop.ts'
import { chargeToolCall, freshBudget, loopNudge, shouldStartNewBurst } from './budget.ts'
import { capHead, capTail } from './memory-caps.ts'

describe('open loop', () => {
  test('first message opens, later ones are follow-ups', () => {
    const task = absorbHumanMessage(null, 'render the video')
    const next = absorbHumanMessage(task, 'just pick a song')
    expect(next.goal).toBe('render the video')
    expect(next.followups).toEqual(['just pick a song'])
  })

  test('a closed task starts fresh', () => {
    const done = closeTask(absorbHumanMessage(null, 'a'), 'done')
    expect(absorbHumanMessage(done, 'b').goal).toBe('b')
  })

  test('cannot close before a handover unless abandoned', () => {
    const task = absorbHumanMessage(null, 'x')
    expect(canCloseTask(task, 'done').ok).toBe(false)
    expect(canCloseTask(task, 'abandoned: moved on').ok).toBe(true)
    expect(canCloseTask(recordHandover(task, 'sent'), 'done').ok).toBe(true)
  })

  test('detects a turn that hands work back', () => {
    expect(endsAskingHuman('I need the song file to continue.')).toBe(true)
    expect(endsAskingHuman('Which one should I use?')).toBe(true)
    expect(endsAskingHuman('Here is the summary you asked for.')).toBe(false)
  })

  test('small talk', () => {
    expect(isSmallTalk('thanks!')).toBe(true)
    expect(isSmallTalk('thanks, now deploy it')).toBe(false)
  })
})

describe('budget', () => {
  test('caps tool calls', () => {
    let state = freshBudget(0)
    for (let i = 0; i < 3; i++) state = chargeToolCall(state, `t${i}`, { toolCalls: 3, minutes: 10 }, 1).state
    expect(chargeToolCall(state, 'x', { toolCalls: 3, minutes: 10 }, 1).ok).toBe(false)
  })

  test('caps minutes', () => {
    const state = freshBudget(1)
    expect(chargeToolCall(state, 'x', { toolCalls: 10, minutes: 1 }, 61_002).ok).toBe(false)
  })

  test('tracks tools used and loops', () => {
    let state = freshBudget(0)
    for (let i = 0; i < 5; i++) state = chargeToolCall(state, 'web_search', { toolCalls: 99, minutes: 99 }, 1).state
    expect(state.toolsUsed).toEqual(['web_search'])
    expect(loopNudge(state)).toContain('web_search')
  })

  test('new burst after idle or a closed task', () => {
    expect(shouldStartNewBurst({ priorTaskDone: false, lastWorkAt: 1000, now: 2000 })).toBe(false)
    expect(shouldStartNewBurst({ priorTaskDone: true, lastWorkAt: 1000, now: 2000 })).toBe(true)
    expect(shouldStartNewBurst({ priorTaskDone: false, lastWorkAt: 1000, now: 1000 + 21 * 60_000 })).toBe(true)
  })
})

describe('memory caps', () => {
  test('tail keeps the newest entries', () => {
    const content = Array.from({ length: 50 }, (_, i) => `- fact ${i}`).join('\n')
    const capped = capTail('MEMORY.md', content, 100)
    expect(capped).toContain('fact 49')
    expect(capped).not.toContain('fact 0\n')
  })

  test('head keeps the start', () => {
    expect(capHead('TEAM.md', 'abcdef', 3)).toContain('abc')
  })
})
