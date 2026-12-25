// Input for the real quality tools: scripts/fixtures/regenerate.sh runs them here and keeps what they write, so
// the gate's readers are tested on genuine tool output. Each function exists to produce one kind of finding.

/** Complexity 10, fully tested: CRAP 10. */
export function grade(score: number): string {
  if (score > 90) return 'A'
  if (score > 80) return 'B'
  if (score > 70) return 'C'
  if (score > 60) return 'D'
  if (score > 50) return 'E'
  if (score > 40) return 'F'
  if (score > 30) return 'G'
  if (score > 20) return 'H'
  if (score > 10) return 'I'
  return 'J'
}

/** Tested only far from the boundary, so `>=` -> `>` survives. */
export function isAdult(age: number): boolean {
  return age >= 18
}

/** sumOdd and sumEven have the same structure: a dryer candidate. */
export function sumOdd(values: readonly number[]): number {
  let total = 0
  for (const value of values) {
    if (value % 2 === 1) total += value
  }
  return total
}

export function sumEven(items: readonly number[]): number {
  let sum = 0
  for (const item of items) {
    if (item % 2 === 0) sum += item
  }
  return sum
}

/** Never called by the tests. */
export function unused(flag: boolean): boolean {
  return !flag
}

export class Counter {
  private count = 0

  /** A method, so a snapshot has a module.Class namespace. */
  next(): number {
    this.count += 1
    return this.count
  }
}
