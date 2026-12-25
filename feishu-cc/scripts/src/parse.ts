// Reading data that comes from outside the gate: the files a workspace writes (quality/*.json), the reports the tools
// write, and the plans and results the gate's own processes hand each other. Each reader checks one value where it
// comes in and, when it is not in the shape the gate reads, says where it was: the file and the key inside it.

export type JsonObject = Readonly<Record<string, unknown>>

export class ShapeError extends Error {}

/** A place in outside data: the file or report, and the key path inside it (`mutator.run.flags[1]`). */
export class Where {
  readonly source: string
  readonly path: string

  constructor(source: string, path = '') {
    this.source = source
    this.path = path
  }

  key(name: string): Where {
    return new Where(this.source, this.path === '' ? name : `${this.path}.${name}`)
  }

  item(index: number): Where {
    return new Where(this.source, `${this.path}[${String(index)}]`)
  }

  fail(problem: string): never {
    throw new ShapeError(`${this.toString()}: ${problem}`)
  }

  toString(): string {
    return this.path === '' ? this.source : `${this.source} ${this.path}`
  }
}

export function parseJson(json: string, where: Where): unknown {
  try {
    return JSON.parse(json)
  } catch {
    return where.fail('is not JSON')
  }
}

/** A parsed JSON value that is an object: not null and not an array. */
export function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** An object; with `keys`, one that has no other key, so that a misspelt key fails instead of being ignored. */
export function object(value: unknown, where: Where, keys?: readonly string[]): JsonObject {
  if (!isJsonObject(value)) return where.fail('must be an object')
  if (keys === undefined) return value
  const unknown = Object.keys(value).filter((key) => !keys.includes(key))
  if (unknown.length > 0) {
    where.fail(`${unknown.map((key) => `"${key}"`).join(', ')}: not a key the gate reads (it reads ${keys.join(', ')})`)
  }
  return value
}

/** An object that may be absent, which reads as an empty one. */
export function optionalObject(value: unknown, where: Where, keys?: readonly string[]): JsonObject {
  return value === undefined ? {} : object(value, where, keys)
}

/** `value` when `is` holds for it; otherwise the failure, with `problem`. */
function checked<T>(value: unknown, where: Where, is: (value: unknown) => value is T, problem: string): T {
  if (!is(value)) return where.fail(problem)
  return value
}

export function array(value: unknown, where: Where): readonly unknown[] {
  return checked(value, where, Array.isArray, 'must be an array')
}

export function text(value: unknown, where: Where): string {
  return checked(value, where, (v): v is string => typeof v === 'string', 'must be a string')
}

/** One of the strings in `options`. */
export function oneOf<T extends string>(value: unknown, options: readonly T[], where: Where): T {
  const string = text(value, where)
  return options.find((option) => option === string) ?? where.fail(`must be one of ${options.join(', ')}`)
}

/** A string with something in it besides spaces: a reason, a name, a path. */
export function filled(value: unknown, where: Where): string {
  const string = text(value, where)
  if (string.trim() === '') return where.fail('must not be empty')
  return string
}

export function number(value: unknown, where: Where): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return where.fail('must be a number')
  return value
}

/** An integer of at least `min`. */
export function integer(value: unknown, where: Where, min: number): number {
  const n = number(value, where)
  if (!Number.isInteger(n) || n < min) return where.fail(`must be an integer of at least ${String(min)}`)
  return n
}

export function flag(value: unknown, where: Where): boolean {
  return checked(value, where, (v): v is boolean => typeof v === 'boolean', 'must be true or false')
}

export function strings(value: unknown, where: Where): string[] {
  return array(value, where).map((item, at) => text(item, where.item(at)))
}

/** An object of names to non-empty reasons; absent reads as none. */
export function reasons(value: unknown, where: Where): Map<string, string> {
  const entries = Object.entries(optionalObject(value, where))
  return new Map(entries.map(([key, reason]) => [key, filled(reason, where.key(key))]))
}
