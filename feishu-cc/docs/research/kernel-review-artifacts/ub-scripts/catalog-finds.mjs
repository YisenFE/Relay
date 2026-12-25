// For every mutant in a package's mutations.mjs: how many times each find text occurs in its file now.
// Usage: node catalog-finds.mjs <package dir>  -> JSON lines {id, file, count, start, end}
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
const pkg = process.argv[2]
const all = (await import(pathToFileURL(join(pkg, 'mutations.mjs')).href)).default
const lineOf = (text, idx) => text.slice(0, idx).split('\n').length
for (const m of all) {
  const edits = m.edits ?? [{ file: m.file, find: m.find, replace: m.replace }]
  for (const e of edits) {
    const text = readFileSync(join(pkg, e.file), 'utf8')
    let count = 0, idx = -1, first = -1
    while ((idx = text.indexOf(e.find, idx + 1)) !== -1) { count++; if (first < 0) first = idx }
    console.log(JSON.stringify({ id: m.id, file: e.file, count, start: first < 0 ? null : lineOf(text, first), end: first < 0 ? null : lineOf(text, first + e.find.length), multi: !!m.edits }))
  }
}
