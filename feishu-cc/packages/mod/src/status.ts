// Every text the mod shows a person, and which status line shows: the line under the prompt says whether the session is
// taken over, or what stands between the mod and the bridge. Which line it is, is decided here alone, from what the
// link to the bridge last came to and the takeover it last reported.

import type { BridgeErrorKind } from './client.ts'

export const STATUS = {
  takenOver: '飞书已接管',
  notTakenOver: '飞书未接管',
  bridgeDown: '飞书：桥接程序未运行',
  bridgeFaulty: '飞书：桥接程序异常',
  standby: '飞书：这个会话已由另一个 Claude Code 进程连接',
  unverified: '飞书：桥接程序认不出这个终端的进程，稍后自动重试',
  replaced: '飞书：这个终端里的 mod 被更早的一次加载挡住，没有在工作，请重开这个终端',
  reinstall: '飞书：mod 与桥接程序版本不一致，请运行 feishu-cc install',
  notInstalled: '飞书：mod 未安装，请运行 feishu-cc install',
  wrongConfigDir: '飞书：mod 装在别的配置目录下，请运行 feishu-cc install',
  noProcessId: '飞书：读不到会话的进程号，mod 未启用',
  startFailed: '飞书：mod 启动失败',
} as const

/** The /feishu command as the typeahead lists it. It is added only to a session the mod takes part in. */
export const FEISHU_COMMAND = {
  name: 'feishu',
  description: 'feishu-cc：这个会话在飞书的接管和标记',
  argumentHint: 'on|off|status|mark|unmark',
} as const

/**
 * Failed rounds in a row before the line says so. A failed round waits 1, 2, 4, then 5 s (backoff.ts). A bridge that
 * does not answer shows from the second failure, about a second after the first: one poll that timed out (a laptop
 * waking up, say) does not flash "not running" over a bridge that runs. A bridge that answers wrongly shows from the
 * third, about 3 s after the first, which rides out a refusal or two while it starts up. One unreadable command never
 * counts: commands are read one by one.
 */
export const DOWN_AFTER = 2
export const FAULTY_AFTER = 3

/** What stands between the instance and a working link, as far as the status line tells it. */
export type Trouble =
  | { readonly kind: 'down'; readonly times: number }
  | { readonly kind: 'refused'; readonly times: number }
  | { readonly kind: 'reinstall' }
  | { readonly kind: 'standby' }
  | { readonly kind: 'unverified' }
  | { readonly kind: 'replaced' }

/**
 * What a request to the bridge came to: an error's kind, `registered` (the bridge took a registration), `answered`
 * (it answered a poll as the holder's), `standby` (another member holds the session, or nobody yet), or `replaced`
 * (this newest load of the process was answered `replaced`: an older load shuts it out).
 */
export type LinkEvent = BridgeErrorKind | 'registered' | 'answered' | 'standby' | 'replaced'

/** The trouble an event sets whatever stood before. */
const SETS = {
  unauthorized: { kind: 'reinstall' },
  incompatible: { kind: 'reinstall' },
  standby: { kind: 'standby' },
  unverified: { kind: 'unverified' },
  replaced: { kind: 'replaced' },
} as const satisfies Readonly<Record<string, Trouble>>

export function nextTrouble(trouble: Trouble | undefined, event: LinkEvent): Trouble | undefined {
  if (event === 'unreachable') return { kind: 'down', times: timesOf(trouble, 'down') + 1 }
  if (event === 'refused') return { kind: 'refused', times: timesOf(trouble, 'refused') + 1 }
  // The bridge runs and takes this mod; whether it answers polls properly is for the next poll to say.
  if (event === 'registered') return timesOf(trouble, 'refused') > 0 ? trouble : undefined
  if (event === 'answered') return undefined
  return SETS[event]
}

function timesOf(trouble: Trouble | undefined, kind: 'down' | 'refused'): number {
  return trouble?.kind === kind ? trouble.times : 0
}

/** The line to show; undefined before anything is known, when the line is left as it is. */
export function statusLine(trouble: Trouble | undefined, takeover: boolean | undefined): string | undefined {
  const troubled = troubleLine(trouble)
  if (troubled !== undefined) return troubled
  if (takeover === undefined) return undefined
  return takeover ? STATUS.takenOver : STATUS.notTakenOver
}

/** What the status line under the prompt shows when nothing is wrong. */
export interface Mark {
  readonly text: string
  readonly takenOver: boolean
  /** Opens the session's topic in Feishu. */
  readonly topicUrl?: string
}

/** Green, not dim as the rest of that line is; and back to what the line was. */
const GREEN = ['\u001B[22;32m', '\u001B[39;2m'] as const

/** `text` as a link a terminal opens (OSC 8); as it is without an address, or with one that is not of the web. */
function linked(text: string, url: string | undefined): string {
  // Nothing in an address may end the sequence it stands in.
  if (url === undefined || !/^https:\/\/[\x21-\x7E]+$/.test(url)) return text
  return `\u001B]8;;${url}\u001B\\${text}\u001B]8;;\u001B\\`
}

/**
 * The person's own status line with the mark: on a row of its own above it, or, where `maxRows` leaves none for that,
 * at the head of its first. Taken over is a green dot, so that one look tells it from an empty grey one; its words
 * open the session's topic, and say so.
 */
export function markedLine(mark: Mark, own: string | null, maxRows: number): string {
  const words = mark.topicUrl === undefined ? mark.text : linked(`${mark.text} · 打开话题 ↗`, mark.topicUrl)
  const drawn = mark.takenOver ? `${GREEN[0]}● ${words}${GREEN[1]}` : `○ ${mark.text}`
  if (own === null || own === '') return drawn
  return own.split('\n').length < maxRows ? `${drawn}\n${own}` : `${drawn} │ ${own}`
}

/** What the model reads beside a `/feishu` the person ran, whose answer only the person sees. */
export const COMMAND_NOTE =
  "/feishu is feishu-cc's own command: it only switches or shows whether this session is synced to the person's Feishu, or bookmarks its topic there. The person has seen its answer; there is nothing to do or say about it."

/** The line each trouble that needs no count shows. */
const LINES = {
  reinstall: STATUS.reinstall,
  standby: STATUS.standby,
  unverified: STATUS.unverified,
  replaced: STATUS.replaced,
} as const

function troubleLine(trouble: Trouble | undefined): string | undefined {
  if (trouble === undefined) return undefined
  if (trouble.kind === 'down') return trouble.times >= DOWN_AFTER ? STATUS.bridgeDown : undefined
  if (trouble.kind === 'refused') return trouble.times >= FAULTY_AFTER ? STATUS.bridgeFaulty : undefined
  return LINES[trouble.kind]
}

/** What `/feishu` prints when the bridge did not answer it. */
export function failureText(kind: BridgeErrorKind, message: string): string {
  if (kind === 'unreachable') return STATUS.bridgeDown
  if (kind === 'refused') return `${STATUS.bridgeFaulty}：${message}`
  if (kind === 'unverified') return STATUS.unverified
  return STATUS.reinstall
}

/**
 * The plugin's one status line: what is known about the link, and the takeover the link last reported, drawn again
 * only when the line changes. It only shows: whether the session is taken over is the link's to know (link.ts).
 */
export class StatusLine {
  private readonly draw: (text: string, takenOver?: boolean, topicUrl?: string) => void
  private trouble: Trouble | undefined
  private shownTakeover: boolean | undefined
  private topicUrl: string | undefined
  private shown: string | undefined

  constructor(draw: (text: string, takenOver?: boolean, topicUrl?: string) => void) {
    this.draw = draw
  }

  note(event: LinkEvent): void {
    this.trouble = nextTrouble(this.trouble, event)
    this.show()
  }

  /** The takeover, and the link of the topic, to show once nothing stands in the way. */
  takeover(takeover: boolean, topicUrl?: string): void {
    this.shownTakeover = takeover
    this.topicUrl = takeover ? topicUrl : undefined
    this.show()
  }

  private show(): void {
    const line = statusLine(this.trouble, this.shownTakeover)
    const isWell = troubleLine(this.trouble) === undefined
    const topicUrl = isWell ? this.topicUrl : undefined
    const now = `${line ?? ''} ${topicUrl ?? ''}`
    if (line === undefined || now === this.shown) return
    this.shown = now
    this.draw(line, isWell ? this.shownTakeover : undefined, topicUrl)
  }
}
