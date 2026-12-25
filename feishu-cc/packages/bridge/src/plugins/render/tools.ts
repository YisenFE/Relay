// What went into a tool call and what came out of it, as text a person reads (spec §10.3): for the lines of the process
// that open on it, and for the record.

import type { Json } from '../../host/contract.ts'
import { isObject, textOf, type ToolCall } from './turn.ts'

/** The lines of an edit's patch, as its result carries it. */
function patchOf(result: Json): string[] {
  const patch = isObject(result) ? result['structuredPatch'] : undefined
  if (!Array.isArray(patch)) return []
  return (patch as readonly Json[]).flatMap((hunk) => {
    const lines = isObject(hunk) ? hunk['lines'] : undefined
    return Array.isArray(lines) ? lines.filter((l) => typeof l === 'string') : []
  })
}

/** The call's input as a person reads it: a command, a patch or the arguments. */
export function inputOf(call: ToolCall): string {
  if (call.name === 'Bash') return textOf(call.input, 'command')
  const patch = patchOf(call.result)
  if (patch.length > 0) return `${textOf(call.input, 'file_path')}\n${patch.join('\n')}`
  return Object.entries(call.input)
    .map(([key, value]) => `${key}: ${typeof value === 'string' ? value : JSON.stringify(value)}`)
    .join('\n')
}

/** What of the call's input its line does not say: the command, a patch, a text. */
export function inputShown(call: ToolCall): string {
  if (call.name === 'Bash') {
    const command = textOf(call.input, 'command').trim()
    return command.includes('\n') || command.length > 100 ? `$ ${command}` : ''
  }
  const patch = patchOf(call.result)
  if (patch.length > 0) return patch.join('\n')
  if (call.name === 'Write') return textOf(call.input, 'content')
  return call.name === 'Read' ? '' : inputOf(call)
}

/** The call's output as text: what the update gives as such, or what its result holds. */
export function outputOf(call: ToolCall): string {
  if (call.output !== '') return call.output
  const { result } = call
  if (typeof result === 'string') return result
  if (!isObject(result)) return result === null ? '' : JSON.stringify(result, null, 2)
  if ('stdout' in result) return [textOf(result, 'stdout'), textOf(result, 'stderr')].filter((s) => s !== '').join('\n')
  const file = textOf(result['file'], 'content')
  if (file !== '') return file
  return patchOf(result).length > 0 ? '' : JSON.stringify(result, null, 2)
}
