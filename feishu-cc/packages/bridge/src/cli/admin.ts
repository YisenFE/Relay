// How `feishu-cc status` and `feishu-cc pair` reach the running bridge (spec §3.5, §7.2): a POST to one of its admin
// endpoints over its socket, with the admin token it wrote to run/admin.token. No token file, or a socket that nothing
// answers on (no file, or nobody accepting), is a bridge that is not running. An answer is read field by field.

import { readFileSync } from 'node:fs'
import { request } from 'node:http'
import { AUTHORIZATION, bearer } from '@feishu-cc/mod/protocol'
import type { RunFiles } from '../host/paths.ts'
import { codeOf } from './follow.ts'

export const NOT_RUNNING = '桥接程序没在运行'

/** Exit status of `status` and `pair` when no bridge is running, as the LSB init scripts use it ("program is not running"). */
export const NOT_RUNNING_STATUS = 3

/** An answer of the bridge: its HTTP status and its body. */
export interface Answer {
  readonly status: number
  readonly body: string
}

/** An answer other than 200, as the commands print it: as it came. They then exit 1. */
export function otherAnswer(answer: Answer): string {
  return `桥接程序回答了 ${String(answer.status)}：${answer.body}`
}

/**
 * POSTs `body`, as JSON, to the admin endpoint at `path` of the bridge whose run/ files are `files`, with the admin
 * token read from its file now: so a bridge started again since an earlier call is asked with its own token.
 * 'unreachable' when no bridge runs. `signal`, once aborted, destroys the request, which then rejects.
 */
export async function askAdmin(
  files: RunFiles,
  path: string,
  body: unknown,
  signal?: AbortSignal,
): Promise<Answer | 'unreachable'> {
  const token = readToken(files.token)
  if (token === undefined) return 'unreachable'
  return postToSocket({ socketPath: files.socket, path, token, payload: JSON.stringify(body), signal })
}

/** The admin token a running bridge wrote; undefined when there is no such file. */
function readToken(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8')
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return undefined
    throw error
  }
}

/** One POST over a Unix socket. */
export interface Post {
  readonly socketPath: string
  readonly path: string
  readonly token: string
  readonly payload: string
  readonly signal: AbortSignal | undefined
}

/** Sends `post`; 'unreachable' when nothing listens on the socket (no file, or nobody accepting). */
export function postToSocket({ socketPath, path, token, payload, signal }: Post): Promise<Answer | 'unreachable'> {
  return new Promise((resolve, reject) => {
    const headers = { [AUTHORIZATION]: bearer(token) }
    const sent = request({ socketPath, path, method: 'POST', agent: false, headers, signal }, (response) => {
      let body = ''
      response.setEncoding('utf8')
      response.on('data', (chunk: string) => {
        body += chunk
      })
      response.on('end', () => {
        resolve({ status: response.statusCode ?? 0, body })
      })
      response.on('error', reject)
    })
    sent.on('error', (error) => {
      if (['ENOENT', 'ECONNREFUSED'].includes(codeOf(error) ?? '')) resolve('unreachable')
      else reject(error)
    })
    sent.end(payload)
  })
}

/** `value` as an object, to read an answer's fields from; throws, naming it as `what`, when it is not one. */
export function record(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new TypeError(`${what} is not an object`)
  return Object.fromEntries(Object.entries(value))
}

/** The string at `key`; throws when it is missing or not a string. */
export function text(value: Record<string, unknown>, key: string): string {
  const found = value[key]
  if (typeof found !== 'string') throw new TypeError(`${key} is not a string`)
  return found
}
