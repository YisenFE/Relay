// What the tests of the `render` plugin share: the lines of a transcript as Claude Code writes them, and a card read as
// a person sees it, text by text.

import { isObject, textOf } from '../src/plugins/render/turn.ts'
import type { Json } from '../src/host/contract.ts'

/** The transcript of one session, line by line: each entry follows the one before, a second apart. */
export class Lines {
  private count: number
  private readonly from: number

  constructor(from: number) {
    this.count = 0
    this.from = from
  }

  /** What a person typed, or sent from Feishu, which opens the turn `promptId`. */
  asked(promptId: string, text: string, source: 'terminal' | 'feishu' = 'terminal'): string {
    const origin = source === 'feishu' ? { origin: { kind: 'plugin', name: 'feishu-cc' }, turnOrigin: 'system' } : {}
    const sentAtMs = this.from + this.count * 1000
    return this.entry('user', { promptId, turnOrigin: 'human', ...origin, sentAtMs, message: { content: text } })
  }

  said(text: string, stopReason = 'tool_use'): string {
    return this.entry('assistant', { message: { stop_reason: stopReason, content: [{ type: 'text', text }] } })
  }

  called(id: string, name: string, input: Json): string {
    return this.entry('assistant', { message: { content: [{ type: 'tool_use', id, name, input }] } })
  }

  returned(promptId: string, id: string, result: Json, failed = false): string {
    const content = [{ type: 'tool_result', tool_use_id: id, is_error: failed, content: '' }]
    return this.entry('user', { promptId, toolUseResult: result, message: { content } })
  }

  /** What Claude Code put in itself, which opens the turn `promptId`: a scheduled task's, another session's message. */
  put(promptId: string, turnOrigin: string, text: string): string {
    return this.entry('user', { promptId, turnOrigin, isMeta: true, message: { content: text } })
  }

  /** A background task ended: what opened the turn `promptId`; or, with none, what Claude was told of on the way. */
  finished(summary: string, { promptId = '', status = 'completed', ms = 14_753 } = {}): string {
    const usage = `<usage><tool_uses>1</tool_uses><duration_ms>${String(ms)}</duration_ms></usage>`
    const told = `<status>${status}</status>\n<summary>${summary}</summary>\n<result>好</result>\n${usage}`
    const text = `<task-notification>\n${told}\n</task-notification>`
    if (promptId === '')
      return this.entry('attachment', {
        attachment: { type: 'queued_command', commandMode: 'task-notification', prompt: text },
      })
    return this.entry('user', { promptId, origin: { kind: 'task-notification' }, message: { content: text } })
  }

  /** The turn is over by Claude Code's own account. */
  over(durationMs: number, pendingBackgroundAgentCount?: number): string {
    return this.entry('system', { subtype: 'turn_duration', durationMs, pendingBackgroundAgentCount })
  }

  compacted(): string {
    return this.entry('system', { subtype: 'compact_boundary' })
  }

  private entry(type: string, fields: Record<string, unknown>): string {
    this.count += 1
    const at = new Date(this.from + this.count * 1000).toISOString()
    const parentUuid = this.count === 1 ? null : `u-${String(this.count - 1)}`
    return JSON.stringify({ type, uuid: `u-${String(this.count)}`, parentUuid, timestamp: at, ...fields })
  }
}

/** What `card` says, in order, a line for each text, title and button; a fold's content is set in under its title. */
export function readCard(card: unknown): string {
  const body = isObject(card as Json) ? (card as Record<string, Json>)['body'] : undefined
  const elements = isObject(body) ? body['elements'] : undefined
  return listOf(elements).flatMap(read).join('\n')
}

function listOf(value: Json | undefined): readonly Json[] {
  return Array.isArray(value) ? (value as readonly Json[]) : []
}

function read(element: Json): string[] {
  if (!isObject(element)) return []
  const text = textOf(element, 'content').replace(/<\/?font[^>]*>/g, '')
  switch (element['tag']) {
    case 'markdown':
      return text.split('\n')
    case 'button':
      return [`[${textOf(element['text'], 'content')}]`]
    case 'column_set':
      return listOf(element['columns']).flatMap((column) =>
        (isObject(column) ? listOf(column['elements']) : []).flatMap(read),
      )
    case 'collapsible_panel': {
      const header = element['header']
      const title = isObject(header) ? textOf(header['title'], 'content').replace(/<\/?font[^>]*>/g, '') : ''
      return [
        `▸ ${title}`,
        ...listOf(element['elements'])
          .flatMap(read)
          .map((line) => `  ${line}`),
      ]
    }
    default:
      return []
  }
}
