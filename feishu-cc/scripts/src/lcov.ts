// Node writes one lcov record per loaded module, so a source file that a test imports a second time under another URL
// (as the kernel's rv-contract test did until M3: src/api.ts as ?copy=a and ?copy=b) gets several records. crapper reads
// only the last record of a file and the coverage gate would too, so both would see a partial run. The test step merges
// them: function and line hits add up; V8 numbers branch blocks afresh in each load, so the blocks of two records do not
// correspond, and the branches come from the record that has the most of them (the full load).
//
// A function is its first line and its name together: one file may have two functions of the same name (a facade's
// `use` arrow and the `use` method), and FN and FNDA lines name them in the same order.

import { ShapeError } from './parse.ts'

const malformed = (): ShapeError => new ShapeError('the lcov report is not in the shape the gate reads')

/** One lcov record as written. */
interface Record {
  readonly path: string
  readonly functions: { readonly at: string; readonly name: string }[]
  readonly functionHits: { readonly name: string; readonly hits: number }[]
  readonly lineHits: [number, number][]
  /** `line,block,branch` to hits. */
  readonly branches: Map<string, number>
}

interface FileCoverage {
  /** `line,name` to hits, in the order first seen. */
  readonly functions: Map<string, number>
  readonly lineHits: Map<number, number>
  branches: Map<string, number>
}

export function mergeLcov(text: string): string {
  const files = new Map<string, FileCoverage>()
  for (const record of readRecords(text)) fold(files, record)
  return [...files].map(([path, coverage]) => serialize(path, coverage)).join('')
}

function readRecords(text: string): Record[] {
  const records: Record[] = []
  let current: Record | undefined
  for (const line of text.split('\n')) {
    if (line.startsWith('SF:')) records.push((current = emptyRecord(line.slice(3))))
    else if (line === 'end_of_record') current = undefined
    else readLine(line, current)
  }
  return records
}

function emptyRecord(path: string): Record {
  return { path, functions: [], functionHits: [], lineHits: [], branches: new Map() }
}

/** Totals (FNF, LH …) and TN are recomputed or dropped; only the data lines are read. */
/** `FN:<line>,<name>`, `FNDA:<hits>,<name>`, `DA:<line>,<hits>`, `BRDA:<line>,<block>,<branch>,<hits>`. */
const DATA = /^(FN|FNDA|DA):([^,]*),(.*)$|^BRDA:(.*),([^,]*)$/

function readLine(line: string, record: Record | undefined): void {
  const data = DATA.exec(line)
  if (data === null) return
  if (record === undefined) throw malformed()
  store(record, data)
}

function store(record: Record, [, tag, first = '', rest = '', branch = '', taken = '']: RegExpExecArray): void {
  if (tag === 'FN') record.functions.push({ at: first, name: rest })
  else if (tag === 'FNDA') record.functionHits.push({ name: rest, hits: count(first) })
  else if (tag === 'DA') record.lineHits.push([Number(first), count(rest)])
  else record.branches.set(branch, count(taken))
}

/** A hit count; lcov writes `-` for a branch whose block never ran. */
function count(text: string): number {
  const hits = text === '-' ? 0 : Number(text)
  if (!Number.isInteger(hits)) throw malformed()
  return hits
}

function fold(files: Map<string, FileCoverage>, record: Record): void {
  let file = files.get(record.path)
  if (file === undefined) {
    file = { functions: new Map(), lineHits: new Map(), branches: new Map() }
    files.set(record.path, file)
  }
  for (const [key, hits] of functionKeys(record)) add(file.functions, key, hits)
  for (const [at, hits] of record.lineHits) add(file.lineHits, at, hits)
  if (record.branches.size > file.branches.size) file.branches = record.branches
}

/** Node writes the FNDA lines of a record in the order of its FN lines; the n-th of each is one function. */
function functionKeys(record: Record): [string, number][] {
  return record.functions.map(({ at, name }, n) => {
    const hits = record.functionHits[n]
    if (hits === undefined || hits.name !== name) throw malformed()
    return [`${at},${name}`, hits.hits]
  })
}

function add<K>(map: Map<K, number>, key: K, hits: number): void {
  const before = map.get(key)
  map.set(key, before === undefined ? hits : before + hits)
}

function serialize(path: string, file: FileCoverage): string {
  const lines = [...file.lineHits].sort(([a], [b]) => a - b)
  const hit = (hits: Iterable<number>): number => [...hits].filter((h) => h > 0).length
  const name = (key: string): string => key.slice(key.indexOf(',') + 1)
  return [
    'TN:',
    `SF:${path}`,
    ...[...file.functions.keys()].map((key) => `FN:${key}`),
    ...[...file.functions].map(([key, hits]) => `FNDA:${String(hits)},${name(key)}`),
    `FNF:${String(file.functions.size)}`,
    `FNH:${String(hit(file.functions.values()))}`,
    ...[...file.branches].map(([at, hits]) => `BRDA:${at},${String(hits)}`),
    `BRF:${String(file.branches.size)}`,
    `BRH:${String(hit(file.branches.values()))}`,
    ...lines.map(([at, hits]) => `DA:${String(at)},${String(hits)}`),
    `LF:${String(lines.length)}`,
    `LH:${String(hit(lines.map(([, hits]) => hits)))}`,
    'end_of_record',
    '',
  ].join('\n')
}
