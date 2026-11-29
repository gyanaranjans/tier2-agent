import * as v from 'valibot'
import { defineTool } from '@flue/runtime'

/**
 * Closes the open-loop task. Unlike Tier2, there is no "nothing handed over"
 * refusal here: every channel in this harness delivers the turn's final text
 * automatically, so the reply itself is the handover. The push-back that
 * matters (a turn ending on a question the agent could answer itself) is
 * applied in the finish hook from the reply text, whatever the task state.
 */
export function markTaskCompleteTool(deps: { close: (summary: string) => void }) {
  return defineTool({
    name: 'mark_task_complete',
    description:
      'Call when the thing the human asked for is done and you are giving them the result in this turn. ' +
      'It closes the unit of work, so the next message starts fresh (and with a fresh tool budget). ' +
      'Not for progress updates. One line on what was delivered. If the human abandoned the request, start the summary with "abandoned:".',
    input: v.object({ summary: v.pipe(v.string(), v.minLength(1), v.maxLength(1200)) }),
    async run({ data }) {
      deps.close(data.summary)
      return 'Task closed. Now give the human the result in your reply.'
    },
  })
}
