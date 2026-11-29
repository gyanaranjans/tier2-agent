/**
 * Work budgets. Ported from Tier2's lib/budget.ts and the finish-hook logic
 * in agents/support.ts.
 *
 * The budget bounds one burst of work, not the age of the conversation. A
 * Slack DM is one conversation for life; when the clock was per-thread, every
 * message 55 minutes after the first hit "time limit reached" on its first
 * tool call, forever.
 */

/** A conversation idle this long since its last tool call starts a new unit of work. */
export const IDLE_RESET_MS = 20 * 60 * 1000

/** Same tool this many times in a row without another tool in between is a loop. */
export const LOOP_THRESHOLD = 5

export interface BudgetState {
  toolCalls: number
  startedAt: number
  lastWorkAt: number
  lastTool: string
  sameToolRun: number
  /** Tools used in this unit of work. Drives memory trust (memory/trust.ts). */
  toolsUsed: string[]
}

export const EMPTY_BUDGET: BudgetState = { toolCalls: 0, startedAt: 0, lastWorkAt: 0, lastTool: '', sameToolRun: 0, toolsUsed: [] }

export function shouldStartNewBurst(input: { priorTaskDone: boolean; lastWorkAt: number; now: number }): boolean {
  if (input.priorTaskDone) return true
  if (input.lastWorkAt === 0) return true
  return input.now - input.lastWorkAt > IDLE_RESET_MS
}

export function freshBudget(now: number): BudgetState {
  return { ...EMPTY_BUDGET, startedAt: now }
}

export type BudgetVerdict = { ok: true; state: BudgetState } | { ok: false; state: BudgetState; reason: string }

export function chargeToolCall(state: BudgetState, tool: string, limits: { toolCalls: number; minutes: number }, now: number): BudgetVerdict {
  const started = state.startedAt || now
  const next: BudgetState = {
    toolCalls: state.toolCalls + 1,
    startedAt: started,
    lastWorkAt: now,
    lastTool: tool,
    sameToolRun: state.lastTool === tool ? state.sameToolRun + 1 : 1,
    toolsUsed: state.toolsUsed.includes(tool) ? state.toolsUsed : [...state.toolsUsed, tool],
  }
  if (next.toolCalls > limits.toolCalls) {
    return { ok: false, state: next, reason: `Tool budget used up (${limits.toolCalls} calls for this request). Stop calling tools and give the human your answer with what you have, saying what is unfinished.` }
  }
  if (now - started > limits.minutes * 60_000) {
    return { ok: false, state: next, reason: `Time budget used up (${limits.minutes} minutes for this request). Stop calling tools and give the human your answer with what you have, saying what is unfinished.` }
  }
  return { ok: true, state: next }
}

export function loopNudge(state: BudgetState): string | null {
  if (state.sameToolRun < LOOP_THRESHOLD) return null
  return `You have called ${state.lastTool} ${state.sameToolRun} times in a row. Step back: try a different approach, or answer with what you already know.`
}
