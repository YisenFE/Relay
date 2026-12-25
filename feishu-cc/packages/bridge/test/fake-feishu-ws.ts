// The long-connection side of the local fake Feishu (spec §2 "本机的假飞书服务", §8.9 "测试"): the endpoint the SDK asks
// for an address before each attempt to connect, `POST /callback/ws/endpoint`, and the WebSocket service at the address
// it gives, which sends and takes the SDK's frames. The long connection's real shell
// (src/plugins/feishu/long-connection.ts) connects here, its domain pointed at the fake. FakeLongConnection is a request
// handler and an upgrade handler that answer only their own paths, so that one node:http server carries the open API
// half as well (fake-feishu-http.ts, ticket 26), by path: fakeFeishu starts such a server for a test, a request the long
// connection's half does not answer going to the open API's, which answers a path it does not know 404.
//
// It keeps the rules of docs/research/feishu-node-sdk.md §9, each of which the SDK breaks without a word:
// - the endpoint gives all four ClientConfig values, and every pong carries the same JSON: the SDK multiplies what it
//   gets by 1000, and a value missing is NaN, so that it pings or reconnects in a loop (research §3);
// - the address's query has service_id, and not first: the SDK reads it with qs.parse over the whole address, whose
//   first key takes in everything before it, and sends it back in each ping;
// - frames are protobuf, pbbp2.Frame as research §9 lists its fields, encoded with protobufjs at the version the SDK
//   encodes its own frames with (spec §3.2).
// The App ID the SDK is given must have the form spec §16.1 requires (helpers.ts's APP_ID): with any other, start()
// connects nowhere and says nothing (spec §8.1 "App ID 的格式").

import assert from 'node:assert/strict'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Duplex } from 'node:stream'
import { text } from 'node:stream/consumers'
import protobuf from 'protobufjs'
import { type RawData, type WebSocket, WebSocketServer } from 'ws'
import { FakeFeishuHttp } from './fake-feishu-http.ts'
import { atEnd, type Hooks } from './helpers.ts'

/** The endpoint the SDK asks for an address and its ClientConfig (research §9: `${domain}/callback/ws/endpoint`). */
export const ENDPOINT = '/callback/ws/endpoint'

/** The path of the address the endpoint gives. */
export const PATH = '/ws'

/** The service id the address carries, which the SDK sends back in each ping. */
export const SERVICE_ID = 7

/** The ticket the address carries: a credential of the connection, which must not be logged (spec §8.9). */
export const TICKET = 'fake-ws-ticket-3b8e51'

/** The heartbeat and reconnect parameters the endpoint and every pong give, in seconds (research §3). */
export interface ClientConfig {
  readonly PingInterval: number
  /** How many attempts the SDK makes once the connection drops; -1 for no limit. */
  readonly ReconnectCount: number
  readonly ReconnectInterval: number
  /** The SDK waits up to this long, at random, before its first attempt. */
  readonly ReconnectNonce: number
}

/** A ping every 2 minutes, as by Feishu's default; reconnecting at once, without limit, so that no test waits for it. */
export const CLIENT_CONFIG: ClientConfig = {
  PingInterval: 120,
  ReconnectCount: -1,
  ReconnectInterval: 1,
  ReconnectNonce: 0,
}

/**
 * How the endpoint answers: with an address and the ClientConfig; with Feishu's error `code` (the SDK gives up for good
 * on any but 0 and 1000040343); with an HTTP `status`, which the SDK tries again after; or not until `release()`.
 */
export type EndpointAnswer =
  | { readonly kind: 'address' }
  | { readonly kind: 'code'; readonly code: number; readonly msg: string }
  | { readonly kind: 'status'; readonly status: number }
  | { readonly kind: 'held' }

/** The SDK's answer to a frame the fake pushed: `code` 200, or 500 when the handler failed; and the value it gave. */
export interface Answer {
  readonly code: number
  readonly data?: unknown
}

/** A frame the fake pushed: whether the SDK has answered it yet, and the answer once it does. */
export interface Pushed {
  readonly answered: () => boolean
  readonly answer: Promise<Answer>
}

/** A WebSocket connection the SDK made to the fake. */
export interface Link {
  readonly socket: WebSocket
  /** The close code the fake saw: 1006 when it ended with no closing handshake; undefined while it is open. */
  closed: number | undefined
}

/** A key and a value of a frame's headers. */
interface Header {
  readonly key: string
  readonly value: string
}

/** A frame as the fake writes and reads one (research §9). */
interface Frame {
  readonly SeqID: number
  readonly LogID: number
  readonly service: number
  /** CONTROL or DATA. */
  readonly method: number
  readonly headers: readonly Header[]
  readonly payload?: Uint8Array
}

/** A frame's method: a ping or a pong. */
const CONTROL = 0

/** A frame's method: an event or a card callback, and the SDK's answer to one. */
const DATA = 1

/** pbbp2.Frame and its headers, the long connection's frames (research §9). */
const FRAME = protobuf.Root.fromJSON({
  nested: {
    pbbp2: {
      nested: {
        Header: {
          fields: {
            key: { rule: 'required', type: 'string', id: 1 },
            value: { rule: 'required', type: 'string', id: 2 },
          },
        },
        Frame: {
          fields: {
            SeqID: { rule: 'required', type: 'uint64', id: 1 },
            LogID: { rule: 'required', type: 'uint64', id: 2 },
            service: { rule: 'required', type: 'int32', id: 3 },
            method: { rule: 'required', type: 'int32', id: 4 },
            headers: { rule: 'repeated', type: 'Header', id: 5 },
            payloadEncoding: { type: 'string', id: 6 },
            payloadType: { type: 'string', id: 7 },
            payload: { type: 'bytes', id: 8 },
            LogIDNew: { type: 'string', id: 9 },
          },
        },
      },
    },
  },
}).lookupType('pbbp2.Frame')

function encode(frame: Frame): Uint8Array {
  return FRAME.encode({ ...frame }).finish()
}

function decode(data: RawData): Frame {
  const bytes = Array.isArray(data) ? Buffer.concat(data) : new Uint8Array(data)
  return FRAME.toObject(FRAME.decode(bytes), { longs: Number, arrays: true }) as Frame
}

/** The value of the header `key`; '' when the frame has none. */
function header(frame: Frame, key: string): string {
  return frame.headers.find((h) => h.key === key)?.value ?? ''
}

/** The SDK's answer in a data frame: a JSON payload `{ code, data? }`, `data` being the handler's value, base64 JSON. */
function answerOf(frame: Frame): Answer {
  const payload = JSON.parse(Buffer.from(frame.payload ?? []).toString('utf8')) as { code: number; data?: string }
  if (payload.data === undefined) return { code: payload.code }
  return { code: payload.code, data: JSON.parse(Buffer.from(payload.data, 'base64').toString('utf8')) as unknown }
}

/** The long-connection side of the local fake Feishu. */
export class FakeLongConnection {
  /** What the endpoint and every pong give. */
  config: ClientConfig = CLIENT_CONFIG
  /** How the endpoint answers the requests to come. */
  answer: EndpointAnswer = { kind: 'address' }
  /** While true, a ping gets no pong: the peer is gone, and the connection half-open, as far as the SDK can tell. */
  silent = false
  /** While true, an upgrade to the address gets no answer: the handshake hangs, its socket held open. */
  stall = false
  /** The sockets of the upgrades held while `stall` was true, in order. */
  readonly stalled: Duplex[] = []
  /** The body of each request to the endpoint, in order: the SDK sends `{ AppID, AppSecret }`. */
  readonly requests: unknown[] = []
  /** Each WebSocket connection the SDK made, in order. */
  readonly links: Link[] = []
  private readonly server = new WebSocketServer({ noServer: true })
  private readonly held: ServerResponse[] = []
  private readonly answers = new Map<string, Answer>()
  private readonly waiting = new Map<string, (answer: Answer) => void>()
  private pushed = 0

  /** How many of the connections are open. */
  get open(): number {
    return this.links.filter((link) => link.closed === undefined).length
  }

  /** Answers a request to the endpoint, and says whether it was one: any other is left to another handler. */
  request(request: IncomingMessage, response: ServerResponse): boolean {
    if (request.method !== 'POST' || request.url !== ENDPOINT) return false
    void this.endpoint(request, response)
    return true
  }

  /** Takes a WebSocket upgrade to the address the endpoint gives; one to any other path is refused. */
  upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    if (request.url?.startsWith(`${PATH}?`) !== true) {
      socket.destroy()
      return
    }
    if (this.stall) {
      this.stalled.push(socket)
      return
    }
    this.server.handleUpgrade(request, socket, head, (ws) => {
      this.accept(ws)
    })
  }

  /** Answers the requests the endpoint held, and those to come, with an address. */
  release(): void {
    this.answer = { kind: 'address' }
    for (const response of this.held.splice(0)) this.address(response)
  }

  /**
   * Sends the newest open connection an event frame of `payload`, as Feishu sends an event or a card callback: a
   * `type` header of `event`, in one piece.
   */
  push(payload: object): Pushed {
    this.pushed += 1
    const id = `fake-frame-${String(this.pushed)}`
    const { promise, resolve } = Promise.withResolvers<Answer>()
    this.waiting.set(id, resolve)
    const headers = [
      { key: 'type', value: 'event' },
      { key: 'message_id', value: id },
      { key: 'sum', value: '1' },
      { key: 'seq', value: '0' },
      { key: 'trace_id', value: `trace-${id}` },
    ]
    const frame = { SeqID: this.pushed, LogID: this.pushed, service: SERVICE_ID, method: DATA, headers }
    this.newest().send(encode({ ...frame, payload: Buffer.from(JSON.stringify(payload)) }))
    return { answered: () => this.answers.has(id), answer: promise }
  }

  /** The network fails under the newest open connection: it ends with no closing handshake, as a lost one does. */
  drop(): void {
    this.newest().terminate()
  }

  /** Ends every connection. */
  close(): void {
    for (const link of this.links) link.socket.terminate()
    for (const socket of this.stalled) socket.destroy()
    this.server.close()
  }

  private async endpoint(request: IncomingMessage, response: ServerResponse): Promise<void> {
    this.requests.push(JSON.parse(await text(request)))
    const answer = this.answer
    if (answer.kind === 'address') this.address(response)
    // The SDK reads `data` before `code`: an answer with no `data` fails as a malformed one, which it tries again.
    else if (answer.kind === 'code') reply(response, 200, { code: answer.code, msg: answer.msg, data: {} })
    else if (answer.kind === 'status') reply(response, answer.status, { code: answer.status, msg: 'fake failure' })
    else this.held.push(response)
  }

  private address(response: ServerResponse): void {
    const query = `device_id=fake-device-${String(this.requests.length)}&service_id=${String(SERVICE_ID)}&ticket=${TICKET}`
    const host = response.req.headers.host ?? '127.0.0.1'
    const data = { URL: `ws://${host}${PATH}?${query}`, ClientConfig: this.config }
    reply(response, 200, { code: 0, msg: 'ok', data })
  }

  private accept(socket: WebSocket): void {
    const link: Link = { socket, closed: undefined }
    this.links.push(link)
    socket.on('message', (data) => {
      this.heard(socket, decode(data))
    })
    socket.on('close', (code) => {
      link.closed = code
    })
  }

  /** A ping gets a pong carrying the ClientConfig, unless `silent`; a data frame is the SDK's answer to one the fake pushed. */
  private heard(socket: WebSocket, frame: Frame): void {
    if (frame.method === CONTROL && header(frame, 'type') === 'ping') {
      if (this.silent) return
      const headers = [{ key: 'type', value: 'pong' }]
      const payload = Buffer.from(JSON.stringify(this.config))
      socket.send(encode({ SeqID: 0, LogID: 0, service: frame.service, method: CONTROL, headers, payload }))
      return
    }
    if (frame.method !== DATA) return
    const id = header(frame, 'message_id')
    const answer = answerOf(frame)
    this.answers.set(id, answer)
    this.waiting.get(id)?.(answer)
  }

  private newest(): WebSocket {
    const link = this.links.findLast((l) => l.closed === undefined)
    assert.ok(link !== undefined, 'the SDK has no open connection to the fake')
    return link.socket
  }
}

function reply(response: ServerResponse, status: number, body: object): void {
  response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
}

/** The local fake Feishu of one test. */
export interface FakeFeishu {
  /** Its address, the SDK's `domain` and the open API port's origin. */
  readonly domain: string
  /** The long connection's half: its endpoint and WebSocket. */
  readonly ws: FakeLongConnection
  /** The open API's half: every other path. */
  readonly http: FakeFeishuHttp
}

/**
 * Starts the local fake Feishu for the test `t`, on a port of its own on 127.0.0.1. When the test ends, after what it
 * registered later has run (its connections closed), the fake stops, and nothing may be left running that was not when
 * it started: no socket, server or timer, of the fake's or the SDK's (the SDK reconnects on timers of its own).
 */
export async function fakeFeishu(t: Hooks): Promise<FakeFeishu> {
  const before = resources()
  atEnd(t, () => nothingLeft(before))
  const ws = new FakeLongConnection()
  const http = new FakeFeishuHttp()
  const server = createServer((request, response) => {
    if (!ws.request(request, response)) http.handle(request, response)
  })
  server.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    ws.upgrade(request, socket, head)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  atEnd(t, () => stop(server, ws))
  const { port } = server.address() as AddressInfo
  return { domain: `http://127.0.0.1:${String(port)}`, ws, http }
}

async function stop(server: Server, ws: FakeLongConnection): Promise<void> {
  ws.close()
  server.closeAllConnections()
  await new Promise((resolve) => server.close(resolve))
}

/** What keeps the event loop running now, counted by kind (`Timeout`, `TCPSocketWrap`, …). */
function resources(): Map<string, number> {
  const counts = new Map<string, number>()
  for (const kind of process.getActiveResourcesInfo()) counts.set(kind, (counts.get(kind) ?? 0) + 1)
  return counts
}

/** The kinds of which there are more now than `before` had. */
function beyond(before: Map<string, number>): string[] {
  return [...resources()].filter(([kind, count]) => count > (before.get(kind) ?? 0)).map(([kind]) => kind)
}

/** Waits until nothing beyond `before` keeps the event loop running; fails, naming what is left, after 10 s. */
async function nothingLeft(before: Map<string, number>): Promise<void> {
  const end = Date.now() + 10_000
  while (beyond(before).length > 0) {
    assert.ok(Date.now() < end, `left running after the test: ${beyond(before).join(', ')}`)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}
