// Parse mutator snapshots (.metrics/mutate/*.edn): print JSON [{id, status}] for every outcome.
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
const dir = process.argv[2]
const out = []
for (const f of readdirSync(dir).filter((x) => x.endsWith('.edn'))) {
  const text = readFileSync(join(dir, f), 'utf8')
  const block = text.slice(text.indexOf(':outcomes {'), text.indexOf('} :forms'))
  for (const m of block.matchAll(/"((?:[^"\\]|\\.)*)"\s+:(\w+)/g)) out.push({ id: m[1].replace(/\\(.)/g, '$1'), status: m[2], snapshot: f })
}
console.log(JSON.stringify(out))
