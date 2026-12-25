// Draws the window. Pure: state in, lines and click areas out.
import type { Brief } from './brief.ts'
import type { Line, Spot, Stop } from './queue.ts'

export type Click = { do: 'go' | 'later' | 'done' | 'recall' | 'aside'; id: string } | { do: 'answer'; id: string; text: string }

export interface View {
  readonly line: Line
  /** What the card shows: the first in line unless the user moved to another. */
  readonly shown: Spot | undefined
  readonly brief: Brief | undefined
  readonly briefState: 'ready' | 'reading' | 'failed'
  readonly firstPrompt: string
  readonly recall: boolean
  readonly asideOpen: boolean
  readonly input: string
  readonly notice: string
  readonly now: number
}

export interface Frame {
  readonly lines: readonly string[]
  readonly clicks: readonly { row: number; from: number; to: number; click: Click }[]
  readonly cursor: { row: number; column: number } | undefined
}

type Part = string | { text: string; style?: string; click?: Click }

const RESET = '\x1b[0m'
const CARD = '\x1b[48;2;255;211;107m\x1b[38;2;43;36;16m'
const KEY = '\x1b[48;2;43;36;16m\x1b[38;2;255;233;176m'
const SOFT = '\x1b[38;2;107;89;31m'
const BOLD = '\x1b[1m'
const DIM = '\x1b[2m'

export function draw(view: View, columns: number, rows: number): Frame {
  const wide = columns >= 104
  const cardWidth = wide ? Math.min(92, Math.floor(columns * 0.62)) : columns
  const lines: string[] = []
  const clicks: Frame['clicks'][number][] = []
  let cursor: Frame['cursor']

  const place = (row: number, column: number, width: number, parts: readonly Part[], base: string): void => {
    let used = 0
    let out = base
    for (const part of parts) {
      const { text, style = '', click } = typeof part === 'string' ? { text: part } : part
      const fitted = cut(text, width - used)
      if (click !== undefined && fitted !== '') clicks.push({ row, from: column + used, to: column + used + widthOf(fitted) - 1, click })
      out += style === '' ? fitted : `${style}${fitted}${RESET}${base}`
      used += widthOf(fitted)
    }
    lines[row] = `${(lines[row] ?? '') + ' '.repeat(Math.max(0, column - widthOf(plain(lines[row] ?? ''))))}${out}${' '.repeat(Math.max(0, width - used))}${RESET}`
  }

  const { shown } = view
  const inner = cardWidth - 4
  const card = (...parts: Part[]): void => place(row++, 0, cardWidth, ['  ', ...parts], CARD)
  let row = 0
  if (shown === 'aside') {
    card('')
    card({ text: `放了两小时以上 ${view.line.setAside.length} 个`, style: BOLD })
    card('这些不再叫你，展开能看。')
    card('')
    card({ text: view.asideOpen ? ' ← 收起 ' : ' → 展开 ', style: KEY, click: { do: 'aside', id: '' } })
    card('')
  } else if (shown === undefined) {
    place(row++, 0, columns, [''], '')
    place(row++, 2, columns - 2, [{ text: '没有会话在等你', style: BOLD }], '')
    place(row++, 2, columns - 2, [{ text: '下一个停下来的会出现在这里。', style: DIM }], '')
  } else {
    const id = shown.session.id
    const field = (label: string, text: string, most: number, style = ''): void => {
      const wrapped = wrap(text, inner - 8)
      const kept = wrapped.slice(0, most)
      if (wrapped.length > most) kept[most - 1] = `${cut(kept[most - 1] as string, inner - 10)}…`
      kept.forEach((part, i) => card({ text: pad(i === 0 ? label : '', 8), style: SOFT }, { text: part, style }))
    }
    card('')
    card({ text: cut(shown.session.name, inner - 26), style: BOLD, click: { do: 'go', id } }, { text: `   停了 ${ago(view.now - shown.since)}`, style: SOFT })
    if (view.briefState === 'ready' && view.brief) {
      field('要你做', view.brief.need, 2, BOLD)
      if (view.brief.basis !== '') field('依据', view.brief.basis, 2)
      if (view.brief.advice !== '') field('它建议', view.brief.advice, 1)
    } else {
      field(view.briefState === 'reading' ? '在读' : '原话', firstWords(shown.tail.said), 3)
    }
    if (view.recall) {
      if (view.firstPrompt !== '') field('你交代', firstWords(view.firstPrompt), 2)
      shown.tail.told.slice(0, 2).reverse().filter(words => words !== view.firstPrompt).forEach(words => field('你说过', firstWords(words), 2))
      const room = rows - row - 7
      field('它原话', shown.tail.said, Math.max(3, room))
    }
    if (view.brief && view.brief.options.length > 0) {
      // Held up on a question, the choice is made in its own window: no text can be put in, so nothing here looks clickable.
      const held = shown.session.status === 'waiting'
      const buttons = view.brief.options.flatMap((text): Part[] => (held ? [{ text, style: BOLD }, '   '] : [{ text: ` ${text} `, style: KEY, click: { do: 'answer', id, text } }, ' ']))
      card(pad('', 8), ...buttons)
    }
    cursor = { row, column: Math.min(4 + widthOf(view.input), cardWidth - 2) }
    card('› ', view.input === '' ? { text: '打一句，回车带过去；空着回车，直接进这个会话', style: SOFT } : tailOf(view.input, inner - 2))
    card(
      { text: ' 进这个会话 ', style: KEY, click: { do: 'go', id } },
      { text: `   ${view.recall ? '收起前情' : '想不起来了'} tab`, click: { do: 'recall', id } },
      { text: '   过会儿 ^N', click: { do: 'later', id } },
      { text: '   不用再叫 ^X', click: { do: 'done', id } },
    )
    card('')
  }

  const list: Part[][] = []
  let standing = 0
  const section = (title: Part, stops: readonly Stop[]): void => {
    if (stops.length === 0) return
    if (list.length > 0) list.push([''])
    list.push([title])
  }
  const entry = (stop: Stop, width: number): Part[] => {
    const time = ago(view.now - stop.since)
    const name = cut(stop.session.name, width - widthOf(time) - 5)
    const on = stop === shown
    if (on) standing = list.length
    return [{ text: on ? '❯ ' : '  ' }, { text: pad(name, width - widthOf(time) - 4), style: on ? BOLD : '', click: { do: 'go', id: stop.session.id } }, { text: time, style: DIM }]
  }
  const listWidth = wide ? columns - cardWidth - 4 : columns - 2
  const { waiting, stillRunning, setAside } = view.line
  section({ text: `在等你 ${waiting.length} 个`, style: DIM }, waiting)
  waiting.forEach(stop => list.push(entry(stop, listWidth)))
  section({ text: `停了，后台还有命令在跑 ${stillRunning.length} 个`, style: DIM }, stillRunning)
  stillRunning.forEach(stop => list.push(entry(stop, listWidth)))
  const onAside = shown === 'aside'
  section({ text: `${onAside ? '❯' : ' '} ${view.asideOpen ? '▾' : '▸'} 放了两小时以上 ${setAside.length} 个`, style: onAside ? BOLD : DIM, click: { do: 'aside', id: '' } }, setAside)
  if (onAside) standing = list.length - 1
  if (view.asideOpen) setAside.forEach(stop => list.push(entry(stop, listWidth)))

  const top = wide && shown !== undefined ? 1 : row + 1
  const bottom = rows - 1
  // A list longer than the window follows the arrow keys; an open group shows as much of itself as fits.
  const room = Math.max(0, bottom - top)
  const inSight = onAside ? list.length - 1 : standing
  const first = Math.max(0, Math.min(standing, inSight - room + 1))
  list.slice(first, first + room).forEach((parts, i) => place(top + i, wide && shown !== undefined ? cardWidth + 3 : 2, listWidth, parts, ''))
  for (let i = 0; i < bottom; i++) lines[i] ??= ''
  lines.length = bottom
  const inGroup = onAside || (shown !== undefined && setAside.includes(shown))
  const fold = !inGroup ? '' : view.asideOpen ? '← 收起   ' : '→ 展开   '
  place(bottom, 2, columns - 2, [{ text: view.notice || `↑↓ 换一个看   ${fold}ctrl+c 退出`, style: view.notice ? BOLD : DIM }], '')
  return { lines, clicks: clicks.filter(c => c.row < rows), cursor: cursor !== undefined && cursor.row < bottom ? cursor : undefined }
}

export function ago(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000))
  if (minutes < 60) return `${minutes} 分钟`
  const hours = Math.floor(minutes / 60)
  return hours < 24 ? `${hours} 小时 ${minutes % 60} 分` : `${Math.floor(hours / 24)} 天`
}

const segments = new Intl.Segmenter('zh', { granularity: 'grapheme' })
const WIDE = /[\u1100-\u115f\u2e80-\u303e\u3041-\u33ff\u3400-\u4dbf\u4e00-\u9fff\ua000-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]|\p{Emoji_Presentation}|[\u{20000}-\u{3fffd}]/u

export function widthOf(text: string): number {
  let width = 0
  for (const { segment } of segments.segment(text)) width += WIDE.test(segment) || segment.includes('\ufe0f') ? 2 : 1
  return width
}

export function cut(text: string, width: number): string {
  let out = ''
  let used = 0
  for (const { segment } of segments.segment(text)) {
    used += widthOf(segment)
    if (used > width) break
    out += segment
  }
  return out
}

/** The end of the text: what is being typed stays in sight. */
function tailOf(text: string, width: number): string {
  const all = [...segments.segment(text)].map(s => s.segment)
  while (widthOf(all.join('')) > width) all.shift()
  return all.join('')
}

export function wrap(text: string, width: number): string[] {
  return text.split('\n').flatMap(line => {
    const out: string[] = []
    let rest = line.trimEnd()
    do {
      const part = cut(rest, width)
      out.push(part)
      rest = rest.slice(part.length)
    } while (rest !== '')
    return out
  })
}

const pad = (text: string, width: number): string => text + ' '.repeat(Math.max(0, width - widthOf(text)))
const firstWords = (text: string): string => text.replace(/\s+/g, ' ').trim()
const plain = (text: string): string => text.replace(/\x1b\[[\d;]*m/g, '')
