// How the gate names a function in a baseline: as crapper and mutator name it, but relative to its file. crapper's
// namespace is the module (the path under src/, its extension dropped, `/` as `.`) and, for a method, the class:
// `runtime.Runtime` + `validate` in src/runtime.ts is `Runtime.validate` here, `order` + `computeOrder` in src/order.ts
// is `computeOrder`. With the file beside it, a name says where the function is; and a migration (migration.ts) says
// where it went by the same name.

/** A function crapper scores, where the tool view (measured.ts) says it is. */
export interface ScoredFunction {
  /** Relative to the workspace. */
  readonly file: string
  /** `Class.method`, or the bare name of a module-level function. */
  readonly name: string
  readonly startLine: number
  readonly endLine: number
  readonly startByte: number
  readonly endByte: number
}

/** crapper's module namespace of a file: src/main/check.ts is `main.check`. */
export function moduleOf(file: string): string {
  const path = file.startsWith('src/') ? file.slice(4) : file
  return path.replace(/\.[cm]?[jt]sx?$/, '').replaceAll('/', '.')
}

/** The name of crapper's `namespace` + `name` in `file`. */
export function functionName(file: string, namespace: string, name: string): string {
  const module = moduleOf(file)
  if (namespace === module) return name
  return namespace.startsWith(`${module}.`) ? `${namespace.slice(module.length + 1)}.${name}` : `${namespace}.${name}`
}

/** The innermost scored function of `file` whose lines hold `line`. */
export function enclosing(
  functions: readonly ScoredFunction[],
  file: string,
  line: number,
): ScoredFunction | undefined {
  const holding = functions.filter((f) => f.file === file && f.startLine <= line && line <= f.endLine)
  // Of nested functions, the inner one starts last.
  return holding.toSorted((a, b) => b.startByte - a.startByte)[0]
}
