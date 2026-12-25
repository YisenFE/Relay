// Input for scripts/tool-view.py (scripts/fixtures/regenerate.sh): code the quality tools do not measure. crapper scores
// none of the functions below, so mutator keeps none of their mutation sites; each has a decision and a site. The
// computed method comes before the class field: after a field, a line starting with `[` continues its initializer.

export function wrap<T>(make: () => T): T {
  return make()
}

export class Shapes {
  /** A computed method name. */
  ['computed'](n: number): number {
    return n > 1 ? n - 1 : 0
  }

  /** A class-field arrow. */
  check = (n: number): boolean => (n > 0 ? n === 1 : false)

  /** A #-private method. */
  #hidden(n: number): number {
    return n >= 2 ? n : 1
  }

  open(n: number): number {
    return this.#hidden(n)
  }

  static {
    if (Shapes.name === '') throw new Error('unnamed')
  }
}

/** A generator. */
export function* count(limit: number): Generator<number> {
  for (let n = 0; n < limit; n += 1) yield n
}

/** An arrow behind `satisfies`. */
export const pick = ((n: number): number => (n > 3 ? 3 : n)) satisfies (n: number) => number

/** A method of a class expression. */
export const Named = class {
  twice(n: number): number {
    return n > 4 ? n * 2 : n
  }
}

/** A callback handed to a function at the top level. */
export const made = wrap(() => (Date.now() > 5 ? 'later' : 'never'))

/** A top-level statement. */
export const LIMIT = Number(process.env['LIMIT'] ?? 1) > 0 ? 1 : 0

export default function (n: number): number {
  return n === 6 ? 6 : 0
}
