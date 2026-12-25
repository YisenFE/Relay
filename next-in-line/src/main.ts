#!/usr/bin/env node
// 叫号机: a terminal window that shows the session that has waited longest, and takes you there.
import { statSync } from 'node:fs'
import { StringDecoder } from 'node:string_decoder'
import { askForBrief, plainBrief, type Brief } from './brief.ts'
import { goTo } from './ghostty.ts'
import { lineUp, spots, stopOf, type Line, type Spot, type Stop } from './queue.ts'
import { draw, type Click, type Frame } from './screen.ts'
import { configDirs, openSessions, type Session } from './sessions.ts'
import { Store } from './store.ts'
import { readFirstPrompt, readTail, transcriptPath, type Tail } from './transcript.ts'

const BRIEFS_AT_ONCE = 2
/** Only stops the user is likely to see soon are read, and only once they have stood still for a moment. */
const BRIEFS_AHEAD = 5
const SETTLE_MS = 5_000

const dirs = configDirs()
const store = new Store(process.env['NEXT_IN_LINE_STATE'])
const later = new Map<string, { stopId: string; order: number }>()
const briefs = new Map<string, Brief | 'reading' | 'failed'>()
const files = new Map<string, { path: string; size: number; status: string; tail: Tail }>()
let line: Line = { waiting: [], stillRunning: [], setAside: [] }
/** A session ID, or 'aside' for the title of the group that is set aside. */
let picked: string | undefined
let input = ''
let recall = false
let asideOpen = false
let notice = ''
let noticeUntil = 0
let frame: Frame = { lines: [], clicks: [], cursor: undefined }
let painted = ''

function look(): void {
  const stops = openSessions(dirs).flatMap(session => {
    const tail = session.status === 'busy' ? undefined : tailOf(session)
    const stop = tail && stopOf(session, tail)
    return stop ? [stop] : []
  })
  line = lineUp(stops, { done: store.done, later }, Date.now())
  if (picked !== undefined && !spots(line, true).some(spot => idOf(spot) === picked)) picked = undefined
  readAhead()
  paint()
}

function tailOf(session: Session): Tail | undefined {
  const known = files.get(session.id)
  try {
    const path = known?.path ?? transcriptPath(session.configDir, session.id)
    if (path === undefined) return undefined
    const { size } = statSync(path)
    if (known && known.size === size && known.status === session.status) return known.tail
    const tail = readTail(path)
    files.set(session.id, { path, size, status: session.status, tail })
    return tail
  } catch {
    return known?.tail
  }
}

const everyone = (): Stop[] => [...line.waiting, ...line.stillRunning, ...line.setAside]
const idOf = (spot: Spot): string => (spot === 'aside' ? spot : spot.session.id)
const shown = (): Spot | undefined => spots(line, true).find(spot => idOf(spot) === picked) ?? line.waiting[0]

function readAhead(): void {
  const next = [shown(), ...line.waiting.slice(0, BRIEFS_AHEAD)].filter(spot => spot !== undefined && spot !== 'aside')
  for (const stop of next) {
    const key = stop.id
    if (briefs.has(key) || Date.now() - stop.since < SETTLE_MS) continue
    const plain = plainBrief(stop)
    if (plain) briefs.set(key, plain)
    else if ([...briefs.values()].filter(brief => brief === 'reading').length < BRIEFS_AT_ONCE) {
      briefs.set(key, 'reading')
      askForBrief(stop.tail, stop.session.configDir)
        .then(brief => briefs.set(key, brief), () => briefs.set(key, 'failed'))
        .then(paint)
    }
  }
}

function paint(): void {
  const spot = shown()
  const stop = spot === 'aside' ? undefined : spot
  const brief = stop && briefs.get(stop.id)
  frame = draw(
    {
      line,
      shown: spot,
      brief: typeof brief === 'object' ? brief : undefined,
      briefState: typeof brief === 'object' ? 'ready' : (brief ?? 'reading'),
      firstPrompt: recall && stop ? firstPromptOf(stop) : '',
      recall,
      asideOpen,
      input,
      notice: Date.now() < noticeUntil ? notice : '',
      now: Date.now(),
    },
    process.stdout.columns,
    process.stdout.rows,
  )
  const body = frame.lines.map((text, i) => `\x1b[${i + 1};1H${text}\x1b[K`).join('')
  const caret = frame.cursor ? `\x1b[${frame.cursor.row + 1};${frame.cursor.column + 1}H\x1b[?25h` : '\x1b[?25l'
  if (body + caret === painted) return
  painted = body + caret
  process.stdout.write(`\x1b[?25l${painted}`)
}

function firstPromptOf(stop: Stop): string {
  try {
    return readFirstPrompt(files.get(stop.session.id)?.path ?? '')
  } catch {
    return ''
  }
}

function say(text: string): void {
  notice = text
  noticeUntil = Date.now() + 6_000
  paint()
}

function act(click: Click): void {
  if (click.do === 'aside') fold(!asideOpen)
  const stop = everyone().find(s => s.session.id === click.id)
  if (stop === undefined) return paint()
  const { session } = stop
  if (click.do === 'recall') recall = !recall
  if (click.do === 'later') {
    later.set(session.id, { stopId: stop.id, order: Date.now() })
    leave(stop, 'later')
  }
  if (click.do === 'done') {
    store.finish(session.id, stop.id)
    leave(stop, 'done')
  }
  if (click.do === 'go') void go(stop, '')
  if (click.do === 'answer') void go(stop, click.text)
  paint()
}

function leave(stop: Stop, why: 'later' | 'done'): void {
  store.log(why, { session: stop.session.id, waitedMs: Date.now() - stop.since })
  picked = undefined
  recall = false
  look()
}

async function go(stop: Stop, words: string): Promise<void> {
  try {
    const went = await goTo(stop.session, words)
    store.log(went, { session: stop.session.id, waitedMs: Date.now() - stop.since })
    if (went === 'no window') return say(`「${stop.session.name}」不在 Ghostty 的窗口里，跳不过去`)
    if (went === 'there without the text') return say('它停在要你点选的地方，那句话没有带过去')
    if (went === 'opened' && words !== '') return say('它在后台，给它开了一个窗口；那句话没有带过去')
    input = ''
    picked = undefined
    recall = false
    say(words === '' ? `去了「${stop.session.name}」` : `填进「${stop.session.name}」的输入框了，回车由你按`)
  } catch {
    say('没跳过去：Ghostty 没有答应。系统设置里要允许它自动化')
  }
}

function move(step: number): void {
  const all = spots(line, asideOpen)
  const now = shown()
  const next = all[Math.min(all.length - 1, Math.max(0, all.findIndex(spot => spot === now) + step))]
  picked = next && idOf(next)
  recall = false
  readAhead()
  paint()
}

function fold(open: boolean): void {
  asideOpen = open
  // Closed over the session being looked at, the title is what is left to stand on.
  if (!open && line.setAside.some(stop => stop.session.id === picked)) picked = 'aside'
}

/** The arrow left works on the title and on every session under it, the arrow right only on the title. */
function sideways(open: boolean): void {
  if (picked === 'aside' || (!open && line.setAside.some(stop => stop.session.id === picked))) fold(open)
}

const decoder = new StringDecoder('utf8')
const KEYS = /\x1b\[<(\d+);(\d+);(\d+)([Mm])|\x1b\[200~([\s\S]*?)\x1b\[201~|\x1b\[([ABCDIO])|\x1b\[[\d;?]*[ -/]*[@-~]|\x1b[^[]?|[\x00-\x1f\x7f]|[^\x00-\x1f\x7f]+/g

function typed(data: string): void {
  for (const [key, button, x, y, press, pasted, arrow] of data.matchAll(KEYS)) {
    const spot = shown()
    const id = spot ? idOf(spot) : ''
    if (button !== undefined) {
      const hit = frame.clicks.find(c => c.row === Number(y) - 1 && c.from < Number(x) && c.to >= Number(x) - 1)
      if (button === '0' && press === 'M' && hit) act(hit.click)
    } else if (key === '\x03') return quit()
    else if (arrow === 'A' || arrow === 'B') move(arrow === 'A' ? -1 : 1)
    else if (arrow === 'C' || arrow === 'D') sideways(arrow === 'C')
    else if (arrow === 'I') store.log('shown', { waiting: line.waiting.length })
    else if (spot === 'aside') {
      // No session here to type to.
      if (key === '\r') act({ do: 'aside', id: '' })
    } else if (pasted !== undefined) input += pasted.replace(/\s+/g, ' ')
    else if (key === '\r') act(input.trim() === '' ? { do: 'go', id } : { do: 'answer', id, text: input.trim() })
    else if (key === '\t') act({ do: 'recall', id })
    else if (key === '\x0e') act({ do: 'later', id })
    else if (key === '\x18') act({ do: 'done', id })
    else if (key === '\x15' || key === '\x1b') input = ''
    else if (key === '\x7f') input = [...input].slice(0, -1).join('')
    else if (!/^[\x00-\x1f\x7f]/.test(key)) input += key
  }
  paint()
}

function quit(): void {
  process.stdout.write('\x1b[?1000l\x1b[?1006l\x1b[?1004l\x1b[?2004l\x1b[?25h\x1b[?1049l')
  process.exit(0)
}

if (!process.stdin.isTTY || !process.stdout.isTTY) {
  console.error('叫号机要在终端窗口里开')
  process.exit(1)
}
process.stdin.setRawMode(true)
process.stdin.on('data', data => typed(decoder.write(data)))
process.stdout.write('\x1b[?1049h\x1b[2J\x1b[?1000h\x1b[?1006h\x1b[?1004h\x1b[?2004h\x1b]2;叫号机\x07')
process.stdout.on('resize', () => {
  painted = ''
  process.stdout.write('\x1b[2J')
  paint()
})
process.on('SIGTERM', quit)
process.on('SIGHUP', quit)
store.log('start')
look()
setInterval(look, 1_000)
