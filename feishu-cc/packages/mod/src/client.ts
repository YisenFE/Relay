// The mod's calls to the bridge, one method per endpoint. Requests and answers are typed and read by
// protocol.ts; the HTTP round trip itself is the host's (`$.http.fetch` over the Unix socket).

import {
  ack,
  askPath,
  type AskRequest,
  type AskResponse,
  askResponse,
  AUTHORIZATION,
  bearer,
  type DoneRequest,
  donePath,
  type EventsRequest,
  type EventsResponse,
  eventsPath,
  eventsResponse,
  HELLO_PATH,
  type HelloRequest,
  type HelloResponse,
  helloResponse,
  type LeaveRequest,
  leavePath,
  CALL_TIMEOUT_MS,
  parse,
  POLL_TIMEOUT_MS,
  type PollRequest,
  type PollResponse,
  pollPath,
  pollResponse,
  type Registration,
  type RegistrationResponse,
  registrationResponse,
  SESSIONS_PATH,
  type SettledRequest,
  settledPath,
  type StartRequest,
  type StartResponse,
  startPath,
  startResponse,
  TERMINAL_COMMAND_PATH,
  type TerminalCommandRequest,
  terminalCommandResponse,
} from './protocol.ts'
import type { Reader } from './reader.ts'

export interface HttpRequest {
  readonly path: string
  readonly body: string
  readonly headers: Readonly<Record<string, string>>
  readonly timeoutMs: number
}

export interface HttpAnswer {
  readonly status: number
  readonly text: string
}

/** One POST to the bridge; rejects when no answer came (no socket, no listener, a timeout). */
export type Transport = (request: HttpRequest) => Promise<HttpAnswer>

/**
 * The bridge answers 200 with a JSON body on success, 401 to a token it does not accept.
 * `unreachable`: no answer, the bridge is not running. `unauthorized`: the token is not this installation's (an old
 * mod left behind). `incompatible`: the bridge speaks another protocol version. `refused`: an answer that was not a
 * success or did not read as the protocol says.
 */
export type BridgeErrorKind = 'unreachable' | 'unauthorized' | 'incompatible' | 'refused' | 'unverified'

export class BridgeError extends Error {
  override readonly name = 'BridgeError'
  readonly kind: BridgeErrorKind

  constructor(kind: BridgeErrorKind, message: string) {
    super(message)
    this.kind = kind
  }
}

const OK = 200
const UNAUTHORIZED = 401

export class BridgeClient {
  private readonly transport: Transport
  private readonly token: string

  constructor(transport: Transport, token: string) {
    this.transport = transport
    this.token = token
  }

  /** Rejects `incompatible` when the bridge speaks another protocol version than the request's. */
  async hello(request: HelloRequest): Promise<HelloResponse> {
    const answer = await this.call(HELLO_PATH, request, helloResponse)
    if (answer.protocol !== request.protocol) {
      throw new BridgeError('incompatible', `${HELLO_PATH}: the bridge speaks protocol ${String(answer.protocol)}`)
    }
    return answer
  }

  register(registration: Registration): Promise<RegistrationResponse> {
    return this.call(SESSIONS_PATH, registration, registrationResponse)
  }

  poll(sessionId: string, request: PollRequest): Promise<PollResponse> {
    return this.call(pollPath(sessionId), request, pollResponse, POLL_TIMEOUT_MS)
  }

  start(sessionId: string, commandId: string, request: StartRequest): Promise<StartResponse> {
    return this.call(startPath(sessionId, commandId), request, startResponse)
  }

  async done(sessionId: string, commandId: string, request: DoneRequest): Promise<void> {
    await this.call(donePath(sessionId, commandId), request, ack)
  }

  events(sessionId: string, request: EventsRequest): Promise<EventsResponse> {
    return this.call(eventsPath(sessionId), request, eventsResponse)
  }

  ask(sessionId: string, questionId: string, request: AskRequest): Promise<AskResponse> {
    return this.call(askPath(sessionId, questionId), request, askResponse, POLL_TIMEOUT_MS)
  }

  async settled(sessionId: string, questionId: string, request: SettledRequest): Promise<void> {
    await this.call(settledPath(sessionId, questionId), request, ack)
  }

  async leave(sessionId: string, request: LeaveRequest): Promise<void> {
    await this.call(leavePath(sessionId), request, ack)
  }

  async terminalCommand(request: TerminalCommandRequest): Promise<string> {
    return (await this.call(TERMINAL_COMMAND_PATH, request, terminalCommandResponse)).text
  }

  private async call<T>(path: string, body: unknown, reader: Reader<T>, timeoutMs = CALL_TIMEOUT_MS): Promise<T> {
    const headers = { 'content-type': 'application/json', [AUTHORIZATION]: bearer(this.token) }
    let answer: HttpAnswer
    try {
      answer = await this.transport({ path, body: JSON.stringify(body), headers, timeoutMs })
    } catch (error) {
      throw new BridgeError('unreachable', `${path}: ${(error as Error).message}`)
    }
    return read(path, answer, reader)
  }
}

function read<T>(path: string, answer: HttpAnswer, reader: Reader<T>): T {
  if (answer.status === UNAUTHORIZED) throw new BridgeError('unauthorized', `${path}: the bridge refused the token`)
  if (answer.status !== OK) {
    throw new BridgeError('refused', `${path}: HTTP ${String(answer.status)} ${answer.text.slice(0, 200)}`)
  }
  try {
    return parse(reader, answer.text)
  } catch (error) {
    throw new BridgeError('refused', `${path}: ${(error as Error).message}`)
  }
}
