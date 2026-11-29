/**
 * Slack markup in both directions. Pure string work.
 */

/**
 * Slack delivers `<https://x.com|x.com>` for links, `<#C123|name>` for
 * channels, `<!here>` for broadcasts, and HTML escapes. User mentions
 * (`<@U123>`) are kept so the agent can tag that person back. Ported from
 * Tier2's packages/copy `fromSlackMrkdwn`.
 */
export function fromSlackMrkdwn(text: string): string {
  return text
    .replace(/<((?:https?|mailto):[^|>\s]+)\|([^>]+)>/g, (_, url: string, label: string) => {
      const bare = url.replace(/^(?:https?:\/\/|mailto:)/, '').replace(/\/$/, '')
      return label === bare || label === url ? label : `${label} (${url})`
    })
    .replace(/<((?:https?|mailto):[^>\s]+)>/g, '$1')
    .replace(/<#[A-Z0-9]+\|([^>]+)>/g, '#$1')
    .replace(/<!(here|channel|everyone)(?:\|[^>]*)?>/g, '@$1')
    .replace(/<!subteam\^[A-Z0-9]+\|([^>]+)>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

/** Strip the bot's own mention from the start of a message. */
export function stripBotMention(text: string, botUserId: string | null | undefined): string {
  if (!botUserId) return text.trim()
  return text.replace(new RegExp(`<@${botUserId}>\\s*`, 'g'), '').trim()
}

/**
 * Markdown (what models write) to Slack mrkdwn. Handles the cases that look
 * broken if left alone: bold, links, headings, strikethrough and bullets.
 * Code spans and fences are left untouched.
 */
export function toSlackMrkdwn(markdown: string): string {
  const segments = markdown.split(/(```[\s\S]*?```|`[^`\n]+`)/g)
  return segments
    .map((segment, index) => {
      if (index % 2 === 1) return segment
      return segment
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/^#{1,6}\s+(.+)$/gm, '*$1*')
        .replace(/\*\*(.+?)\*\*/g, '*$1*')
        .replace(/__(.+?)__/g, '*$1*')
        .replace(/~~(.+?)~~/g, '~$1~')
        .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<$2|$1>')
        .replace(/^(\s*)[-*]\s+/gm, '$1• ')
        .replace(/&lt;@([A-Z0-9]+)&gt;/g, '<@$1>')
        .replace(/&lt;#([A-Z0-9]+)(\|[^&]*)?&gt;/g, '<#$1$2>')
    })
    .join('')
}

/** Slack rejects messages over ~40k chars and renders poorly past ~3.5k per block. */
export function chunkForSlack(text: string, max = 3500): string[] {
  if (text.length <= max) return [text]
  const chunks: string[] = []
  let rest = text
  while (rest.length > max) {
    let cut = rest.lastIndexOf('\n\n', max)
    if (cut < max / 2) cut = rest.lastIndexOf('\n', max)
    if (cut < max / 2) cut = max
    chunks.push(rest.slice(0, cut))
    rest = rest.slice(cut).replace(/^\n+/, '')
  }
  if (rest) chunks.push(rest)
  return chunks
}

/** No em dash, en dash or horizontal bar in anything the team reads (Tier2 house rule). */
export function stripLongDashes(text: string): string {
  if (!text) return text
  return text
    .replace(/(\d)\s*[—–―]\s*(\d)/g, '$1-$2')
    .replace(/\s+[—–―]\s+/g, ', ')
    .replace(/[—–―]/g, ', ')
    .replace(/,\s*,/g, ',')
    .replace(/\s+,/g, ',')
}
