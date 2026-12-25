// The real shell of the `feishu` plugin's open API port (spec §8.9 "分层"): Node's own fetch, at an origin given as a
// parameter (Feishu's in index.ts; the tests' fake Feishu on this machine, test/fake-feishu-http.ts), each request
// within a time limit that covers reading its body too. Whatever Feishu answers goes back as it came, its status,
// headers and body; a request that got no answer, the network failing or the time running out, rejects as a temporary
// failure (spec §8.2). It never logs: the token request carries the App Secret.

import type { ApiRequest, ApiResponse, OpenApi } from './api.ts'
import { FeishuError } from './contract.ts'

/** Where Feishu's open API is. */
export const FEISHU_ORIGIN = 'https://open.feishu.cn'

/** How long a request may take, its answer read to the end included (spec §8.2 "每个请求 10 秒超时"). */
export const REQUEST_LIMIT_MS = 10_000

/**
 * How long a download may take: a file goes up to 100 MB, which 10 s would only carry at 80 Mbit/s (plan M7 item 3).
 */
export const DOWNLOAD_LIMIT_MS = 60_000

/** A download's path, as the `feishu` service asks for a message's resource (actions.ts, `download`). */
const DOWNLOAD = /^\/open-apis\/im\/v1\/messages\/[^/]+\/resources\//

/** The open API port at `origin`: a download given DOWNLOAD_LIMIT_MS, any other request REQUEST_LIMIT_MS. */
export function downloadingApi(origin: string): OpenApi {
  return (request) => fetched(origin, request, limitOf(request.path))
}

/** How long a request to `path` may take. */
export function limitOf(path: string): number {
  return DOWNLOAD.test(path) ? DOWNLOAD_LIMIT_MS : REQUEST_LIMIT_MS
}

/** The open API port at `origin`, each request given `limitMs` to be answered in full. */
export function fetchApi(origin: string, limitMs = REQUEST_LIMIT_MS): OpenApi {
  return (request) => fetched(origin, request, limitMs)
}

/** `request` sent to `origin`, its answer read; rejects as a temporary failure when no full answer came in `limitMs`. */
async function fetched(origin: string, request: ApiRequest, limitMs: number): Promise<ApiResponse> {
  const signal = AbortSignal.timeout(limitMs)
  try {
    const { method, headers, body } = request
    const response = await fetch(`${origin}${request.path}`, { method, headers, body, signal })
    return { status: response.status, headers: Object.fromEntries(response.headers), body: await response.bytes() }
  } catch (error) {
    throw new FeishuError('transient', unanswered(error, signal, limitMs))
  }
}

/** Why no answer came: the time limit passed, or the network failed, as the cause fetch gives says it. */
function unanswered(error: unknown, signal: AbortSignal, limitMs: number): string {
  if (signal.aborted) return `飞书 ${String(limitMs / 1000)} 秒没有回答`
  const cause = error instanceof Error ? error.cause : undefined
  return `连不上飞书：${cause instanceof Error ? cause.message : String(error)}`
}
