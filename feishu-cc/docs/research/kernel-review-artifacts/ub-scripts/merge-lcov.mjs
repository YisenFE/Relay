// Merge LCOV records that name the same source file (e.g. src/api.ts imported twice as ?copy=a / ?copy=b):
// line hits and function hits are summed. V8 numbers branch blocks per load, so block ids of two records do not match:
// branches come from the record with the most branch entries (the primary load). Prints merged LCOV to stdout.
import { readFileSync } from 'node:fs'
const text = readFileSync(process.argv[2], 'utf8')
const files = new Map()
let cur
const get = (sf) => { if (!files.has(sf)) files.set(sf, { fn: new Map(), fnda: new Map(), da: new Map(), brda: new Map(), recs: [] }); const f = files.get(sf); f.cur = new Map(); f.recs.push(f.cur); return f }
for (const raw of text.split('\n')) {
  const line = raw.trim()
  if (line.startsWith('SF:')) cur = get(line.slice(3))
  else if (line === 'end_of_record') cur = undefined
  else if (!cur) continue
  else if (line.startsWith('FN:')) { const [l, ...name] = line.slice(3).split(','); cur.fn.set(name.join(','), l) }
  else if (line.startsWith('FNDA:')) { const [h, ...name] = line.slice(5).split(','); const k = name.join(','); cur.fnda.set(k, (cur.fnda.get(k) ?? 0) + Number(h)) }
  else if (line.startsWith('DA:')) { const [l, h] = line.slice(3).split(','); cur.da.set(Number(l), (cur.da.get(Number(l)) ?? 0) + Number(h)) }
  else if (line.startsWith('BRDA:')) { const [l, b, br, t] = line.slice(5).split(','); cur.cur.set(`${l},${b},${br}`, t === '-' ? 0 : Number(t)) }
}
const out = []
for (const [sf, r] of files) {
  r.brda = r.recs.reduce((a, b) => (b.size > a.size ? b : a))
  out.push('TN:', `SF:${sf}`)
  for (const [name, l] of r.fn) out.push(`FN:${l},${name}`)
  for (const [name, h] of r.fnda) out.push(`FNDA:${h},${name}`)
  out.push(`FNF:${r.fn.size}`, `FNH:${[...r.fnda.values()].filter((h) => h > 0).length}`)
  const brs = [...r.brda].sort((a, b) => Number(a[0].split(',')[0]) - Number(b[0].split(',')[0]))
  for (const [k, t] of brs) out.push(`BRDA:${k},${t}`)
  out.push(`BRF:${brs.length}`, `BRH:${brs.filter(([, t]) => t > 0).length}`)
  const das = [...r.da].sort((a, b) => a[0] - b[0])
  for (const [l, h] of das) out.push(`DA:${l},${h}`)
  out.push(`LF:${das.length}`, `LH:${das.filter(([, h]) => h > 0).length}`, 'end_of_record')
}
process.stdout.write(out.join('\n') + '\n')
