// The logger the `feishu` plugin gives the Feishu SDK (spec §18 "开发包的日志"): it writes what the SDK logs into the
// plugin's log, as lines of the event `sdk.log`. It never throws: the SDK calls its logger in catch blocks, where a
// logger that throws is a rejection nobody handles (docs/research/feishu-node-sdk.md §8). It masks secrets and access
// tokens: the SDK has a path that hands its logger a whole request, the App Secret in it, and its debug lines carry the
// long connection's address, a ticket in it (research §7). It writes the SDK's info as debug: the SDK says a lot at
// info, every start() a page of it. And it keeps an object the SDK logs, a request or an answer with its body, only
// while the configuration has `log.include_content`, as message content (spec §17 item 3): a body may carry a message.
// Each long connection's logger is given the App Secret it connects with, and masks it first, wherever it is and
// whatever the shape around it, as it is, as a URL encoding writes it, and as base64 (or base64url) writes it within
// any bytes, whichever of the three ways it falls on base64's groups of three bytes: there only the characters that
// carry the secret's bits alone are masked, and the one or two at either end that carry bits of the bytes around it as
// well stay, giving away less than a byte of it each. Masking by the shapes that carry a secret, a token or a ticket
// follows, for what it does not hold as it is (a token, a ticket).

import { inspect } from 'node:util'
import type { Logger } from '@larksuiteoapi/node-sdk'
import type { PluginLog } from '../../host/contract.ts'

/** The levels of the plugin's log the SDK's lines are written at. */
type Level = 'debug' | 'warn' | 'error'

/** What a masked secret or token reads as. */
const MASK = '***'

/** A bearer token, as an Authorization header carries one. */
const BEARER = /\bBearer\s+[^\s"'&,;)}\]]+/g

/**
 * The value of a key that names a secret, a token, a key or a ticket, as JSON, a query string, util.inspect (of an
 * object or a Map) or a header writes it: `"app_secret":"…"`, `AppSecret: '…'`, `'app_secret' => '…'`,
 * `access_key=…&ticket=…` (the long connection's address), `Authorization: Bearer …`.
 */
const SECRET_VALUE =
  /((?:app_?secret|secret|access_?token|token|access_?key|ticket|authorization)["']?\s*(?:=>|[:=])\s*["']?(?:Bearer\s+)?)[^\s"'&,;)}\]]+/gi

/** A Feishu access token by its shape: `t-` (tenant), `u-` (user) or `a-` (app), then a long run of letters and digits. */
const TOKEN_SHAPE = /\b[tua]-[0-9A-Za-z_-]{16,}/g

/** The plugin's log as the SDK's logger: what each of the SDK's five levels writes, never throwing. */
export class SdkLog implements Logger {
  private readonly log: PluginLog
  /** What it masks wherever it is: the secret given, as it is and as URL and base64 encodings write it (`formsOf`). */
  private readonly hidden: readonly string[]

  /** A logger into `log` that masks `secret`, when given, a long connection's App Secret. */
  constructor(log: PluginLog, secret?: string) {
    this.log = log
    this.hidden = secret === undefined ? [] : formsOf(secret)
  }

  error(...said: unknown[]): void {
    this.write('error', said)
  }

  warn(...said: unknown[]): void {
    this.write('warn', said)
  }

  /** The SDK's info is written as debug. */
  info(...said: unknown[]): void {
    this.write('debug', said)
  }

  debug(...said: unknown[]): void {
    this.write('debug', said)
  }

  trace(...said: unknown[]): void {
    this.write('debug', said)
  }

  /**
   * Writes what the SDK said at `level`: its words, masked, as the line's `text`, and the objects it logged, masked too,
   * as the line's content. The SDK hands its logger what it said as one array (its LoggerProxy); a call with the words
   * as arguments is taken as well. Anything that throws, the log included, is dropped.
   */
  private write(level: Level, said: readonly unknown[]): void {
    try {
      const parts = said.flat()
      const text = parts.filter(isWords).map(wordsOf).join(' ')
      const objects = parts.filter((part) => !isWords(part)).map((part) => this.masked(inspected(part)))
      this.log.write(level, 'sdk.log', {
        detail: { text: this.masked(text) },
        ...(objects.length === 0 ? {} : { content: { objects } }),
      })
    } catch {
      // The SDK would not catch it (research §8): what it said is lost, as a line the log cannot take is.
    }
  }

  /** `text` with each of `hidden` replaced by MASK wherever it is, and then masked by shape (`masked`). */
  private masked(text: string): string {
    return masked(this.hidden.reduce((left, form) => left.replaceAll(form, MASK), text))
  }
}

/**
 * `secret` as it is and as URL and base64 encodings write it; none of an empty one, which is everywhere. Base64 and
 * base64url write it whole when it starts a group of three bytes; within other bytes, at each of the three offsets in a
 * group, by the characters its bits alone make (`within`).
 */
function formsOf(secret: string): string[] {
  const bytes = Buffer.from(secret)
  const forms = [secret, encodeURIComponent(secret), bytes.toString('base64'), bytes.toString('base64url')]
  const shifted = [0, 1, 2].flatMap((offset) => within(bytes, offset))
  return [...forms, ...shifted].filter((form) => form !== '')
}

/**
 * The characters of base64 and of base64url that `bytes` alone make when `offset` bytes of a group of three come
 * before them: they are encoded after that many bytes, and the characters that carry bits of those, or of what may
 * follow, are dropped: six bits a character, so the first ceil(8 × offset / 6), and from floor(8 × (offset + length) /
 * 6) on.
 */
function within(bytes: Buffer, offset: number): string[] {
  const padded = Buffer.concat([Buffer.alloc(offset), bytes])
  const start = Math.ceil((8 * offset) / 6)
  const end = Math.floor((8 * padded.length) / 6)
  return [padded.toString('base64').slice(start, end), padded.toString('base64url').slice(start, end)]
}

/** Whether `part` is words: a string, a primitive, or an error, which is written as its name and message. */
function isWords(part: unknown): boolean {
  return part instanceof Error || typeof part !== 'object' || part === null
}

function wordsOf(part: unknown): string {
  return part instanceof Error ? `${part.name}: ${part.message}` : String(part)
}

/** An object the SDK logged, as util.inspect writes it on one line. */
function inspected(part: unknown): string {
  return inspect(part, { depth: 4, breakLength: Infinity })
}

/** `text` with every secret, token and ticket it carries replaced by MASK. */
export function masked(text: string): string {
  return text.replace(BEARER, `Bearer ${MASK}`).replace(SECRET_VALUE, `$1${MASK}`).replace(TOKEN_SHAPE, MASK)
}
