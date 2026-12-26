// Shows the page on this machine only, and hands back what the user pressed.
import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { extname, join } from 'node:path'
import { type Answers, answersOf, type Batch } from './batch.ts'
import { pageOf, pictureNames } from './page.ts'

const KINDS: Readonly<Record<string, string>> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' }
const MOST_BYTES = 200_000

export interface Shown {
  readonly url: string
  /** Settles once the user has taken the batch and their browser has been told so. */
  readonly taken: Promise<Answers>
  close(): void
}

interface Parts {
  readonly batch: Batch
  /** The directory the pictures are in. */
  readonly dir: string
  readonly answers: Answers
  readonly save: (answers: Answers) => void
}

export async function show({ batch, dir, answers: before, save }: Parts): Promise<Shown> {
  let answers = before
  // Other pages in the user's browser can reach this port; they cannot guess the path.
  const root = `/${randomBytes(16).toString('hex')}/`
  const pictures = new Map([...pictureNames(batch)].map(([picture, name]) => [name, picture]))
  const { promise: taken, resolve: take } = Promise.withResolvers<Answers>()

  const answer = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const { port } = server.address() as AddressInfo
    const path = request.url ?? ''
    if (request.headers.host !== `127.0.0.1:${port}` || !path.startsWith(root)) return end(response, 404)
    const name = path.slice(root.length)
    if (request.method === 'GET' && name === '') return page(response)
    const picture = pictures.get(name)
    if (request.method === 'GET' && picture !== undefined)
      return end(response, 200, await readFile(join(dir, picture)), { 'content-type': KINDS[extname(picture).toLowerCase()] ?? 'application/octet-stream' })
    if (request.method !== 'POST' || (name !== 'save' && name !== 'take')) return end(response, 404)
    if (request.headers.origin !== `http://127.0.0.1:${port}`) return end(response, 403)
    answers = answersOf(batch, JSON.parse(await bodyOf(request)))
    save(answers)
    if (name === 'take') response.on('close', () => take(answers))
    end(response, 204)
  }

  const page = (response: ServerResponse): void => {
    const nonce = randomBytes(16).toString('base64')
    const policy = `default-src 'none'; img-src 'self'; connect-src 'self'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; frame-ancestors 'none'; base-uri 'none'`
    end(response, 200, pageOf(batch, answers, nonce), { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': policy })
  }

  const server = createServer((request, response) => {
    answer(request, response).catch(() => end(response, 400))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return {
    url: `http://127.0.0.1:${port}${root}`,
    taken,
    close: () => {
      server.close()
      server.closeAllConnections()
    },
  }
}

function end(response: ServerResponse, status: number, body?: string | Buffer, headers: Record<string, string> = {}): void {
  if (response.headersSent) return
  response.writeHead(status, { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff', ...headers })
  response.end(body)
}

async function bodyOf(request: IncomingMessage): Promise<string> {
  const parts: Buffer[] = []
  let bytes = 0
  for await (const part of request as AsyncIterable<Buffer>) {
    bytes += part.length
    if (bytes > MOST_BYTES) throw new RangeError('too much')
    parts.push(part)
  }
  return Buffer.concat(parts).toString('utf8')
}
