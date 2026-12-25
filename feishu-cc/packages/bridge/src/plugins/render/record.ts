// What "完整记录" sends (spec §10.2): a turn or the whole session as a Markdown file, every tool call with its whole input
// and output.

import { timeOfDay } from '../../host/contract.ts'
import type { SessionUpdate } from '../../host/contract.ts'
import { brief } from '../../ui/card.ts'
import { inputOf, outputOf } from './tools.ts'
import { sourceName } from './turn-card.ts'
import { type Block, type Tasks, tasksAfter, type ToolCall, type Turn, turnOf } from './turn.ts'

/** The turns `updates` tell, in order, as one Markdown text under `title`. */
export function recordText(title: string, updates: readonly SessionUpdate[]): string {
  const ofTurns = updates.filter(({ kind }) => kind !== 'command' && kind !== 'command_output')
  const turns = Map.groupBy(ofTurns, (update) => update.promptId)
  let before: Tasks = new Map()
  const parts = [...turns.values()].map((own) => {
    const turn = turnOf(own, '', before)
    before = tasksAfter(turn, before)
    return turnText(turn)
  })
  return `${[`# ${title}`, ...parts].join('\n\n')}\n`
}

function turnText(turn: Turn): string {
  const { input, startedAt } = turn
  const heading = `## ${sourceName(input?.source)}${startedAt === null ? '' : ` · ${timeOfDay(startedAt)}`}`
  const asked = input === undefined ? [] : [input.text]
  const isPlanned = turn.blocks.some(({ kind }) => kind === 'plan')
  const plan = (isPlanned ? turn.tasks : []).map(
    (task) => `- [${task.status === 'completed' ? 'x' : ' '}] ${task.subject}`,
  )
  return [
    heading,
    ...asked,
    '## Claude',
    ...turn.blocks.map((block) => blockText(block)).filter((text) => text !== ''),
    ...(plan.length === 0 ? [] : ['### 计划', plan.join('\n')]),
  ].join('\n\n')
}

function blockText(block: Block): string {
  if (block.kind === 'text' || block.kind === 'note') return block.text
  if (block.kind === 'tool') return section(block.call)
  if (block.kind === 'event') return `### ${block.event.text}`
  return block.kind === 'compact' ? '（已压缩前面的对话）' : ''
}

function section(call: ToolCall): string {
  const { name, rest } = call.look ?? { name: call.name, rest: '' }
  return `### ${name}${rest.startsWith(' ') ? ' ' : ''}${brief(rest, 200)}\n\n${callText(call)}`
}

/** The input and the output of a call, each in a code block. */
function callText(call: ToolCall): string {
  const output = outputOf(call)
  const shown = output.trim() === '' ? '（没有输出）' : fencedText(output)
  return `**输入**\n${fencedText(inputOf(call))}\n**输出**\n${shown}`
}

/** `text` in a code block whose fence is longer than any in it. */
function fencedText(text: string): string {
  const longest = Math.max(2, ...Array.from(text.matchAll(/`+/g), ([ticks]) => ticks.length))
  const fence = '`'.repeat(longest + 1)
  return `${fence}\n${text.replace(/\n$/, '')}\n${fence}`
}
