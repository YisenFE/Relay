// Reading the core's rows back: node:sqlite gives each column as a plain value of no known type, so each is checked
// here, once, rather than asserted. A column that holds something else means the store was changed behind the core's
// back; that throws, naming the table and the column.

import type { SQLOutputValue } from 'node:sqlite'

export type Row = Record<string, SQLOutputValue>

/** A row being read, with the table it came from, for the message when a column holds what it should not. */
export interface Read {
  readonly table: string
  readonly row: Row
}

/** A read that found a column holding what the core never writes there. */
export class BadColumn extends Error {
  override readonly name = 'BadColumn'
}

export function text(r: Read, column: string): string {
  const value = r.row[column]
  if (typeof value !== 'string') throw bad(r, column, 'text')
  return value
}

export function integer(r: Read, column: string): number {
  const value = r.row[column]
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) throw bad(r, column, 'an integer')
  return value
}

/** A column that holds one of `values`. */
export function oneOf<const V extends string>(r: Read, column: string, values: readonly V[]): V {
  const value = text(r, column)
  const found = values.find((v) => v === value)
  if (found === undefined) throw bad(r, column, values.join(' | '))
  return found
}

/** A column of JSON text, parsed and then read by `read`, which throws on what it does not take. */
export function json<T>(r: Read, column: string, read: (value: unknown) => T): T {
  const source = text(r, column)
  try {
    return read(JSON.parse(source))
  } catch (error) {
    throw bad(r, column, `JSON it reads (${error instanceof Error ? error.message : String(error)})`)
  }
}

/** `read` of the column, or null when the column is null. */
export function orNull<T>(r: Read, column: string, read: (r: Read, column: string) => T): T | null {
  return r.row[column] === null ? null : read(r, column)
}

function bad(r: Read, column: string, expected: string): BadColumn {
  return new BadColumn(`${r.table}.${column} holds ${String(r.row[column])}, not ${expected}`)
}

/**
 * A reader of a list, for `json`: each item read by `read`, in its order. A value that is no list throws, and so does
 * an item `read` refuses.
 */
export function listOf<T>(read: (item: unknown) => T): (value: unknown) => T[] {
  return (value) => {
    if (!Array.isArray(value)) throw new TypeError('not a list')
    return value.map((item) => read(item))
  }
}

/** A list of strings, or a throw. */
export function stringList(value: unknown): string[] {
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string'))
    throw new TypeError('not a list of strings')
  return value
}

/** An object's field, or undefined; for reading JSON whose shape is checked field by field. */
export function field(value: unknown, key: string): unknown {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new TypeError('not an object')
  const found: unknown = Reflect.get(value, key)
  return found
}
