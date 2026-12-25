// The part of EDN that crapper, dryer and mutator write in their .metrics snapshots: nil, booleans, numbers, strings,
// keywords, vectors, lists and maps. Anything else (symbols, sets, tags, characters) is refused rather than guessed at.

import type { Where } from './parse.ts'

export interface Keyword {
  readonly keyword: string
}

export interface EdnMap {
  readonly entries: readonly (readonly [Edn, Edn])[]
}

export type Edn = null | boolean | number | string | Keyword | readonly Edn[] | EdnMap

export function keyword(name: string): Keyword {
  return { keyword: name }
}

/** The value under the keyword `:name` when `value` is a map that has it. */
export function field(value: Edn | undefined, name: string): Edn | undefined {
  if (!isMap(value)) return undefined
  return value.entries.find(([key]) => isKeyword(key) && key.keyword === name)?.[1]
}

export function isKeyword(value: Edn | undefined): value is Keyword {
  return typeof value === 'object' && value !== null && 'keyword' in value
}

export function isList(value: Edn | undefined): value is readonly Edn[] {
  return Array.isArray(value)
}

/** A vector or list, where a tool report must have one. */
export function list(value: Edn | undefined, where: Where): readonly Edn[] {
  if (!isList(value)) return where.fail('must be a vector')
  return value
}

export function isMap(value: Edn | undefined): value is EdnMap {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && 'entries' in value
}

export function parseEdn(text: string): Edn {
  const reader = new Reader(text)
  const value = reader.value()
  reader.end()
  return value
}

const ATOM = /[^\s,()[\]{}";]+/y
const STRING = /"((?:[^"\\]|\\.)*)"/sy
const NUMBER = /^-?\d+(\.\d+)?([eE][-+]?\d+)?$/
const ESCAPES: ReadonlyMap<string, string> = new Map([
  ['"', '"'],
  ['\\', '\\'],
  ['n', '\n'],
  ['t', '\t'],
  ['r', '\r'],
])
const CLOSERS: ReadonlyMap<string, string> = new Map([
  ['[', ']'],
  ['(', ')'],
  ['{', '}'],
])

class Reader {
  private readonly text: string
  private at: number

  constructor(text: string) {
    this.text = text
    this.at = 0
  }

  value(): Edn {
    const char = this.next()
    const closer = CLOSERS.get(char)
    if (closer === '}') return this.map()
    if (closer !== undefined) return this.sequence(closer)
    if (char === '"') return this.string()
    return this.atom()
  }

  end(): void {
    this.skip()
    if (this.at < this.text.length) throw this.error('unexpected text')
  }

  private map(): EdnMap {
    this.at += 1
    const entries: (readonly [Edn, Edn])[] = []
    while (this.next() !== '}') {
      const key = this.value()
      if (this.next() === '}') throw new Error('EDN map has an odd number of forms')
      entries.push([key, this.value()])
    }
    this.at += 1
    return { entries }
  }

  private sequence(closer: string): Edn[] {
    this.at += 1
    const items: Edn[] = []
    while (this.next() !== closer) items.push(this.value())
    this.at += 1
    return items
  }

  private string(): string {
    STRING.lastIndex = this.at
    const body = STRING.exec(this.text)?.[1]
    if (body === undefined) throw new Error('EDN has an unterminated string')
    this.at = STRING.lastIndex
    return body.replace(/\\(.)/gs, (_, char: string) => this.escape(char))
  }

  private escape(char: string): string {
    const escaped = ESCAPES.get(char)
    if (escaped === undefined) throw new Error(`EDN has an unsupported escape \\${char}`)
    return escaped
  }

  private atom(): Edn {
    ATOM.lastIndex = this.at
    const token = ATOM.exec(this.text)?.[0]
    if (token === undefined) throw this.error(`unexpected ${this.text.charAt(this.at)}`)
    const value = parseAtom(token)
    if (value === undefined) throw this.error('unsupported value')
    this.at += token.length
    return value
  }

  /** Skips whitespace, commas and comments, and returns the next character; at the end of the text that is an error. */
  private next(): string {
    this.skip()
    if (this.at >= this.text.length) throw new Error('EDN ends early: unexpected end of input')
    return this.text.charAt(this.at)
  }

  private skip(): void {
    const gap = /(?:[\s,]|;[^\n]*)*/y
    gap.lastIndex = this.at
    gap.test(this.text)
    this.at = gap.lastIndex
  }

  private error(what: string): Error {
    return new Error(`EDN: ${what} at ${String(this.at)}`)
  }
}

/** nil, a boolean, a keyword or a number; undefined for anything else (a symbol). */
function parseAtom(token: string): Edn | undefined {
  if (token === 'nil') return null
  if (token === 'true' || token === 'false') return token === 'true'
  if (token.startsWith(':') && token.length > 1) return keyword(token.slice(1))
  return NUMBER.test(token) ? Number(token) : undefined
}
