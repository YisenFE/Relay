// Claude's Markdown as Feishu's cards take it, and where a long text is cut to go on in the next card (spec §10.4).
//
// Claude writes CommonMark. A card's Markdown component takes most of it, but reads tags such as `<at id=all>`, wants
// an uploaded key where an image has an address, takes http links only, and at most a few tables a card
// (docs/research/feishu-open-platform.md §2.3). A text is cut between lines, best at a blank one; a code block cut in
// two is closed in the first card and opened again in the next.

/** The most tables a card shows: one below what Feishu's documents allow, the count other plugins found safe. */
export const TABLES = 3

/** An opened code fence: its marks, and the line that opened it. */
interface Fence {
  readonly marks: string
  readonly opening: string
}

/** The fence state after `line`, given the one before it. */
function fenced(line: string, open: Fence | undefined): Fence | undefined {
  const found = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
  if (found === null) return open
  const marks = String(found[1])
  if (open === undefined) return { marks, opening: line }
  const closes = marks.startsWith(open.marks) && String(found[2]).trim() === ''
  return closes ? undefined : open
}

/** The fence still open after `text`. */
function openAfter(text: string): Fence | undefined {
  let open: Fence | undefined
  for (const line of text.split('\n')) open = fenced(line, open)
  return open
}

/** `text` from `from` to `to` as a card shows it: a code block it cuts into opened again, one it cuts off closed. */
export function shownText(text: string, from: number, to: number): string {
  const before = openAfter(text.slice(0, from))
  const slice = text.slice(from, to)
  const whole = before === undefined ? slice : `${before.opening}\n${slice}`
  const after = to < text.length ? openAfter(whole) : undefined
  return safeMarkdown(after === undefined ? whole : `${whole.replace(/\n$/, '')}\n${after.marks}`)
}

/** Claude's Markdown with what a card would read otherwise, or refuse, made harmless; code is left as it is. */
export function safeMarkdown(text: string): string {
  let open: Fence | undefined
  const lines = text.split('\n').map((line) => {
    const inside = open !== undefined
    open = fenced(line, open)
    return inside || open !== undefined ? line : safeLine(line)
  })
  return lines.join('\n')
}

/** Code spans; links and images; the start of a tag. */
const RISKY = /(`+)[^`].*?\1|(!?)\[([^\]]*)\]\(([^()\s]*)[^()]*\)|<(?=[a-z/!])/gi

function safeLine(line: string): string {
  return line.replace(RISKY, (found, code?: string, image?: string, label?: string, address?: string) => {
    if (code !== undefined) return found
    if (address === undefined) return '&#60;'
    if (!/^https?:\/\//i.test(address)) return String(label)
    return image === '!' ? `[${label === '' ? '图片' : String(label)}](${address})` : found
  })
}

/** How much of a card is left: bytes of its JSON, and tables. */
export interface Room {
  readonly bytes: number
  readonly tables: number
}

/** The bytes `value` takes in a card's JSON. */
export function bytesOf(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value))
}

/** Whether `line` is the one under the head of a table. */
export function isTableRule(line: string): boolean {
  return line.includes('|') && /^[\s|:-]*-[\s|:-]*$/.test(line)
}

/** How many tables `text` has, by the line under the head of each. */
export function tablesIn(text: string): number {
  return text.split('\n').filter(isTableRule).length
}

/**
 * Where `text`, shown from `from`, is cut to fit `room`: its end when it all fits; `from` when nothing of it does; else
 * after the last blank line outside a code block in the second half of what fits, or else after the last line that does.
 */
export function cutText(text: string, from: number, room: Room): number {
  const walk = { at: from, used: 0, tables: 0, open: openAfter(text.slice(0, from)), blank: from }
  while (walk.at < text.length) {
    const [line = ''] = text.slice(walk.at).split('\n', 1)
    const end = Math.min(text.length, walk.at + line.length + 1)
    // Beside the line itself, its line break and what quoting adds are counted; the head of a table is one line back.
    walk.used += bytesOf(safeLine(line))
    if (walk.open === undefined && isTableRule(line)) walk.tables += 1
    if (walk.used > room.bytes || walk.tables > room.tables) return cutBefore(text, from, walk, room)
    walk.open = fenced(line, walk.open)
    walk.at = end
    if (line.trim() === '' && walk.open === undefined) walk.blank = end
  }
  return text.length
}

/** The cut when the line at `walk.at` no longer fits. */
function cutBefore(
  text: string,
  from: number,
  walk: { readonly at: number; readonly tables: number; readonly blank: number },
  room: Room,
): number {
  if (walk.tables > room.tables) return walk.blank > from ? walk.blank : lineStart(text, from, walk.at - 1)
  if (walk.blank - from > (walk.at - from) / 2) return walk.blank
  if (walk.at > from) return walk.at
  return midLine(text, from, room)
}

/** The start of the line that `at` is in, not before `from`. */
function lineStart(text: string, from: number, at: number): number {
  return Math.max(from, text.lastIndexOf('\n', at - 1) + 1)
}

/** A cut inside a line longer than a whole card takes; `from` when there is room for hardly any of it. */
function midLine(text: string, from: number, room: Room): number {
  // No character takes more than six bytes of JSON, escaped or not, for the one or two units it is here.
  const length = Math.floor(room.bytes / 6)
  if (length < 200) return from
  const split = /[\uD800-\uDBFF]/.test(text.charAt(from + length - 1))
  return from + length - (split ? 1 : 0)
}

/** One line of what `text` says, a heading only for want of any other, without its Markdown: for a notice. */
export function headline(text: string): string {
  let open: Fence | undefined
  let heading = ''
  for (const line of text.split('\n')) {
    const inside = open !== undefined
    open = fenced(line, open)
    const words = bare(line)
    if (inside || open !== undefined || words === '') continue
    if (!/^\s*#/.test(line)) return words
    heading ||= words
  }
  return heading
}

/** A line without the marks of headings, lists, quotes, emphasis, code and links. */
function bare(line: string): string {
  return unmarked(line.replace(/^\s*(#{1,6}\s+|[-*+]\s+|\d+\.\s+|>\s*|[-*_|: ]+$)*/, ''))
}

/** Text where Markdown is not shown: without the marks of headings, emphasis, code and links, its lists as they are. */
export function unmarked(text: string): string {
  return text
    .replace(/^\s*#{1,6}\s+/gm, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/`([^`\n]+)`|\*\*([^*\n]+)\*\*|~~([^~\n]+)~~/g, (_, code?: string, bold?: string, struck?: string) =>
      String(code ?? bold ?? struck),
    )
    .trim()
}
