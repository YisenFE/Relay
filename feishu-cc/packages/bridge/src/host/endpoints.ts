// The session endpoints of the local interface (spec §5.2 "本机接口", §7.2 "谁提供端点"): the host hook
// `local.endpoint`, keyed by path template (`/sessions/{id}/poll`), which an agent adapter taps (M6's `claude-code`). The
// socket server (src/host/server.ts) checks the token, limits and parses the body, and hands each request here once its
// body has been read: the template is matched from the hook's keys and the hook called in that same tick, with no
// asynchronous step between, so the handlers are called in the order the bodies were read (protocol rule 14; prototype
// B, R3). A path no key matches is a 404; a handler that throws or answers nothing is a 500, logged.
//
// Each call carries the release signal as a hook argument, never as `.with({ signal })`, and no timeout (a hook call has
// none by default; prototype B, R1b): a held poll answers "nothing new" as soon as it is aborted. The host aborts it
// once a lifecycle operation retired a plugin that tapped the hook (its upgrade committed, or it was disabled), and
// when the bridge stops, before the kernel's root is closed. Left to its own
// `ctx.signal` the handler would hear of it only when the drain runs out (5 s), and its answer would lose to the kernel's
// ABORTED (prototype B, R1a, R1c).

import { type Explain, hook, KernelError } from '@excitedjs/dreamux-kernel'
import type { Json } from '../core/plugin-store.ts'
import type { Log } from './log.ts'
import type { HostScope } from './session-scopes.ts'

/** The largest request body the bridge reads (spec §7.2 "传输"): 4 MiB, the mods interface's own limit. */
export const BODY_LIMIT_BYTES = 4_194_304

/** What a session endpoint's handler gets besides the release signal. */
export interface EndpointRequest {
  /** The path as it came, such as `/sessions/abc/poll`. */
  readonly path: string
  /** The values of the template's parameters, by name, percent-decoded: `{ id: 'abc' }` for `/sessions/{id}/poll`. */
  readonly params: Readonly<Record<string, string>>
  /** The body, parsed from JSON; the handler reads it with the protocol's readers. */
  readonly body: unknown
}

/**
 * The session endpoints (spec §5.4 dispatch), keyed by path template. The handler's value is the 200 answer's body;
 * `release` is the release signal: once it is aborted, a handler that holds the request answers at once.
 */
export const localEndpoint = hook.first<[request: EndpointRequest, release: AbortSignal], Json>('local.endpoint', {
  keyed: true,
})

/** A path matched to one of the hook's keys. */
export interface Route {
  readonly template: string
  readonly params: Readonly<Record<string, string>>
}

/** An answer to write: its status, and its body as JSON text. */
export interface EndpointAnswer {
  readonly status: number
  readonly text: string
}

/** What the endpoints work with: the kernel's root, its explain(), and the host's log. */
export interface EndpointParts {
  readonly root: HostScope
  explain(): Explain
  readonly log: Log
}

export class SessionEndpoints {
  private readonly parts: EndpointParts
  /** The controller of the release signal the calls get now. */
  private release: AbortController
  /** The plugins that tapped `local.endpoint` after the last lifecycle operation. */
  private tappers: ReadonlySet<string>
  /** Set when the bridge stops: the signal stays aborted. */
  private closed: boolean

  constructor(parts: EndpointParts) {
    this.parts = parts
    this.release = new AbortController()
    this.tappers = new Set()
    this.closed = false
  }

  /** The first of the hook's keys, in call order, that `path` matches, with its parameters; undefined when none does. */
  route(path: string): Route | undefined {
    for (const template of this.parts.root.keys(localEndpoint)) {
      const params = matchTemplate(template, path)
      if (params !== undefined) return { template, params }
    }
    return undefined
  }

  /**
   * Calls the handler of `route` for the request to `path` with `body`, at once (the call reaches the handler before
   * this returns), with the release signal of now. Resolves to the answer, never rejects: the handler's value as a 200,
   * or a 500 when it threw, answered nothing, or answered what is not JSON, which is logged.
   */
  async call(route: Route, path: string, body: unknown): Promise<EndpointAnswer> {
    const request: EndpointRequest = { path, params: route.params, body }
    try {
      const value = await this.parts.root.call(localEndpoint, route.template, request, this.release.signal)
      if (value === undefined || value === null) return this.failed(route, path, 'NO_ANSWER', undefined)
      return { status: 200, text: JSON.stringify(value) }
    } catch (error) {
      return this.failed(route, path, error instanceof KernelError ? error.code : 'UNSERIALIZABLE', error)
    }
  }

  /**
   * A lifecycle operation on `plugins` was taken by the kernel. When one of them tapped the hook before it, the
   * operation retired what served its calls (its upgrade committed, or it was disabled), so the release signal is
   * aborted and the calls after get a new one. Either way the plugins that tap it now are noted for the next operation.
   * The operation on one plugin retires nothing of another: the kernel degrades a dependent, never tears it down
   * (kernel spec §8.1, "No cascades").
   */
  committed(plugins: readonly string[]): void {
    const before = this.tappers
    this.tappers = tappersOf(this.parts.explain())
    if (plugins.some((plugin) => before.has(plugin))) this.swap()
  }

  /** The bridge is stopping: the release signal is aborted for good, and every call from now on gets it so. */
  close(): void {
    this.closed = true
    this.release.abort(new Error('the bridge is stopping'))
  }

  /** A new controller for the calls to come, then the old one aborted; none once closed. */
  private swap(): void {
    if (this.closed) return
    const old = this.release
    this.release = new AbortController()
    old.abort(new Error('the plugin that served this call was replaced'))
  }

  /** Logs a call that got no answer to write, and gives the 500 for it. */
  private failed(route: Route, path: string, code: string, error: unknown): EndpointAnswer {
    this.parts.log.write('error', 'endpoint.failed', {
      error,
      detail: { path, template: route.template, code },
    })
    return { status: 500, text: JSON.stringify({ error: code }) }
  }
}

/**
 * The parameters `path` gives the template, by name, percent-decoded; undefined when it does not match. A template is
 * split at `/`: a segment `{name}` takes any one non-empty segment of the path, every other segment must be the same.
 */
export function matchTemplate(template: string, path: string): Record<string, string> | undefined {
  const wanted = template.split('/')
  const given = path.split('/')
  if (wanted.length !== given.length) return undefined
  const params: [string, string][] = []
  for (const [index, part] of wanted.entries()) {
    const value = given[index] ?? ''
    const name = PARAMETER.exec(part)?.[1]
    if (name === undefined) {
      if (part !== value) return undefined
      continue
    }
    const decoded = decodedSegment(value)
    if (decoded === undefined) return undefined
    params.push([name, decoded])
  }
  return Object.fromEntries(params)
}

/** A template segment that names a parameter. */
const PARAMETER = /^\{(.+)\}$/

/** A path segment decoded; undefined when it is empty or its percent-encoding is malformed. */
function decodedSegment(segment: string): string | undefined {
  if (segment === '') return undefined
  try {
    return decodeURIComponent(segment)
  } catch {
    return undefined
  }
}

/** The plugins `explain` lists as tapping `local.endpoint`. */
function tappersOf(explain: Explain): Set<string> {
  return new Set(explain.taps.filter((tap) => tap.hook === localEndpoint.id).map((tap) => tap.plugin))
}
