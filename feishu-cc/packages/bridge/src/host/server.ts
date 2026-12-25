// The local interface's socket server (spec §5.2 "本机接口", §7.2): HTTP over a Unix socket, every request with a
// token, checked by path prefix: /admin/ takes the admin token alone, every other path the mod token alone. The admin
// endpoints POST /admin/status and POST /admin/pair are the host's own code; every other path is a session endpoint,
// served by the hook `local.endpoint` (src/host/endpoints.ts) once the body is read whole: at most BODY_LIMIT_BYTES
// (413 past it), JSON (400 otherwise). POST /admin/pair reads its body the same way. Every answer is written once the
// request's body has been read to its end.

import { timingSafeEqual } from 'node:crypto'
import { once } from 'node:events'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { AUTHORIZATION, bearer } from '@feishu-cc/mod/protocol'
import type { PairCode, PairState } from '../core/pairing.ts'
import type { QueueCounts, SessionCounts } from '../core/summary.ts'
import type { ConfigStatus } from './config-file.ts'
import type { Hold, Rejection, Unstarted } from './driver.ts'
import { BODY_LIMIT_BYTES, type EndpointAnswer, type SessionEndpoints } from './endpoints.ts'
import type { Problem } from './problems.ts'
import type { PluginReport } from './reports.ts'

/**
 * Why the bridge stalled (spec §3.4 "停工状态"): its state store is newer than the code or cannot be opened, or its
 * configuration has not validated since it started. Only the last is lifted while it runs, by a read that validates.
 */
export type StallReason = 'store-newer' | 'store-unopenable' | 'config-invalid'

export interface Stall {
  readonly reason: StallReason
  /** The reason in words the user reads, the same in the log. */
  readonly message: string
}

/** The bridge itself: which one, and since when. */
export interface BridgeIdentity {
  readonly version: string
  readonly pid: number
  /** ISO 8601, UTC. */
  readonly startedAt: string
}

/** One plugin as the status summary lists it, from the kernel's explain() (spec §18, "插件"). */
export interface PluginView {
  readonly name: string
  readonly version: string
  /** active, degraded, inactive, failed or disabled. */
  readonly state: string
  /** Why it is in that state, when the kernel says; null when it does not (an active plugin). */
  readonly reason: string | null
  /** Why the host keeps it disabled (a key it clashed on; ticket 31 adds the fault boundary's); null when it does not. */
  readonly held: Hold | null
  /**
   * What its current object reported last through its report port (spec §5.2 "工厂收到的东西"); null when it has
   * reported nothing, and once it stopped.
   */
  readonly report: PluginReport | null
}

/** The status summary's part for the configuration (spec §18). Times are ISO 8601, UTC. */
export interface ConfigView extends ConfigStatus {
  /** The latest configuration that validated but is not in effect, as the kernel refused it, and why; null when none. */
  readonly rejected: Rejection | null
  /** The plugins the latest reload could not start, as the kernel refused their batch naming a plugin outside it. */
  readonly unstarted: Unstarted | null
}

/**
 * The status summary's part for the sessions (spec §18 "会话"): the sessions not forgotten, by liveness, from the core's
 * table, and how many session scopes are open, as the kernel lists them (0 while the bridge has no kernel).
 */
export interface SessionsView extends SessionCounts {
  readonly scopes: number
}

/** Which directories' sessions Feishu may be told of (`security.dirs`, spec §17), for `feishu-cc status` alone. */
export interface ScopeView {
  /** As the configuration in effect lists them; null before one is. */
  readonly dirs: readonly string[] | null
  /** The directories with a session open now that Feishu is not told of. No plugin shows them. */
  readonly outside: readonly string[]
}

/** What POST /admin/status answers: the status summary (spec §18), one key per part, as far as they are built. */
export interface AdminStatus {
  /** `stalled` is why the bridge is stalled, or null when it is not. */
  readonly bridge: BridgeIdentity & { readonly stalled: Stall | null }
  readonly config: ConfigView
  /** Every plugin the kernel has, `core` first, in the kernel's order; none while the bridge is stalled. */
  readonly plugins: readonly PluginView[]
  /** The sessions (spec §18 "会话"); null while the state store stalls the bridge, as there is no store to read. */
  readonly sessions: SessionsView | null
  /** How many messages are in each state (spec §18 "队列"); null while the state store stalls the bridge. */
  readonly queue: QueueCounts | null
  readonly scope: ScopeView
  /** The recent problems, oldest first. */
  readonly problems: readonly Problem[]
}

/**
 * What POST /admin/pair is asked (spec §7.2, §16.3 "配对"): its body, `{ "op": "issue" }` for a new pairing code, or
 * `{ "op": "ask", "code": "<the code>" }` for how that code stands.
 */
export type PairRequest = { readonly op: 'issue' } | { readonly op: 'ask'; readonly code: string }

/**
 * What POST /admin/pair answers a request for a new code: the code, when it expires, and the line of the `feishu`
 * plugin's connection when it is not connected (null when it is); or why none was issued, the bridge stalled
 * (`stalled`), config.yaml not validating as it is now (`config-invalid`) or the `feishu` plugin not running
 * (`feishu-down`), in the words `message` gives the user: "桥接程序停工了：", "先修好配置文件：" or
 * "飞书插件没在运行，发来的码没人收：", then why.
 */
export type PairIssue =
  | ({ readonly outcome: 'issued'; readonly connection: string | null } & PairCode)
  | { readonly outcome: 'stalled' | 'config-invalid' | 'feishu-down'; readonly message: string }

/**
 * How a code stands, as POST /admin/pair answers an ask: as the core has it (PairState), one that expired with the
 * line of the `feishu` plugin when it is not connected now, or why it does not run (null when it is connected).
 */
export type PairStanding =
  | Exclude<PairState, { readonly state: 'expired' }>
  | { readonly state: 'expired'; readonly connection: string | null }

/** What POST /admin/pair answers: to `issue`, a PairIssue; to `ask`, how the code stands. */
export type PairAnswer = PairIssue | PairStanding

export interface Endpoints {
  /** The only token /admin/ accepts. */
  readonly adminToken: string
  /**
   * The only token every other path accepts, as of this request; none before an installation wrote one, and then they
   * all answer 401.
   */
  modToken(): string | undefined
  status(): AdminStatus
  /** POST /admin/pair (spec §7.2): a new pairing code, or how one stands; at once, holding nothing. */
  pair(request: PairRequest): PairAnswer
  /** The session endpoints; undefined while the bridge has no kernel (stalled), when every such path answers 404. */
  sessions(): SessionEndpoints | undefined
}

/** Starts serving on the socket at `path`, which must not exist. */
export async function serve(path: string, endpoints: Endpoints): Promise<Server> {
  const server: Server = createServer((request, response) => {
    answer(endpoints, { server, request, response })
  })
  server.listen(path)
  await once(server, 'listening')
  return server
}

/**
 * Stops taking connections; resolves once every request already taken has been answered and its connection ended. An
 * answer written from now on closes its connection, so a kept-alive one does not hold the stop for Node's keep-alive
 * timeout (5 s).
 */
export async function stopServing(server: Server): Promise<void> {
  const closed = once(server, 'close')
  server.close()
  await closed
}

/** One request, with its response and the server that took it. */
interface Exchange {
  readonly server: Server
  readonly request: IncomingMessage
  readonly response: ServerResponse
}

function answer(endpoints: Endpoints, exchange: Exchange): void {
  const { request } = exchange
  const path = request.url ?? ''
  const admin = path.startsWith('/admin/')
  const token = admin ? endpoints.adminToken : endpoints.modToken()
  if (!authorized(request.headers[AUTHORIZATION], token)) {
    reply(exchange, 401, { error: 'UNAUTHORIZED' })
  } else if (admin) {
    administered(endpoints, exchange, path)
  } else {
    readBody(request, (body) => {
      served(endpoints, exchange, body)
    })
  }
}

/**
 * Answers a request to an admin endpoint at `path`, its token checked: POST /admin/status at once, POST /admin/pair
 * once its body is read; any other path, or a method but POST, is 404.
 */
function administered(endpoints: Endpoints, exchange: Exchange, path: string): void {
  const post = exchange.request.method === 'POST'
  if (post && path === '/admin/status') {
    reply(exchange, 200, endpoints.status())
  } else if (post && path === '/admin/pair') {
    readBody(exchange.request, (body) => {
      paired(endpoints, exchange, body)
    })
  } else {
    reply(exchange, 404, { error: 'NOT_FOUND' })
  }
}

/**
 * Answers POST /admin/pair once its body is read (undefined: past the limit, 413): 400 for a body that is not JSON, or
 * is no request `pairRequest` takes; otherwise what the bridge answers it, at once.
 */
function paired(endpoints: Endpoints, exchange: Exchange, body: string | undefined): void {
  const request = body === undefined ? undefined : pairRequest(parsedJson(body)?.value)
  if (body === undefined) write(exchange, { status: 413, text: '{"error":"TOO_LARGE"}' })
  else if (request === undefined) write(exchange, { status: 400, text: '{"error":"BAD_REQUEST"}' })
  else write(exchange, { status: 200, text: JSON.stringify(endpoints.pair(request)) })
}

/**
 * The request POST /admin/pair's body holds (spec §7.2): `{ op: 'issue' }`, or `{ op: 'ask', code }` with the code as
 * text, other keys ignored; undefined for anything else.
 */
function pairRequest(body: unknown): PairRequest | undefined {
  if (typeof body !== 'object' || body === null) return undefined
  const op: unknown = Reflect.get(body, 'op')
  const code: unknown = Reflect.get(body, 'code')
  if (op === 'issue') return { op }
  return op === 'ask' && typeof code === 'string' ? { op, code } : undefined
}

/**
 * Answers a request to a session endpoint whose body has been read (undefined: past the limit). A path the hook has
 * no key for, a method but POST, and any path while the bridge is stalled are 404; otherwise the handler is called at
 * once, in this tick, and its answer written when it comes.
 */
function served(endpoints: Endpoints, exchange: Exchange, body: string | undefined): void {
  const path = exchange.request.url ?? ''
  const sessions = endpoints.sessions()
  const route = exchange.request.method === 'POST' ? sessions?.route(path) : undefined
  const parsed = body === undefined ? undefined : parsedJson(body)
  if (body === undefined) write(exchange, { status: 413, text: '{"error":"TOO_LARGE"}' })
  else if (sessions === undefined || route === undefined)
    write(exchange, { status: 404, text: '{"error":"NOT_FOUND"}' })
  else if (parsed === undefined) write(exchange, { status: 400, text: '{"error":"NOT_JSON"}' })
  else {
    void sessions.call(route, path, parsed.value).then((answered) => {
      write(exchange, answered)
    })
  }
}

/** `text` parsed as JSON, boxed; undefined when it is not JSON. */
function parsedJson(text: string): { readonly value: unknown } | undefined {
  try {
    const value: unknown = JSON.parse(text)
    return { value }
  } catch {
    return undefined
  }
}

/**
 * Reads the request's body and gives it to `done` at its end, as text; undefined when it ran past BODY_LIMIT_BYTES,
 * whose rest is read and dropped.
 */
function readBody(request: IncomingMessage, done: (body: string | undefined) => void): void {
  const chunks: Buffer[] = []
  let size = 0
  request.on('data', (chunk: Buffer) => {
    size += chunk.length
    if (size <= BODY_LIMIT_BYTES) chunks.push(chunk)
  })
  request.on('end', () => {
    done(size <= BODY_LIMIT_BYTES ? Buffer.concat(chunks).toString('utf8') : undefined)
  })
}

/** Writes `answer`; once the server has stopped taking connections, with the connection closed after it. */
function write({ server, response }: Exchange, answer: EndpointAnswer): void {
  if (!server.listening) response.shouldKeepAlive = false
  response.writeHead(answer.status, { 'content-type': 'application/json' }).end(answer.text)
}

/** Whether `header` is exactly `Bearer <token>`, compared in constant time. */
export function authorized(header: string | undefined, token: string | undefined): boolean {
  if (header === undefined || token === undefined) return false
  const given = Buffer.from(header)
  const wanted = Buffer.from(bearer(token))
  return given.length === wanted.length && timingSafeEqual(given, wanted)
}

/** Answers once the request's body has been read to its end, so a request is answered only once it is whole. */
function reply(exchange: Exchange, status: number, body: object): void {
  exchange.request.on('end', () => {
    write(exchange, { status, text: JSON.stringify(body) })
  })
  exchange.request.resume()
}
