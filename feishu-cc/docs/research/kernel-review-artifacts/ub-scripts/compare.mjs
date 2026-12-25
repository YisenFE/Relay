// Join mutator outcomes with the kernel catalog: per-function totals, and for every non-killed site the catalog mutants
// whose find text covers the same source line. Usage: node compare.mjs <outcomes.json> <catalog-map.json> <src dir>
import { readFileSync } from 'node:fs'
const [outcomesFile, catalogFile, srcDir] = process.argv.slice(2)
const outcomes = JSON.parse(readFileSync(outcomesFile, 'utf8'))
const catalog = JSON.parse(readFileSync(catalogFile, 'utf8'))
const bufs = {}
const buf = (f) => (bufs[f] ??= readFileSync(`${srcDir}/${f.replace(/^src\//, '')}`))
const lineAt = (b, off) => b.subarray(0, off).toString('utf8').split('\n').length
const per = {}
const rows = []
for (const o of outcomes) {
  const [file, , form, start, end, original, mutant] = JSON.parse(o.id)
  const key = `${file} ${form.replace(/^defn-?\//, '')}`
  per[key] ??= { killed: 0, survived: 0, other: 0 }
  per[key][o.status === 'killed' ? 'killed' : o.status === 'survived' ? 'survived' : 'other']++
  if (o.status === 'killed') continue
  const b = buf(file)
  const line = lineAt(b, start)
  const ls = b.lastIndexOf(10, start) + 1
  const le = b.indexOf(10, end)
  const touching = catalog.filter((c) => c.file === file && c.start !== null && c.start <= line && line <= c.end).map((c) => c.id)
  rows.push({ status: o.status, file, form, original, mutant, line, ctx: b.subarray(Math.max(ls, start - 40), Math.min(le, end + 40)).toString('utf8'), catalog: touching, id: o.id })
}
console.log(JSON.stringify({ per, rows }, null, 1))
