// What a stopped session last said, and what the user last told it, read from the end of its transcript.
// Transcripts grow to 100 MB, so only the tail and the head are read, never the whole file.
import { closeSync, fstatSync, openSync, readdirSync, readSync } from 'node:fs'
import { join } from 'node:path'

export interface Question {
  readonly text: string
  readonly options: readonly string[]
}

export interface Tail {
  /** Changes when the session says something new, so it names this very stop. */
  readonly stopId: string
  readonly saidAt: number | undefined
  readonly said: string
  /** What the user said last, and before that, newest first. */
  readonly told: readonly string[]
  /** The question or the tool call it is held up on, when it stopped in the middle of a turn. */
  readonly question: Question | undefined
  readonly approval: string | undefined
}

const FIRST_READ = 512 * 1024
const LAST_READ = 32 * 1024 * 1024

export function transcriptPath(configDir: string, sessionId: string): string | undefined {
  const root = join(configDir, 'projects')
  for (const project of readdirSync(root, { withFileTypes: true })) {
    if (!project.isDirectory()) continue
    const path = join(root, project.name, `${sessionId}.jsonl`)
    try {
      closeSync(openSync(path, 'r'))
      return path
    } catch {
      // not in this project
    }
  }
  return undefined
}

/** Reads further back until it has both what was said and what the user told it. */
export function readTail(path: string): Tail {
  for (let bytes = FIRST_READ; ; bytes *= 8) {
    const { text, whole } = readEnd(path, bytes)
    const tail = parseTail(text)
    if (whole || bytes >= LAST_READ || (tail.said !== '' && tail.told.length > 0)) return tail
  }
}

export function readFirstPrompt(path: string): string {
  const fd = openSync(path, 'r')
  try {
    const buffer = Buffer.alloc(FIRST_READ)
    const text = buffer.toString('utf8', 0, readSync(fd, buffer, 0, FIRST_READ, 0))
    for (const entry of entries(text)) if (isHuman(entry) && slashCommand(wordsOf(entry)) === undefined) return wordsOf(entry)
    return ''
  } finally {
    closeSync(fd)
  }
}

export function parseTail(text: string): Tail {
  const told: string[] = []
  let said = ''
  let saidAt: number | undefined
  let stopId = ''
  let messageId: string | undefined
  let open: { name: string; input: any } | undefined
  for (const entry of entries(text)) {
    if (entry.isSidechain) continue
    if (isHuman(entry)) {
      const command = slashCommand(wordsOf(entry))
      told.unshift(command ?? wordsOf(entry))
      if (command !== undefined) continue // `/model` and the like answer nothing: what it said still stands
      said = ''
      messageId = undefined
      open = undefined
    } else if (entry.type === 'assistant') {
      const words = wordsOf(entry)
      // One message arrives as several entries, one per block.
      if (words !== '') said = entry.message?.id === messageId ? `${said}\n${words}` : words
      if (words !== '') messageId = entry.message?.id
      saidAt = Date.parse(entry.timestamp) || saidAt
      stopId = entry.uuid ?? stopId
      open = blocksOf(entry).find(block => block.type === 'tool_use') ?? undefined
    } else if (blocksOf(entry).some(block => block.type === 'tool_result')) open = undefined
  }
  return { stopId, saidAt, said: said.trim(), told: told.filter(words => words !== '').slice(0, 3), ...held(open) }
}

function held(open: { name: string; input: any } | undefined): Pick<Tail, 'question' | 'approval'> {
  if (open === undefined) return { question: undefined, approval: undefined }
  const asked = open.name === 'AskUserQuestion' ? open.input?.questions?.[0] : undefined
  if (asked) return { question: { text: String(asked.question ?? ''), options: (asked.options ?? []).map((o: any) => String(o.label)) }, approval: undefined }
  const what = open.input?.description ?? open.input?.command ?? open.input?.file_path ?? open.input?.url ?? ''
  return { question: undefined, approval: `${open.name} ${what}`.trim() }
}

function readEnd(path: string, bytes: number): { text: string; whole: boolean } {
  const fd = openSync(path, 'r')
  try {
    const { size } = fstatSync(fd)
    const length = Math.min(size, bytes)
    const buffer = Buffer.alloc(length)
    readSync(fd, buffer, 0, length, size - length)
    return { text: buffer.toString('utf8'), whole: length === size }
  } finally {
    closeSync(fd)
  }
}

function* entries(text: string): Generator<any> {
  for (const line of text.split('\n')) {
    if (!line.startsWith('{')) continue // the cut first line of a tail
    try {
      yield JSON.parse(line)
    } catch {
      // the last line while it is being written
    }
  }
}

function isHuman(entry: any): boolean {
  if (entry.type !== 'user' || entry.isSidechain || entry.isMeta) return false
  const from = entry.origin
  return from?.kind === 'human' || (from?.kind === 'plugin' && (from.plugin ?? from.name ?? from.pluginName) === 'feishu-cc')
}

function slashCommand(words: string): string | undefined {
  const name = /<command-name>(.*?)<\/command-name>/s.exec(words)?.[1]
  if (name !== undefined) return `${name} ${/<command-args>(.*?)<\/command-args>/s.exec(words)?.[1] ?? ''}`.trim()
  return words.startsWith('<local-command') ? '' : undefined
}

function blocksOf(entry: any): any[] {
  const content = entry.message?.content
  return Array.isArray(content) ? content : []
}

function wordsOf(entry: any): string {
  const content = entry.message?.content
  if (typeof content === 'string') return content.trim()
  return blocksOf(entry).flatMap(block => (block.type === 'text' ? [block.text] : block.type === 'image' ? ['[图片]'] : [])).join('\n').trim()
}
