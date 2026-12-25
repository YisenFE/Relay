// The open API half of the fake Feishu on this machine (spec §2 "本机的假飞书服务", §8.9 "测试"): a request handler for a
// node:http server, dispatching by method and path, that the real shell of the open API port
// (src/plugins/feishu/open-api.ts) reaches as it reaches Feishu. By itself it answers as Feishu does the token endpoint
// and the endpoints the `feishu` plugin calls: it grants tokens and takes only those it granted (99991663 for any
// other); takes uploads and gives each a key, serves the resources a test puts in it, and the messages a test puts in
// it, a page at a time, filtered and ordered as the list API says (ticket 26); sends messages, replies and cards in
// place of sent ones (ticket 32); and makes card entities and writes them as CardKit does, their text, their whole card
// and their streaming mode, each request with a sequence greater than the one before (ticket 32). What reached Feishu,
// and what it serves, is its side (fake-feishu-side.ts), which the fake `feishu` service keeps the same way. A test can
// queue other answers for a route, with any status, headers and body, or none at all: a request it holds, one whose
// body stops halfway, or one it answers as by itself once the test lets it. Every request is recorded, its multipart
// form parsed. The long connection's half (fake-feishu-ws.ts, ticket 36) is a module of its own; fakeFeishu there
// serves both on one port, by path.

import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http'
import type { Json } from '../src/host/contract.ts'
import { isObject, type JsonObject } from '../src/plugins/feishu/api.ts'
import type { Content, Target } from '../src/plugins/feishu/contract.ts'
import { type CardEntity, FeishuSide, INVALID_PARAM, type ListQuery, Refused } from './fake-feishu-side.ts'

/** The routes of the open API the fake knows. */
export type Route =
  | 'token'
  | 'image'
  | 'file'
  | 'resource'
  | 'messages'
  | 'send'
  | 'reply'
  | 'patch'
  | 'react'
  | 'unreact'
  | 'card-create'
  | 'card-text'
  | 'card-whole'
  | 'card-settings'

/** A request as the fake took it. */
export interface Taken {
  /** Its route; undefined for a path the fake does not know, which it answers 404. */
  readonly route: Route | undefined
  readonly method: string
  /** The path without the query. */
  readonly path: string
  /** The IDs its path names, in order: a message's, a card entity's, an element's or a resource's key. */
  readonly params: readonly string[]
  readonly query: URLSearchParams
  readonly headers: IncomingHttpHeaders
  readonly body: Buffer
  /** A multipart body's fields, parsed as fetch parses a form; undefined for any other body. */
  readonly form: FormData | undefined
}

/** An answer: its status (200 by default), its headers, and its body, JSON or bytes as they are. */
export interface Reply {
  readonly status?: number
  readonly headers?: Readonly<Record<string, string>>
  readonly json?: unknown
  readonly bytes?: Uint8Array
}

/**
 * An answer a test queues: a reply; `hang`, no answer ever; `stall`, `reply`'s head and first byte and no more; or
 * `until`, the answer the route gives by itself, once the promise settles.
 */
export type Answer = Reply | 'hang' | { readonly stall: Reply } | { readonly until: Promise<unknown> }

/** Feishu's answer to a token it does not take. */
export const INVALID_TOKEN: Reply = {
  status: 400,
  json: { code: 99991663, msg: 'Invalid access token for authorization. Please make a request with token attached.' },
}

/** How long a granted token is good, in seconds, as Feishu grants an internal app's. */
export const EXPIRE = 7200

/** The fake open API: what it was asked, and what it answers. */
export class FakeFeishuHttp {
  /** Every request, in order. */
  readonly taken: Taken[] = []
  /** Feishu's side: what reached it, and what it serves. */
  readonly side = new FeishuSide()
  /** What the resource route serves, by `<message ID>/<key>`; a resource it does not hold is refused. */
  readonly resources = this.side.resources
  /** The messages the list route pages through, each a message item as Feishu's list API gives it. */
  readonly messages = this.side.messages
  /** The node:http handler. */
  readonly handle = (request: IncomingMessage, response: ServerResponse): void => {
    void this.serve(request, response)
  }

  private readonly queued = new Map<Route | undefined, Answer[]>()
  private readonly granted = new Set<string>()
  private issued = 0
  /** What each route that needs a token answers by itself, as Feishu would; throwing Refused as Feishu refuses. */
  private readonly routes: Readonly<Record<Exclude<Route, 'token'>, (taken: Taken) => Reply>> = {
    image: () => ok({ image_key: this.side.upload('image') }),
    file: () => ok({ file_key: this.side.upload('file') }),
    resource: ({ params }) => this.side.resource(param(params, 0), param(params, 1)),
    messages: ({ query }) => this.page(query),
    send: (taken) => this.send(taken),
    reply: (taken) => this.reply(taken),
    patch: (taken) => {
      this.side.patch(param(taken.params, 0), objectOf(JSON.parse(text(bodyOf(taken), 'content'))))
      return ok({})
    },
    react: (taken) => {
      const emoji = text(objectOf(bodyOf(taken)['reaction_type']), 'emoji_type')
      return ok({ reaction_id: this.side.react(param(taken.params, 0), emoji) })
    },
    unreact: ({ params }) => {
      this.side.unreact(param(params, 0), decodeURIComponent(param(params, 1)))
      return ok({})
    },
    'card-create': (taken) => ok({ card_id: this.side.create(cardOf(bodyOf(taken))) }),
    'card-text': (taken) =>
      this.write(taken, (entity, body) => {
        entity.text(param(taken.params, 1), text(body, 'content'))
      }),
    'card-whole': (taken) =>
      this.write(taken, (entity, body) => {
        entity.replace(cardOf(objectOf(body['card'])))
      }),
    'card-settings': (taken) =>
      this.write(taken, (entity, body) => {
        entity.configure(objectOf(objectOf(JSON.parse(text(body, 'settings')))['config']))
      }),
  }

  /** The next requests of `route` get `answers`, in order, before the route answers by itself again. */
  next(route: Route, ...answers: Answer[]): void {
    this.queued.set(route, [...(this.queued.get(route) ?? []), ...answers])
  }

  /** The tokens granted so far are taken no more: a request with one is answered 99991663. */
  revoke(): void {
    this.granted.clear()
  }

  /** The requests of `route`, in order. */
  of(route: Route): Taken[] {
    return this.taken.filter((taken) => taken.route === route)
  }

  private async serve(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const taken = await take(request)
    this.taken.push(taken)
    const answer = await this.answer(taken)
    if (answer === 'hang') return
    if ('stall' in answer) {
      const bytes = bytesOf(answer.stall)
      response.writeHead(answer.stall.status ?? 200, { ...answer.stall.headers, 'content-length': bytes.length })
      response.write(bytes.subarray(0, 1))
      return
    }
    response.writeHead(answer.status ?? 200, { ...answer.headers }).end(bytesOf(answer))
  }

  /** The answer queued for `taken`'s route, or the route's own: at once, or once what the test queued settles. */
  private async answer(taken: Taken): Promise<Exclude<Answer, { readonly until: Promise<unknown> }>> {
    const queued = this.queued.get(taken.route)?.shift()
    if (queued === undefined) return this.own(taken)
    if (queued === 'hang' || !('until' in queued)) return queued
    await Promise.allSettled([queued.until])
    return this.own(taken)
  }

  /** What the route answers by itself, as Feishu would. */
  private own(taken: Taken): Reply {
    if (taken.route === undefined) return { status: 404, json: { code: 404, msg: 'not found' } }
    if (taken.route === 'token') return this.grant()
    if (!this.granted.has(String(taken.headers.authorization).replace(/^Bearer /, ''))) return INVALID_TOKEN
    try {
      return this.routes[taken.route](taken)
    } catch (error) {
      return refused(error)
    }
  }

  private grant(): Reply {
    this.issued += 1
    const token = `t-${String(this.issued)}`
    this.granted.add(token)
    return { json: { code: 0, msg: 'ok', tenant_access_token: token, expire: EXPIRE } }
  }

  /**
   * A page of the list API: the messages of the chat (from start_time on, in seconds, oldest first) or of the topic
   * (newest first: a topic is filtered by no time), page_size of them from the one page_token names (its offset).
   */
  private page(query: URLSearchParams): Reply {
    const asked: ListQuery = {
      container: query.get('container_id_type') === 'thread' ? 'thread' : 'chat',
      id: query.get('container_id'),
      start: Number(query.get('start_time') ?? 0) * 1000,
      descending: query.get('sort_type') === 'ByCreateTimeDesc',
      size: Number(query.get('page_size') ?? 20),
      from: Number(query.get('page_token') ?? 0),
    }
    const { items, more } = this.side.page(asked)
    const token = more ? { page_token: String(asked.from + asked.size) } : {}
    return ok({ has_more: more, ...token, items })
  }

  /** A message sent: to a chat by its chat_id, or else to a user by open_id. */
  private send(taken: Taken): Reply {
    const body = bodyOf(taken)
    const id = text(body, 'receive_id')
    const target: Target = taken.query.get('receive_id_type') === 'chat_id' ? { chat: id } : { user: id }
    const sent = this.side.send(target, contentOf(body), text(body, 'uuid'))
    return ok({ message_id: sent.messageId, chat_id: sent.chatId })
  }

  /** A reply: with its chat when the side knows it, and its topic when it is in one. */
  private reply(taken: Taken): Reply {
    const body = bodyOf(taken)
    const inThread = body['reply_in_thread'] === true
    const posted = this.side.reply(param(taken.params, 0), contentOf(body), inThread, text(body, 'uuid'))
    const chat = posted.chatId === undefined ? {} : { chat_id: posted.chatId }
    const thread = posted.threadId === null ? {} : { thread_id: posted.threadId }
    return ok({ message_id: posted.messageId, ...chat, ...thread })
  }

  /** A request on a card entity: its sequence checked, then `act` done on it with the request's body. */
  private write(taken: Taken, act: (entity: CardEntity, body: JsonObject) => void): Reply {
    const body = bodyOf(taken)
    const entity = this.side.entity(param(taken.params, 0))
    entity.spend(body['sequence'])
    act(entity, body)
    return ok({})
  }
}

/** The routes, by method and path; a route whose path names IDs captures them. */
const ROUTES: readonly (readonly [method: string, path: RegExp, route: Route])[] = [
  ['POST', /^\/open-apis\/auth\/v3\/tenant_access_token\/internal$/, 'token'],
  ['POST', /^\/open-apis\/im\/v1\/images$/, 'image'],
  ['POST', /^\/open-apis\/im\/v1\/files$/, 'file'],
  ['GET', /^\/open-apis\/im\/v1\/messages$/, 'messages'],
  ['POST', /^\/open-apis\/im\/v1\/messages$/, 'send'],
  ['GET', /^\/open-apis\/im\/v1\/messages\/([^/]+)\/resources\/([^/]+)$/, 'resource'],
  ['POST', /^\/open-apis\/im\/v1\/messages\/([^/]+)\/reply$/, 'reply'],
  ['PATCH', /^\/open-apis\/im\/v1\/messages\/([^/]+)$/, 'patch'],
  ['POST', /^\/open-apis\/im\/v1\/messages\/([^/]+)\/reactions$/, 'react'],
  ['DELETE', /^\/open-apis\/im\/v1\/messages\/([^/]+)\/reactions\/([^/]+)$/, 'unreact'],
  ['POST', /^\/open-apis\/cardkit\/v1\/cards$/, 'card-create'],
  ['PUT', /^\/open-apis\/cardkit\/v1\/cards\/([^/]+)\/elements\/([^/]+)\/content$/, 'card-text'],
  ['PUT', /^\/open-apis\/cardkit\/v1\/cards\/([^/]+)$/, 'card-whole'],
  ['PATCH', /^\/open-apis\/cardkit\/v1\/cards\/([^/]+)\/settings$/, 'card-settings'],
]

/** The route of a request, by its method and path, and the IDs the path names. */
function routeOf(method: string, path: string): { readonly route: Route | undefined; readonly params: string[] } {
  for (const [m, pattern, route] of ROUTES) {
    const match = method === m ? pattern.exec(path) : null
    if (match !== null) return { route, params: match.slice(1) }
  }
  return { route: undefined, params: [] }
}

/** The `i`-th ID a path names. */
function param(params: readonly string[], i: number): string {
  const value = params[i]
  if (value === undefined) throw new TypeError(`no parameter ${String(i)}`)
  return value
}

/** Feishu's answer of success, with `data`. */
function ok(data: Readonly<Record<string, Json>>): Reply {
  return { json: { code: 0, msg: 'success', data } }
}

/** Feishu refusing as `error` says (Refused); any other error, a request the fake could not read, as 10002. */
function refused(error: unknown): Reply {
  if (error instanceof Refused) return { status: 400, json: { code: error.code, msg: error.message } }
  const why = error instanceof Error ? error.message : 'unreadable'
  return { status: 400, json: { code: INVALID_PARAM, msg: `invalid param: ${why}` } }
}

/** The JSON object a request's body holds; a TypeError for any other body. */
function bodyOf(taken: Taken): JsonObject {
  return objectOf(JSON.parse(taken.body.toString()))
}

/** `value` as a JSON object; a TypeError for any other value. */
function objectOf(value: unknown): JsonObject {
  if (!isObject(value)) throw new TypeError('not a JSON object')
  return value
}

/** The string `object.<key>`; a TypeError when it is not one. */
function text(object: JsonObject, key: string): string {
  const value = object[key]
  if (typeof value !== 'string') throw new TypeError(`${key} is not a string`)
  return value
}

/** The card of CardKit's `{ type: 'card_json', data }`, its data being the card's JSON as a string. */
function cardOf(card: JsonObject): JsonObject {
  if (card['type'] !== 'card_json') throw new TypeError('not a card_json')
  return objectOf(JSON.parse(text(card, 'data')))
}

/** A message's content, from its msg_type and its content's JSON, as the caller of the `feishu` service gave it. */
function contentOf(body: JsonObject): Content {
  const type = text(body, 'msg_type')
  const content = objectOf(JSON.parse(text(body, 'content')))
  if (type === 'text') return { text: text(content, 'text') }
  if (type === 'interactive') return { card: content }
  if (type === 'file') return { file: text(content, 'file_key') }
  throw new TypeError(`a message of type ${type}`)
}

/** A request read to its end. */
async function take(request: IncomingMessage): Promise<Taken> {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(Buffer.from(chunk as Uint8Array))
  const body = Buffer.concat(chunks)
  const url = new URL(request.url ?? '/', 'http://fake')
  const method = request.method ?? 'GET'
  const boundary = /^multipart\/form-data; boundary=(.+)$/.exec(request.headers['content-type'] ?? '')?.[1]
  const form = boundary === undefined ? undefined : formOf(body, boundary)
  return {
    ...routeOf(method, url.pathname),
    method,
    path: url.pathname,
    query: url.searchParams,
    headers: request.headers,
    body,
    form,
  }
}

/**
 * The fields of a multipart/form-data body with `boundary` (RFC 7578): a field with a file name as a File of its name
 * and bytes, any other as its text. Enough for what fetch writes.
 */
function formOf(body: Buffer, boundary: string): FormData {
  const delimiter = Buffer.from(`\r\n--${boundary}`)
  const form = new FormData()
  // The body starts with the delimiter without its line end; every part ends where the next delimiter starts.
  let at = body.indexOf(delimiter.subarray(2)) + delimiter.length - 2
  while (body.subarray(at, at + 2).toString() === '\r\n') {
    const end = body.indexOf(delimiter, at)
    const part = body.subarray(at + 2, end)
    const split = part.indexOf('\r\n\r\n')
    const head = part.subarray(0, split).toString()
    const content = part.subarray(split + 4)
    const name = /; name="([^"]*)"/.exec(head)?.[1] ?? ''
    const file = /; filename="([^"]*)"/.exec(head)?.[1]
    if (file === undefined) form.append(name, content.toString())
    else form.append(name, new File([new Uint8Array(content)], file))
    at = end + delimiter.length
  }
  return form
}

/** A reply's body: its JSON written out, its bytes, or nothing. */
export function bytesOf(reply: Reply): Uint8Array {
  if (reply.json !== undefined) return new TextEncoder().encode(JSON.stringify(reply.json))
  return reply.bytes ?? new Uint8Array()
}
