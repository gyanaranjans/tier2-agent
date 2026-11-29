/**
 * Open-loop task state: what the human asked for, whether it has been handed
 * over, and what the agent last told them. Ported from Tier2's
 * hooks/use-open-loop.ts.
 *
 * The failure this exists for: a Slack DM asks for a rendered video. Turn one
 * posts "I need the song file" and ends. Turn two ("just figure it out")
 * starts from a blank prompt, so the model re-reads the thread as a fresh
 * request, asks again, and ends. Four turns in a row. Nothing in the harness
 * said "you are mid-task and have delivered nothing".
 *
 * The task record is harness-owned, not model-owned: it opens on the first
 * human message of a unit of work, collects follow-ups, and closes only when
 * `mark_task_complete` says the deliverable exists.
 */

export interface OpenTask {
  goal: string
  openedAt: string
  followups: string[]
  lastStatus: string
  handedOver: boolean
  status: 'open' | 'done'
}

const MAX_FOLLOWUPS = 8

export function openTaskFrom(body: string): OpenTask {
  return { goal: body.slice(0, 600), openedAt: new Date().toISOString(), followups: [], lastStatus: '', handedOver: false, status: 'open' }
}

/** A human message either starts a unit of work or is a follow-up on the open one. */
export function absorbHumanMessage(prev: OpenTask | null, body: string): OpenTask {
  const text = body.trim()
  if (!prev || prev.status === 'done') return openTaskFrom(text)
  return { ...prev, followups: [...prev.followups, text.slice(0, 300)].slice(-MAX_FOLLOWUPS) }
}

/** Something reached the human: a final answer, a file, a posted result. */
export function recordHandover(prev: OpenTask | null, summary: string): OpenTask | null {
  if (!prev || prev.status === 'done') return prev
  return { ...prev, handedOver: true, lastStatus: summary.trim().slice(0, 500) }
}

/** A progress update reached the human. It is not the deliverable. */
export function recordStatus(prev: OpenTask | null, text: string): OpenTask | null {
  if (!prev || prev.status === 'done') return prev
  return { ...prev, lastStatus: text.trim().slice(0, 500) }
}

export function closeTask(prev: OpenTask | null, summary: string): OpenTask | null {
  if (!prev) return prev
  return { ...prev, status: 'done', handedOver: true, lastStatus: summary.trim().slice(0, 500) }
}

/**
 * The tool is not an end-turn button; it is the statement that the human has
 * the thing they asked for, and the harness knows whether anything was sent.
 */
export function canCloseTask(task: OpenTask | null, summary: string): { ok: true } | { ok: false; reason: string } {
  if (!task || task.status === 'done') return { ok: true }
  if (summary.trim().toLowerCase().startsWith('abandoned:')) return { ok: true }
  if (task.handedOver) return { ok: true }
  return {
    ok: false,
    reason:
      'Refused: nothing has been handed over in this task yet. A status update or a question is not a deliverable. ' +
      'Finish the work and give the human the result first. If the human has clearly moved on, call this again with a summary starting "abandoned:".',
  }
}

export function hasUnfinishedWork(task: OpenTask | null): task is OpenTask {
  return !!task && task.status === 'open' && (task.followups.length > 0 || task.lastStatus.length > 0)
}

export function buildUnfinishedWorkInstruction(task: OpenTask): string {
  const followups = task.followups.length ? task.followups.map((f) => `- "${f}"`).join('\n') : '- (none yet)'
  return `## UNFINISHED WORK IN THIS CONVERSATION

You are mid-task. The deliverable has not been handed over yet.

Original request (opened ${task.openedAt}):
"${task.goal}"

What you last told the human:
"${task.lastStatus || '(nothing yet)'}"

The human's later messages on this task, oldest first:
${followups}

The message you are handling now continues this work unless it is clearly a new request. Continue from where you left off, using everything already established above. Do not re-ask for anything the human already answered or waved off. When the deliverable has been handed over, call \`mark_task_complete\`. If the human has moved on to something unrelated, call \`mark_task_complete\` with a summary starting "abandoned:" and handle the new request.`
}

export const WORK_ETHIC_INSTRUCTION = `## FINISHING WORK

A status message is not a result. Keep working until the deliverable exists or you have hit a real blocker and said exactly what it is.

A real blocker is information only the human has. A missing tool is not one: if you have a sandbox, it is yours and you may install anything (sudo apt-get, pip, npm). A failed approach is not one either: try at least two different approaches before saying you are stuck, and name what you tried. Never end a turn on a question you could answer yourself by searching or trying. When the human says to decide for yourself, decide, and say what you chose.

Say only what you verified.`

const ASKS_HUMAN = [
  /\?\s*$/,
  /\b(i need|i'll need|i would need|could you|can you (send|share|provide|upload)|please (provide|send|share|upload|confirm)|let me know|do you want me to|would you like me to|which (one|option) )/i,
]

/** The turn ended by handing the work back to the human. */
export function endsAskingHuman(text: string): boolean {
  const tail = text.trim().slice(-400)
  return tail.length > 0 && ASKS_HUMAN.some((re) => re.test(tail))
}

const SMALL_TALK = /^(hi+|hey+|hello+|yo|thanks?|thank you|thx|ty|ok(ay)?|cool|great|nice|got it|sounds good|good (morning|afternoon|evening|night)|bye|cheers|👍|🙏)[\s!.,]*$/i

export function isSmallTalk(text: string): boolean {
  return SMALL_TALK.test(text.trim())
}

export const CONTINUE_NUDGE = [
  'Before this turn ends: you are handing the work back to the human.',
  'Is what you asked for something you could find, install, decide or try yourself with the tools you have? If yes, do it now in this same turn.',
  'Stop only when the deliverable exists, or when you are blocked on information only the human has. In that case say exactly what you tried.',
].join(' ')
