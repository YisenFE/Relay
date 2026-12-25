// How Claude Code's own terminal words a tool call (spec §10.3), so that Feishu shows a turn in the same words
// (measured on 2.1.358 with disposable sessions, 2026-12-24). A run of reads, searches, listings and commands is counted
// on one line, "Read 1 file, ran 2 shell commands"; any other call has a line of its own, `Update(src/a.ts)`, and what
// came of it under that. These are words and counts alone: the plugin that shows them knows no tool, and another
// agent's adapter gives its own.

import { relative } from 'node:path'
import type { Json, RowLook, Tally } from '../../host/contract.ts'

type Fields = Readonly<Record<string, Json>>

function fieldsOf(value: Json | undefined): Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Fields) : {}
}

function textAt(from: Fields, key: string): string {
  const value = from[key]
  return typeof value === 'string' ? value : ''
}

type Kind = Omit<Tally, 'rank' | 'what' | 'now'>

/** What the terminal counts on one line; `KINDS` has the order it names them in. */
const SEARCHED = { done: 'Searched for', doing: 'Searching for', one: 'pattern', many: 'patterns' }
const READ = { done: 'Read', doing: 'Reading', one: 'file', many: 'files' }
const LISTED = { done: 'Listed', doing: 'Listing', one: 'directory', many: 'directories' }
const RAN = { done: 'Ran', doing: 'Running', one: 'shell command', many: 'shell commands' }
const KINDS: readonly Kind[] = [SEARCHED, READ, LISTED, RAN]

/** The commands the terminal takes for a search, a listing or a read, and those that change nothing of that. */
const SEARCHING: ReadonlySet<string> = new Set('find grep rg ag ack locate which whereis'.split(' '))
const LISTING: ReadonlySet<string> = new Set('ls tree du'.split(' '))
const READING: ReadonlySet<string> = new Set(
  'cat head tail less more wc stat file strings jq awk cut sort uniq tr'.split(' '),
)
const NEUTRAL: ReadonlySet<string> = new Set('echo printf true false :'.split(' '))

/** What makes a command more than a look: it writes a file, deletes, runs another command on what it finds, or goes on in the background. */
const CHANGES =
  /(?:^|[^>&\d])\d?>{1,2}(?!&|>|\s*\/dev\/null)|\s-(?:delete|fprint\w*|ok\w*)\b|\s-exec\w*\s+(?!cat\b|head\b|tail\b|wc\b|grep\b)|[^&>]&(?![&>\d])|\bsort\b.*\s(?:-o|--output)|\buniq(?:\s+-\S+)*\s+[^-|;&\s]\S*\s+[^|;&\s]/

/** The longest command that is looked into: a longer one is a script. */
const LOOKED_AT = 2000

/** What a shell command counts as: a search, a listing or a read only when each part of it is one or neutral. */
function kindOf(command: string): Kind {
  if (command.length > LOOKED_AT || /\bawk\b.*>/s.test(command)) return RAN
  const literal = command.replace(/'[^']*'/g, 'x')
  const unquoted = literal.replace(/"(?:\\.|[^"\\])*"/g, 'x')
  // What a command in the words of another does is not told by its name.
  if (/\$\(|`/.test(literal) || CHANGES.test(unquoted)) return RAN
  const names = unquoted.split(/&&|\|\||[;|\n]/).flatMap((part) => part.trim().split(/\s+/, 1).filter(Boolean))
  const telling = names.filter((name) => !NEUTRAL.has(name))
  const isAll = (among: readonly ReadonlySet<string>[]): boolean =>
    telling.length > 0 && telling.every((name) => among.some((set) => set.has(name)))
  if (!isAll([SEARCHING, LISTING, READING])) return RAN
  if (telling.some((name) => SEARCHING.has(name))) return SEARCHED
  return telling.some((name) => LISTING.has(name)) ? LISTED : READ
}

type Looker = (input: Fields, cwd: string) => RowLook

const LOOKS: ReadonlyMap<string, Looker> = new Map<string, Looker>([
  ['Bash', ran],
  ['Read', readFile],
  ['Grep', searchedFor],
  ['Glob', searchedFor],
  ['Edit', (input, cwd) => alone('Update', pathOf(input, cwd))],
  ['MultiEdit', (input, cwd) => alone('Update', pathOf(input, cwd))],
  ['NotebookEdit', (input, cwd) => alone('Update', pathOf(input, cwd))],
  ['Write', (input, cwd) => alone('Write', pathOf(input, cwd))],
  ['Agent', delegating],
  ['Task', delegating],
  ['Skill', (input) => alone('Skill', textAt(input, 'skill'))],
  ['WebSearch', (input) => alone('Web Search', quoted(textAt(input, 'query')))],
  ['WebFetch', (input) => alone('Fetch', textAt(input, 'url'))],
  ['AskUserQuestion', (input) => alone('Question', firstQuestion(input))],
  ['ExitPlanMode', () => alone('Plan', '')],
])

/** The tools the terminal shows no line for. */
const UNSEEN: ReadonlySet<string> = new Set(['ToolSearch'])

/** The line, or the count, of a call of the tool `name`; null for one the terminal does not show. */
export function lookOf(name: string, input: Json | undefined, cwd: string): RowLook | null {
  if (UNSEEN.has(name)) return null
  const given = fieldsOf(input)
  const look = LOOKS.get(name)
  if (look !== undefined) return look(given, cwd)
  const mcp = /^mcp__(.+?)__(.+)$/.exec(name)
  return alone(mcp === null ? name : `${String(mcp[1])} - ${String(mcp[2])} (MCP)`, firstOf(given))
}

/** The line of Claude asking the model `advisor` for advice. */
export function advisingLook(advisor: string): RowLook {
  const [, name = '', version = ''] = /^claude-([a-z]+)-([\d-]+?)(?:-\d{8})?(?:\[\w+\])?$/.exec(advisor) ?? []
  const model = name === '' ? advisor : `${name[0]?.toUpperCase() ?? ''}${name.slice(1)} ${version.replace('-', '.')}`
  return { name: 'Advising', rest: model === '' ? '' : ` using ${model}`, tally: null }
}

function ran(input: Fields): RowLook {
  const command = textAt(input, 'command').trim()
  return counted('Bash', command, kindOf(command), null, `$ ${command}`)
}

function readFile(input: Fields, cwd: string): RowLook {
  const path = pathOf(input, cwd)
  return counted('Read', path, READ, path, path)
}

function searchedFor(input: Fields): RowLook {
  const pattern = quoted(textAt(input, 'pattern'))
  return counted('Search', pattern, SEARCHED, null, pattern)
}

/** An agent; the one that fetches pages is shown as the fetch it does. */
function delegating(input: Fields): RowLook {
  const address = fetches(input) ? /https?:\/\/[^\s"'<>）)]+/.exec(textAt(input, 'prompt'))?.[0] : undefined
  return address === undefined ? alone('Agent', textAt(input, 'description')) : alone('Fetch', address)
}

function fetches(input: Fields): boolean {
  return input['subagent_type'] === 'web-fetch'
}

function firstQuestion(input: Fields): string {
  const questions = input['questions']
  return Array.isArray(questions) ? textAt(fieldsOf(questions[0] as Json | undefined), 'question') : ''
}

function counted(name: string, of: string, kind: Kind, what: string | null, now: string): RowLook {
  return { name, rest: `(${of})`, tally: { ...kind, rank: KINDS.indexOf(kind), what, now } }
}

function alone(name: string, of: string): RowLook {
  return { name, rest: of === '' ? '' : `(${of})`, tally: null }
}

function quoted(text: string): string {
  return `"${text}"`
}

function pathOf(input: Fields, cwd: string): string {
  const path = textAt(input, 'file_path') || textAt(input, 'notebook_path')
  return cwd !== '' && path.startsWith(`${cwd}/`) ? relative(cwd, path) : path
}

function firstOf(input: Fields): string {
  const [first] = Object.values(input)
  if (first === undefined || first === null) return ''
  return typeof first === 'string' ? first : JSON.stringify(first)
}

/** What the terminal says under the line of a call of the tool `name` that went well; empty for nothing. */
export function cameOf(name: string, input: Json, result: Json, cwd: string): string {
  return OUTCOMES.get(name)?.(fieldsOf(result), fieldsOf(input), cwd) ?? ''
}

const OUTCOMES: ReadonlyMap<string, (result: Fields, input: Fields, cwd: string) => string> = new Map([
  ['Edit', changed],
  ['MultiEdit', changed],
  ['NotebookEdit', changed],
  ['Write', wrote],
  ['Agent', delegated],
  ['Task', delegated],
  ['Skill', () => 'Loaded skill'],
  ['WebSearch', searched],
  ['WebFetch', fetched],
])

function count(of: number, one: string, many = `${one}s`): string {
  return `${String(of)} ${of === 1 ? one : many}`
}

function changed(result: Fields): string {
  const hunks = Array.isArray(result['structuredPatch']) ? (result['structuredPatch'] as readonly Json[]) : []
  const lines = hunks.flatMap((hunk) => {
    const own = fieldsOf(hunk)['lines']
    return Array.isArray(own) ? own.filter((line) => typeof line === 'string') : []
  })
  const added = lines.filter((line) => line.startsWith('+')).length
  const removed = lines.filter((line) => line.startsWith('-')).length
  const parts = [
    added === 0 ? '' : `added ${count(added, 'line')}`,
    removed === 0 ? '' : `removed ${count(removed, 'line')}`,
  ]
  return capital(parts.filter((part) => part !== '').join(', '))
}

/** What came of asking the advisor. */
export function advisedLook(failed: boolean): string {
  return failed ? 'Advisor unavailable' : 'Advisor has reviewed the conversation'
}

function wrote(result: Fields, input: Fields, cwd: string): string {
  if (result['type'] === 'update') return changed(result)
  const content = textAt(input, 'content').replace(/\n$/, '')
  return `Wrote ${count(content === '' ? 0 : content.split('\n').length, 'line')} to ${pathOf(input, cwd)}`
}

function delegated(result: Fields, input: Fields): string {
  if (result['status'] === 'async_launched') return 'Backgrounded agent'
  const { content, totalToolUseCount: uses, totalDurationMs: took } = result
  if (fetches(input) && Array.isArray(content))
    return received(Buffer.byteLength(textAt(fieldsOf(content[0] as Json | undefined), 'text')))
  const facts = [
    typeof uses === 'number' ? count(uses, 'tool use') : '',
    typeof took === 'number' ? spanOf(took) : '',
  ].filter((fact) => fact !== '')
  return facts.length === 0 ? 'Done' : `Done (${facts.join(' · ')})`
}

function searched(result: Fields): string {
  const [times, seconds] = [result['searchCount'], result['durationSeconds']]
  if (typeof times !== 'number') return ''
  const took = typeof seconds === 'number' ? ` in ${String(Math.round(seconds))}s` : ''
  return `Did ${count(times, 'search', 'searches')}${took}`
}

function fetched({ bytes }: Fields): string {
  return typeof bytes === 'number' ? received(bytes) : ''
}

function received(bytes: number): string {
  return `Received ${bytes < 1024 ? `${String(bytes)} bytes` : `${(bytes / 1024).toFixed(1)}KB`}`
}

/** What is said of a call that failed because the person stopped or refused it; empty for any other failure. */
export function refusedLook(output: string): string {
  if (!output.startsWith("The user doesn't want to proceed with this tool use.")) return ''
  // Claude Code gives a call stopped as it ran the words of a refusal, and corrects them further on.
  return output.includes('this call was stopped while running') ? 'Interrupted' : 'Rejected'
}

/** `1m 5s`, as the terminal writes a length of time. */
function spanOf(ms: number): string {
  const seconds = Math.round(ms / 1000)
  return seconds < 60 ? `${String(seconds)}s` : `${String(Math.floor(seconds / 60))}m ${String(seconds % 60)}s`
}

function capital(text: string): string {
  return `${text.slice(0, 1).toUpperCase()}${text.slice(1)}`
}
