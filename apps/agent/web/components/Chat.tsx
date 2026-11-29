import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { useFlueAgent, type FlueConversationMessage, type FlueConversationPart } from '@flue/react'
import { AlertTriangle, ArrowUp, Brain, Check, ChevronRight, Lock, Paperclip, Wrench, X } from 'lucide-react'
import { Markdown } from './Markdown.tsx'
import { Badge, Spinner, cx } from './ui.tsx'

type ToolPart = Extract<FlueConversationPart, { type: 'dynamic-tool' }>

function pretty(value: unknown): string {
  if (value === undefined) return ''
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}

function ToolStep({ part }: { part: ToolPart }) {
  const [open, setOpen] = useState(false)
  const running = part.state === 'input-available'
  const failed = part.state === 'output-error'
  return (
    <div className="rounded-lg border border-line bg-surface-2/60">
      <button type="button" onClick={() => setOpen(!open)} className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs">
        <ChevronRight className={cx('size-3.5 text-ink-3 transition-transform', open && 'rotate-90')} />
        <Wrench className="size-3.5 text-ink-3" />
        <span className="font-mono font-medium text-ink">{part.toolName}</span>
        <span className="ml-auto flex items-center gap-1.5 text-ink-3">
          {part.durationMs !== undefined && <span className="tabular">{(part.durationMs / 1000).toFixed(1)}s</span>}
          {running ? <Spinner className="size-3.5" /> : failed ? <X className="size-3.5 text-danger" /> : <Check className="size-3.5 text-ok" />}
        </span>
      </button>
      {open && (
        <div className="flex flex-col gap-2 border-t border-line px-3 py-2.5">
          <div>
            <div className="mb-1 text-[10px] font-medium uppercase tracking-wider text-ink-3">Input</div>
            <pre className="max-h-60 overflow-auto rounded-md bg-code-bg p-2.5 font-mono text-[11px] leading-relaxed text-code-ink">{pretty(part.input) || '{}'}</pre>
          </div>
          {!running && (
            <div>
              <div className="mb-1 text-[10px] font-medium uppercase tracking-wider text-ink-3">{failed ? 'Error' : 'Output'}</div>
              <pre className={cx('max-h-80 overflow-auto rounded-md p-2.5 font-mono text-[11px] leading-relaxed', failed ? 'bg-danger-soft text-danger' : 'bg-code-bg text-code-ink')}>
                {failed ? part.errorText : pretty(part.output)}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function Reasoning({ text, streaming }: { text: string; streaming: boolean }) {
  const [open, setOpen] = useState(false)
  if (!text.trim()) return null
  return (
    <div>
      <button type="button" onClick={() => setOpen(!open)} className="flex items-center gap-1.5 text-xs text-ink-3 hover:text-ink-2">
        <Brain className="size-3.5" />
        {streaming ? 'Thinking' : 'Thought process'}
        <ChevronRight className={cx('size-3 transition-transform', open && 'rotate-90')} />
      </button>
      {open && <div className="mt-1.5 whitespace-pre-wrap border-l-2 border-line pl-3 text-xs leading-relaxed text-ink-2">{text}</div>}
    </div>
  )
}

function Part({ part }: { part: FlueConversationPart }) {
  if (part.type === 'text') return part.text.trim() ? <Markdown text={part.text} /> : null
  if (part.type === 'reasoning') return <Reasoning text={part.text} streaming={part.state === 'streaming'} />
  if (part.type === 'dynamic-tool') return <ToolStep part={part} />
  if (part.type === 'file') {
    if (part.mediaType.startsWith('image/') && part.url) return <img src={part.url} alt={part.filename ?? 'attachment'} className="max-h-72 rounded-lg border border-line" />
    return <a href={part.url} target="_blank" rel="noreferrer" className="text-sm text-accent-text underline">{part.filename ?? 'attachment'}</a>
  }
  return null
}

function signalLabel(message: FlueConversationMessage): string | null {
  const attrs = message.signal?.attributes
  if (!attrs) return null
  if (attrs.channel === 'slack') return attrs.speaker ? `${attrs.speaker} via Slack` : 'via Slack'
  if (attrs.channel === 'schedule') return 'Scheduled run'
  if (attrs.channel === 'api') return 'via API'
  return null
}

function Message({ message }: { message: FlueConversationMessage }) {
  if (message.display === 'hidden') return null
  // Framework narration ("System instructions updated", "New tools available")
  // is bookkeeping for the model, not something a person needs to read.
  if (message.role === 'system' || message.purpose === 'advisory') return null
  if (message.role === 'user') {
    const label = signalLabel(message)
    const isReminder = message.signal && !label
    if (isReminder) {
      return <div className="mx-auto max-w-xl rounded-md border border-dashed border-line px-3 py-1.5 text-xs text-ink-3">Harness: {message.parts.map((p) => (p.type === 'text' ? p.text : '')).join(' ').slice(0, 240)}</div>
    }
    return (
      <div className="flex flex-col items-end gap-1">
        {label && <span className="text-[11px] text-ink-3">{label}</span>}
        <div className="max-w-[80%] rounded-2xl rounded-br-md bg-accent-soft px-4 py-2.5 text-ink">
          <div className="flex flex-col gap-2">{message.parts.map((part, i) => <Part key={i} part={part} />)}</div>
        </div>
      </div>
    )
  }
  return (
    <div className="flex flex-col gap-2">
      {message.parts.map((part, i) => <Part key={i} part={part} />)}
      {message.settlement && (
        <div className="flex items-center gap-1.5 text-xs text-danger">
          <AlertTriangle className="size-3.5" />
          This response {message.settlement.outcome === 'aborted' ? 'was stopped' : 'failed'}.
        </div>
      )}
    </div>
  )
}

async function fileToBase64(file: File): Promise<string> {
  const buffer = await file.arrayBuffer()
  let binary = ''
  const bytes = new Uint8Array(buffer)
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(binary)
}

export function Chat({
  conversationId,
  initialData,
  readOnly,
  agentName,
  onFirstMessage,
}: {
  conversationId: string
  initialData?: unknown
  readOnly?: string | null
  agentName: string
  onFirstMessage?: () => void
}) {
  const agent = useFlueAgent({ url: `/agents/assistant/${encodeURIComponent(conversationId)}` })
  const [input, setInput] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const scroller = useRef<HTMLDivElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const busy = agent.status === 'submitted' || agent.status === 'streaming'
  const visible = agent.messages.filter((m) => m.display !== 'hidden' && m.role !== 'system' && m.purpose !== 'advisory')

  useEffect(() => {
    const el = scroller.current
    if (!el) return
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 240
    if (nearBottom) el.scrollTop = el.scrollHeight
  }, [agent.messages])

  async function send(event?: FormEvent) {
    event?.preventDefault()
    const text = input.trim()
    if ((!text && !files.length) || busy) return
    const first = agent.messages.length === 0
    const images = await Promise.all(
      files.filter((f) => f.type.startsWith('image/')).map(async (f) => ({ type: 'image' as const, data: await fileToBase64(f), mimeType: f.type, filename: f.name })),
    )
    const documents = await Promise.all(
      files.filter((f) => f.type === 'application/pdf').map(async (f) => ({ type: 'document' as const, data: await fileToBase64(f), mimeType: 'application/pdf' as const, filename: f.name })),
    )
    setInput('')
    setFiles([])
    await agent.sendMessage(text || 'See the attached file.', {
      ...(first && initialData ? { initialData } : {}),
      ...(images.length ? { images } : {}),
      ...(documents.length ? { documents } : {}),
    })
    if (first) onFirstMessage?.()
    requestAnimationFrame(() => scroller.current?.scrollTo({ top: scroller.current.scrollHeight }))
  }

  function onKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      void send()
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-3xl flex-col gap-5 px-6 py-6">
          {!agent.historyReady && agent.status === 'connecting' ? (
            <Spinner />
          ) : visible.length === 0 ? (
            <div className="py-16 text-center">
              <div className="text-sm font-medium text-ink">Start a conversation with {agentName}</div>
              <p className="mt-1 text-sm text-ink-3">It can use its tools, remember what you tell it, and pick up where you left off.</p>
            </div>
          ) : (
            visible.map((message) => (
              <div key={message.id} className="rise-in">
                <Message message={message} />
              </div>
            ))
          )}
          {busy && (
            <div className="flex items-center gap-1.5 text-xs text-ink-3">
              <span className="pulse-dot size-1.5 rounded-full bg-accent" />
              {agent.status === 'submitted' ? 'Queued' : 'Working'}
            </div>
          )}
          {agent.error && <div className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger">{agent.error.message}</div>}
        </div>
      </div>

      <div className="border-t border-line bg-surface px-6 py-4">
        {readOnly ? (
          <div className="mx-auto flex max-w-3xl items-center gap-2 text-sm text-ink-3">
            <Lock className="size-4" />
            {readOnly}
          </div>
        ) : (
          <form onSubmit={send} className="mx-auto max-w-3xl">
            {files.length > 0 && (
              <div className="mb-2 flex flex-wrap gap-1.5">
                {files.map((file, i) => (
                  <Badge key={i}>
                    {file.name}
                    <button type="button" onClick={() => setFiles(files.filter((_, j) => j !== i))} aria-label={`Remove ${file.name}`}>
                      <X className="size-3" />
                    </button>
                  </Badge>
                ))}
              </div>
            )}
            <div className="flex items-end gap-2 rounded-xl border border-line bg-surface p-2 focus-within:border-accent">
              <button type="button" onClick={() => fileInput.current?.click()} className="rounded-md p-1.5 text-ink-3 hover:bg-surface-2 hover:text-ink" aria-label="Attach a file">
                <Paperclip className="size-4" />
              </button>
              <input
                ref={fileInput}
                type="file"
                multiple
                accept="image/*,application/pdf"
                className="hidden"
                onChange={(e) => setFiles([...files, ...Array.from(e.target.files ?? [])].slice(0, 4))}
              />
              <textarea
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={onKey}
                rows={1}
                placeholder={`Message ${agentName}`}
                className="max-h-48 min-h-[36px] flex-1 resize-none bg-transparent px-1 py-1.5 text-sm text-ink [field-sizing:content] placeholder:text-ink-3 focus:outline-none"
              />
              <button
                type="submit"
                disabled={busy || (!input.trim() && !files.length)}
                className="grid size-8 shrink-0 place-items-center rounded-lg bg-accent text-accent-ink transition-opacity disabled:opacity-40"
                aria-label="Send"
              >
                <ArrowUp className="size-4" />
              </button>
            </div>
            <div className="mt-1.5 text-[11px] text-ink-3">Enter to send, Shift+Enter for a new line.</div>
          </form>
        )}
      </div>
    </div>
  )
}
