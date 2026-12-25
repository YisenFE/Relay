// How a slash command from Feishu is to go, the answer to the core's `classify` (spec §7.5 "谁认这些命令", "大小写不对的命令名
// 一律拒绝", "会在终端弹出选择框的斜杠命令" the first line; §4.4 "路由（消息）" the paragraph after the table; protocol rule 9):
// refused, in words of this adapter's own that the core records as they are; or whether it moves the terminal to
// another session. The lists and their rule are the protocol's; this file only reads them.

import {
  DIALOG_WITHOUT_ARGUMENTS,
  movesSession,
  RESUME_ALIASES,
  refusedFromFeishu,
  SESSION_MOVING,
} from '@feishu-cc/mod/protocol'
import type { AdapterAnswer, AdapterRequest } from '../../host/contract.ts'
import type { Generation } from './generation.ts'

/** Why `/resume`, or an alias of it, is refused (spec §7.5 "会让终端换会话的斜杠命令"). */
export const RESUME_REFUSAL =
  '/resume 会让终端换到另一个会话，飞书里不支持。要继续那个会话，请到它的话题里发消息；要让这个终端切过去，请在电脑上操作'

/**
 * Why a command that opens a dialog without arguments is refused, when it was not answered with its choices (answer.ts):
 * the mod has not reported them yet (spec §7.5, the first line against dialogs).
 */
export const DIALOG_REFUSAL = '还不知道这个会话能选哪些，请把要换成的一起发，比如 /model sonnet'

/** Why a known command in the wrong case is refused, naming `name` as Claude Code knows it (spec §7.5). */
export function caseRefusal(name: string): string {
  return `Claude Code 的命令区分大小写，请发 /${name}`
}

/** The names protocol rule 9 knows, in lower case: `/resume` and the three lists. */
const KNOWN: readonly string[] = ['resume', ...RESUME_ALIASES, ...DIALOG_WITHOUT_ARGUMENTS, ...SESSION_MOVING]

/** A slash command as the mod runs it: the command's name and its arguments (protocol `slash`). */
export interface SlashCommand {
  readonly name: string
  readonly args: string
}

/**
 * The slash command `text` stands for: the spaces around it and one leading `/` dropped, its name up to the first
 * white space, its arguments the rest, without the spaces around them.
 */
export function slashCommand(text: string): SlashCommand {
  const trimmed = text.trim()
  const body = trimmed.startsWith('/') ? trimmed.slice(1) : trimmed
  const end = body.search(/\s/)
  const name = end === -1 ? body : body.slice(0, end)
  return { name, args: body.slice(name.length).trim() }
}

/**
 * How the slash command `text` is to go: one rule 9 refuses, in any case, with the reason of `/resume` or of the
 * dialog, so that the person learns the real reason at once; a name the rule knows only in another case, as Claude Code
 * would not find it; any other goes, moving the session or not.
 */
export function classified(text: string): { readonly refuse: string } | { readonly movesSession: boolean } {
  const { name, args } = slashCommand(text)
  const lower = name.toLowerCase()
  if (refusedFromFeishu(name, args))
    return { refuse: DIALOG_WITHOUT_ARGUMENTS.includes(lower) ? DIALOG_REFUSAL : RESUME_REFUSAL }
  if (name !== lower && KNOWN.includes(lower)) return { refuse: caseRefusal(lower) }
  return { movesSession: movesSession(name) }
}

/** The `classify` op of `agent.adapter`: the command classified as its text says, whatever the session. */
export function classify(
  _generation: Generation,
  request: Extract<AdapterRequest, { readonly op: 'classify' }>,
): AdapterAnswer {
  return classified(request.text)
}
