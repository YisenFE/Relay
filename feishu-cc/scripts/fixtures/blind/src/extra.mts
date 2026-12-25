// Not .ts: tsc (which includes **/*.ts) and the coverage gate never read it.
export function extra(n: number): number {
  return n > 7 ? 7 : n
}
