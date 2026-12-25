// Classify each catalog mutant: can mutator's single-operator rules express it? A mutant is "operator" when find and
// replace differ in exactly one token and that token pair is one mutator uses for TypeScript. Prints counts and lists.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
const pkg = process.argv[2]
const all = (await import(pathToFileURL(join(pkg, 'mutations.mjs')).href)).default
const tok = (s) => s.match(/===|!==|==|!=|<=|>=|&&|\|\||\?\?|\?\.|[A-Za-z_$][\w$]*|\d+|\S/g) ?? []
const PAIRS = new Set(['===|!==', '!==|===', '==|!=', '!=|==', '&&|||', '|||&&', '??|||', '?.|.', 'true|false', 'false|true', '0|1', '1|0', '<|<=', '<=|<', '>|>=', '>=|>', '+|-', '-|+', '*|/'])
const kinds = { operator: [], 'delete-!': [], package: [], multi: [], other: [] }
for (const m of all) {
  if (m.edits) { kinds[m.edits.some((e) => e.file === 'package.json') ? 'package' : 'multi'].push(m.id); continue }
  if (m.file === 'package.json') { kinds.package.push(m.id); continue }
  const a = tok(m.find), b = tok(m.replace)
  let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++
  let j = 0; while (j < a.length - i && j < b.length - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++
  const da = a.slice(i, a.length - j), db = b.slice(i, b.length - j)
  if (da.length === 1 && db.length === 1 && PAIRS.has(`${da[0]}|${db[0]}`)) kinds.operator.push(m.id)
  else if (da.length === 1 && da[0] === '!' && db.length === 0) kinds['delete-!'].push(m.id)
  else kinds.other.push(m.id)
}
for (const [k, v] of Object.entries(kinds)) console.log(k, v.length, k === 'operator' || k === 'delete-!' ? v.join(' ') : '')
