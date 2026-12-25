// Re-run mutator survivors IN PLACE with the kernel catalog's own RUN (mutations.mjs: every behaviour file except
// tarball.test.ts and known-by-design.test.ts, --test-timeout=30000 --test-force-exit): types.test.ts (tsc), x-leak and
// R11e included. Each mutant is written at its exact byte span, run, then the original bytes are restored and the file's
// sha256 is checked. Usage: node confirm-inplace.mjs <package dir> <ids.json> > results.jsonl
import { readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
const [pkg, idsFile] = process.argv.slice(2)
const ids = JSON.parse(readFileSync(idsFile, 'utf8'))
const files = readdirSync(join(pkg, 'test')).filter((f) => f.endsWith('.test.ts') && !['tarball.test.ts', 'known-by-design.test.ts'].includes(f)).sort()
const RUN = ['--conditions=dreamux-source', '--test', '--test-timeout=30000', '--test-force-exit', ...files.map((f) => `test/${f}`)]
const sha = (b) => createHash('sha256').update(b).digest('hex')
const env = { ...process.env }; delete env.NODE_TEST_CONTEXT
for (const id of ids) {
  const [file, , form, start, end, original, mutant] = JSON.parse(id)
  const path = join(pkg, file)
  const orig = readFileSync(path)
  const before = sha(orig)
  if (orig.subarray(start, end).toString('utf8') !== original) { console.log(JSON.stringify({ id, verdict: 'BYTES MOVED' })); continue }
  writeFileSync(path, Buffer.concat([orig.subarray(0, start), Buffer.from(mutant, 'utf8'), orig.subarray(end)]))
  const t0 = Date.now()
  let r
  try { r = spawnSync(process.execPath, RUN, { cwd: pkg, env, encoding: 'utf8', maxBuffer: 256 << 20, timeout: 600_000 }) }
  finally { writeFileSync(path, orig) }
  const after = sha(readFileSync(path))
  if (after !== before) { console.log(JSON.stringify({ id, verdict: 'RESTORE FAILED' })); process.exit(1) }
  const out = `${r.stdout}\n${r.stderr}`
  const failing = [...new Set((out.match(/^✖ .*$/gm) ?? []).map((l) => l.replace(/ \([\d.]+m?s\)$/, '').slice(0, 140)))]
  console.log(JSON.stringify({ id, form, verdict: r.status === 0 ? 'SURVIVED' : `KILLED(${r.status ?? r.signal})`, ms: Date.now() - t0, failing }))
}
