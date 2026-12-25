// Readers check outside data once, where it comes in, and give back a typed value. A message is declared once as a
// reader, and its type is derived from that declaration, so the shape is written in one place.
// Runs in the mod's environment as well as in Node: standard JavaScript only.

export class ProtocolError extends Error {
  override readonly name = 'ProtocolError'
}

export type Reader<T> = (value: unknown, path: string) => T

/** What a reader reads. */
export type Read<R> = R extends Reader<infer T> ? T : never

/** Marks an object field that may be left out; a present field must still read. */
export interface Optional<T> {
  readonly optional: Reader<T>
}

type Field = Reader<unknown> | Optional<unknown>

type Shape = Readonly<Record<string, Field>>

type RequiredKeys<S extends Shape> = { [K in keyof S]: S[K] extends Optional<unknown> ? never : K }[keyof S]
type OptionalKeys<S extends Shape> = Exclude<keyof S, RequiredKeys<S>>

type Simplify<T> = { [K in keyof T]: T[K] } & {}

export type ObjectOf<S extends Shape> = Simplify<
  { readonly [K in RequiredKeys<S>]: S[K] extends Reader<infer T> ? T : never } & {
    readonly [K in OptionalKeys<S>]?: S[K] extends Optional<infer T> ? T : never
  }
>

function fail(path: string, expected: string): never {
  throw new ProtocolError(`${path || 'the message'}: expected ${expected}`)
}

export function text(value: unknown, path: string): string {
  return typeof value === 'string' ? value : fail(path, 'a string')
}

/** A string that names something: empty would address nothing. */
export function name(value: unknown, path: string): string {
  return text(value, path) === '' ? fail(path, 'a non-empty string') : (value as string)
}

export function integer(value: unknown, path: string): number {
  return Number.isSafeInteger(value) ? (value as number) : fail(path, 'an integer')
}

/** Any number, a fraction too. */
export function number(value: unknown, path: string): number {
  return Number.isFinite(value) ? (value as number) : fail(path, 'a number')
}

export function flag(value: unknown, path: string): boolean {
  return typeof value === 'boolean' ? value : fail(path, 'a boolean')
}

export function literal<const L extends string>(...values: readonly L[]): Reader<L> {
  return (value, path) => readLiteral(values, value, path)
}

function readLiteral<L extends string>(values: readonly L[], value: unknown, path: string): L {
  return values.includes(value as L) ? (value as L) : fail(path, values.join(' | '))
}

export function nullable<T>(reader: Reader<T>): Reader<T | null> {
  return (value, path) => readNullable(reader, value, path)
}

function readNullable<T>(reader: Reader<T>, value: unknown, path: string): T | null {
  return value === null ? null : reader(value, path)
}

export function optional<T>(reader: Reader<T>): Optional<T> {
  return { optional: reader }
}

export function list<T>(reader: Reader<T>): Reader<readonly T[]> {
  return (value, path) => readList(reader, value, path)
}

function readList<T>(reader: Reader<T>, value: unknown, path: string): readonly T[] {
  if (!Array.isArray(value)) fail(path, 'an array')
  return value.map((item, index) => reader(item, `${path}[${String(index)}]`))
}

/** A record with any keys, each value read by `reader`. */
export function record<T>(reader: Reader<T>): Reader<Readonly<Record<string, T>>> {
  return (value, path) => readRecord(reader, value, path)
}

function readRecord<T>(reader: Reader<T>, value: unknown, path: string): Readonly<Record<string, T>> {
  const source = plain(value, path)
  return Object.fromEntries(Object.entries(source).map(([key, item]) => [key, reader(item, `${path}.${key}`)]))
}

function plain(value: unknown, path: string): Readonly<Record<string, unknown>> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail(path, 'an object')
  return value as Record<string, unknown>
}

function isOptional(field: Field): field is Optional<unknown> {
  return typeof field === 'object'
}

/** Reads the fields the shape names and drops any other: a newer peer may send more. */
export function object<const S extends Shape>(shape: S): Reader<ObjectOf<S>> {
  return (value, path) => readObject(shape, value, path)
}

function readObject<S extends Shape>(shape: S, value: unknown, path: string): ObjectOf<S> {
  const source = plain(value, path)
  const out: Record<string, unknown> = {}
  for (const [key, field] of Object.entries(shape)) {
    const item = source[key]
    const at = within(path, key)
    if (!isOptional(field)) out[key] = field(item, at)
    else if (item !== undefined) out[key] = field.optional(item, at)
  }
  return out as ObjectOf<S>
}

/** The path of field `key` of the value at `path`. */
function within(path: string, key: string): string {
  return path === '' ? key : `${path}.${key}`
}

type Variants = Readonly<Record<string, Shape>>

export type UnionOf<K extends string, V extends Variants> = {
  [T in keyof V & string]: Simplify<Readonly<Record<K, T>> & ObjectOf<V[T]>>
}[keyof V & string]

/** A tagged union: `key` names the variant, whose shape reads the rest. */
export function union<const K extends string, const V extends Variants>(key: K, variants: V): Reader<UnionOf<K, V>> {
  return (value, path) => readUnion(key, variants, value, path)
}

function readUnion<K extends string, V extends Variants>(
  key: K,
  variants: V,
  value: unknown,
  path: string,
): UnionOf<K, V> {
  const tag = plain(value, path)[key]
  // Only the variants' own names: a tag such as 'toString' names no variant.
  const shape = typeof tag === 'string' && Object.hasOwn(variants, tag) ? variants[tag] : undefined
  if (shape === undefined) fail(within(path, key), Object.keys(variants).join(' | '))
  return { ...readObject(shape, value, path), [key]: tag } as UnionOf<K, V>
}

/** Parses JSON text and reads it; malformed text is a ProtocolError like any other mismatch. */
export function parse<T>(reader: Reader<T>, json: string): T {
  let value: unknown
  try {
    value = JSON.parse(json)
  } catch {
    throw new ProtocolError('the message: not JSON')
  }
  return reader(value, '')
}
