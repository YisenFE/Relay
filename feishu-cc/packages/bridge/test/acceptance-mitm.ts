// The local socket man in the middle of M6's acceptance run (ticket 36; spec §19 "M6 的验收运行器", §21 V23): the mod's
// install config names its socket, and it passes every request on to the bridge's socket and every answer back, each
// as it came (HTTP/1.1, as protocol.ts has it; only the hop-by-hop headers are its own), recording each in order. It
// can hold a command's `done` by the command's ID and let it go later, in place of the reference bridge's
// `faults.stallDone`; a held `done` reaches the bridge only once released, and its answer goes back to the mod if the
// mod still waits for it. And it measures, for each instance whose poll the bridge answered `holder`, the time from the
// moment it handed that answer to the mod to the moment the instance's next poll arrived: not from one poll's start to
// the next's, since a poll the bridge holds hangs about 25 s (POLL_HOLD_MS). That is the span in which the bridge judges
// a holder not answering after 10 s (spec §4.4 "M6 加的行", "终端没有响应"). An answer the mod gave up on before it came
// was never handed, so the next poll after it counts nothing.
//
// A request the bridge cannot be reached for is cut, the mod's connection destroyed, as a bridge that is not there
// would leave it.

import { appendFileSync } from 'node:fs'
import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type OutgoingHttpHeaders,
  request,
  type Server,
  type ServerResponse,
} from 'node:http'
import { rmSync } from 'node:fs'
import { type SessionRoute, sessionRoute } from '@feishu-cc/mod/protocol'

/** What one record of the man in the middle says, beside when (`at`, on its clock). */
export type MitmEntry =
  /** Request `n` arrived from the mod; its body parsed as JSON, or its text when it is none. */
  | {
      readonly kind: 'request'
      readonly n: number
      readonly method: string
      readonly path: string
      readonly body: unknown
    }
  /** The bridge answered request `n`; `handed` whether the answer went to the mod, which may have given up on it. */
  | {
      readonly kind: 'answer'
      readonly n: number
      readonly status: number
      readonly body: unknown
      readonly handed: boolean
    }
  /** Request `n` is a `done` of a held command: it waits, unanswered, until the command is released. */
  | { readonly kind: 'held'; readonly n: number; readonly commandId: string }
  /** Request `n`, held, goes on to the bridge. */
  | { readonly kind: 'released'; readonly n: number; readonly commandId: string }
  /** Request `n` could not reach the bridge, or its answer could not be read: the mod's connection is destroyed. */
  | { readonly kind: 'cut'; readonly n: number; readonly why: string }
  /** The holder's poll answered at `answeredAt`, its next poll arrived at `arrivedAt`. */
  | ({ readonly kind: 'gap' } & PollGap)

/** One record of the man in the middle. */
export type MitmRecord = MitmEntry & { readonly at: number }

/** The time from a holder's poll answered to the mod until that instance's next poll arrived. */
export interface PollGap {
  readonly sessionId: string
  readonly instanceId: string
  readonly answeredAt: number
  readonly arrivedAt: number
  readonly ms: number
}

/** Where the man in the middle listens and passes on to, its clock, and the file it appends each record to. */
export interface MitmOptions {
  /** The socket the mod's install config names. */
  readonly listen: string
  /** The bridge's socket. */
  readonly bridge: string
  /** Now, in ms; Date.now by default. */
  readonly now?: () => number
  /** A file each record is appended to as a line of JSON, as it is made. */
  readonly file?: string
}

/** A request as it arrived: what is passed on, and where its answer goes. */
interface Arrived {
  readonly n: number
  readonly method: string
  readonly path: string
  readonly headers: OutgoingHttpHeaders
  readonly body: Buffer
  readonly route: SessionRoute | undefined
  /** The poll's instance, for a poll that names one. */
  readonly instanceId: string | undefined
  readonly response: ServerResponse
  /** Whether the mod's connection closed before the answer went out: the mod gave up on it. */
  readonly gone: () => boolean
}

/** The headers of one connection alone, which the man in the middle does not pass on. */
const HOP_BY_HOP = new Set(['connection', 'keep-alive', 'transfer-encoding', 'content-length'])

export class SocketMitm {
  /** Every record, in the order made. */
  readonly records: MitmRecord[]
  private readonly options: MitmOptions
  private readonly server: Server
  private readonly now: () => number
  /** The commands whose `done` is held, each with the requests held for it so far. */
  private readonly holding: Map<string, Arrived[]>
  /** When each instance's latest poll was answered `holder` to the mod, by `gapKey`, until its next poll arrives. */
  private readonly answeredHolder: Map<string, number>
  /** How many requests arrived. */
  private arrived: number

  private constructor(options: MitmOptions) {
    this.records = []
    this.options = options
    this.now = options.now ?? Date.now
    this.holding = new Map()
    this.answeredHolder = new Map()
    this.arrived = 0
    this.server = createServer((incoming, response) => {
      this.take(incoming, response)
    })
  }

  /** A man in the middle listening on `options.listen`, a socket left there before replaced. */
  static async start(options: MitmOptions): Promise<SocketMitm> {
    const mitm = new SocketMitm(options)
    rmSync(options.listen, { force: true })
    await new Promise<void>((resolve, reject) => {
      mitm.server.once('error', reject)
      mitm.server.listen(options.listen, resolve)
    })
    return mitm
  }

  /** Holds every `done` of `commandId` that arrives from now on, until it is released. */
  hold(commandId: string): void {
    if (!this.holding.has(commandId)) this.holding.set(commandId, [])
  }

  /** Lets the `done`s held for `commandId` go on to the bridge, and holds no more; resolves once each was answered. */
  async release(commandId: string): Promise<void> {
    const held = this.holding.get(commandId) ?? []
    this.holding.delete(commandId)
    await Promise.all(
      held.map(async (arrived) => {
        this.record({ kind: 'released', n: arrived.n, commandId })
        await this.forward(arrived)
      }),
    )
  }

  /** The longest gap measured so far, the first of equal ones; undefined before any. */
  longestGap(): PollGap | undefined {
    let longest: PollGap | undefined
    for (const record of this.records) {
      if (record.kind === 'gap' && (longest === undefined || record.ms > longest.ms)) {
        const { at: _at, kind: _kind, ...gap } = record
        longest = gap
      }
    }
    return longest
  }

  /** Stops listening and closes every connection, the held requests' too. */
  async close(): Promise<void> {
    this.server.closeAllConnections()
    await new Promise((resolve) => this.server.close(resolve))
  }

  /** A request from the mod: read whole, recorded, then held or passed on. */
  private take(incoming: IncomingMessage, response: ServerResponse): void {
    let closed = false
    response.once('close', () => {
      closed = true
    })
    const chunks: Buffer[] = []
    incoming.on('data', (chunk: Buffer) => chunks.push(chunk))
    incoming.on('end', () => {
      void this.arrive(incoming, Buffer.concat(chunks), response, () => closed)
    })
  }

  private async arrive(
    incoming: IncomingMessage,
    body: Buffer,
    response: ServerResponse,
    gone: () => boolean,
  ): Promise<void> {
    this.arrived += 1
    const n = this.arrived
    const [method, path] = [incoming.method ?? 'GET', incoming.url ?? '/']
    const parsed = parse(body)
    this.record({ kind: 'request', n, method, path, body: parsed })
    const route = sessionRoute(path)
    const instanceId = route?.endpoint === 'poll' ? instanceOf(parsed) : undefined
    const arrived = { n, method, path, headers: passed(incoming.headers), body, route, instanceId, response, gone }
    this.pollArrived(arrived)
    if (this.held(arrived)) return
    await this.forward(arrived)
  }

  /** Whether `arrived` is a `done` of a held command, and so is held with it. */
  private held(arrived: Arrived): boolean {
    const { route } = arrived
    if (route?.endpoint !== 'done') return false
    const held = this.holding.get(route.commandId)
    if (held === undefined) return false
    held.push(arrived)
    this.record({ kind: 'held', n: arrived.n, commandId: route.commandId })
    return true
  }

  /** Passes `arrived` on to the bridge, and its answer back to the mod while the mod waits for it. */
  private async forward(arrived: Arrived): Promise<void> {
    let answer: { status: number; headers: OutgoingHttpHeaders; body: Buffer }
    try {
      answer = await this.ask(arrived)
    } catch (error) {
      this.record({ kind: 'cut', n: arrived.n, why: error instanceof Error ? error.message : String(error) })
      arrived.response.destroy()
      return
    }
    const { response } = arrived
    const handed = !arrived.gone()
    if (handed) {
      response.writeHead(answer.status, { ...answer.headers, 'content-length': answer.body.length })
      response.end(answer.body)
    }
    const body = parse(answer.body)
    this.record({ kind: 'answer', n: arrived.n, status: answer.status, body, handed })
    this.pollAnswered(arrived, body, handed)
  }

  /** One request to the bridge, on a connection of its own: its answer, read whole. */
  private ask(arrived: Arrived): Promise<{ status: number; headers: OutgoingHttpHeaders; body: Buffer }> {
    const { method, path, headers, body } = arrived
    return new Promise((resolve, reject) => {
      const sent = request({ socketPath: this.options.bridge, method, path, headers, agent: false }, (answer) => {
        const chunks: Buffer[] = []
        answer.on('data', (chunk: Buffer) => chunks.push(chunk))
        answer.on('end', () => {
          resolve({ status: answer.statusCode ?? 0, headers: passed(answer.headers), body: Buffer.concat(chunks) })
        })
        answer.on('error', reject)
      })
      sent.on('error', reject)
      sent.end(body)
    })
  }

  /** A poll arrived: the gap since its instance's poll was last answered `holder` to the mod, if it was. */
  private pollArrived(arrived: Arrived): void {
    const key = gapKey(arrived)
    if (key === undefined || arrived.route === undefined) return
    const answeredAt = this.answeredHolder.get(key)
    if (answeredAt === undefined) return
    this.answeredHolder.delete(key)
    const arrivedAt = this.atOf(arrived.n)
    const gap = { sessionId: arrived.route.sessionId, instanceId: arrived.instanceId ?? '', answeredAt, arrivedAt }
    this.record({ kind: 'gap', ...gap, ms: arrivedAt - answeredAt })
  }

  /** A poll was answered: from when, if it was `holder` and handed to the mod, its instance's next poll is waited for. */
  private pollAnswered(arrived: Arrived, body: unknown, handed: boolean): void {
    const key = gapKey(arrived)
    if (key === undefined) return
    if (handed && isRecord(body) && body['kind'] === 'holder') this.answeredHolder.set(key, this.lastAt())
    else this.answeredHolder.delete(key)
  }

  /** When the request record of request `n` was made. */
  private atOf(n: number): number {
    const found = this.records.find((record) => record.kind === 'request' && record.n === n)
    return found === undefined ? this.now() : found.at
  }

  /** When the latest record was made. */
  private lastAt(): number {
    return this.records.at(-1)?.at ?? this.now()
  }

  /** Records `entry` now, appending it to the file when there is one. */
  private record(entry: MitmEntry): void {
    const made = { at: this.now(), ...entry } as MitmRecord
    this.records.push(made)
    if (this.options.file !== undefined) appendFileSync(this.options.file, `${JSON.stringify(made)}\n`)
  }
}

/** The headers of `headers` that are passed on: all but the hop-by-hop ones. */
function passed(headers: IncomingHttpHeaders): OutgoingHttpHeaders {
  const kept: OutgoingHttpHeaders = {}
  for (const [name, value] of Object.entries(headers))
    if (!HOP_BY_HOP.has(name) && value !== undefined) kept[name] = value
  return kept
}

/** A body as recorded: parsed as JSON, or its text when it is none. */
function parse(body: Buffer): unknown {
  const text = body.toString('utf8')
  try {
    return JSON.parse(text) as unknown
  } catch {
    return text
  }
}

/** The instance a poll's body names, if it names one. */
function instanceOf(body: unknown): string | undefined {
  return isRecord(body) && typeof body['instanceId'] === 'string' ? body['instanceId'] : undefined
}

/** The key gaps are measured by: a poll's session and instance; undefined for any other request. */
function gapKey(arrived: Arrived): string | undefined {
  if (arrived.route?.endpoint !== 'poll' || arrived.instanceId === undefined) return undefined
  return `${arrived.route.sessionId}\n${arrived.instanceId}`
}

/** Whether `value` is a record of fields. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
