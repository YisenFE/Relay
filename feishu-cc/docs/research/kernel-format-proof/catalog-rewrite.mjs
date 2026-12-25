// Rewrites the kernel's mutation catalog for formatted code, and checks the result (feishu-cc ticket 42, M3 unit U8).
//
//   node docs/research/kernel-format-proof/catalog-rewrite.mjs <old kernel dir> <new kernel dir> [--after=<json>] [--write]
//
// Run from the repository root (oxfmt reads its .oxfmtrc.json there). <old kernel dir> holds the kernel before
// formatting, its mutations.mjs included; <new kernel dir> the formatted kernel. For each mutant of the old catalog:
// apply it to the old files, format what it produced, and compare that with the formatted files. The difference is the
// same mutation on formatted code. When the old find and replace texts still produce exactly that, the mutant is kept;
// otherwise its edits are derived from the difference, line by line, with as many lines around each as make its find
// text occur once. With --write, the derived texts replace the old ones in <new kernel dir>/mutations.mjs (which must
// be the old catalog, formatted). Then, and without --write, it checks the catalog in <new kernel dir>: the same mutant
// ids, and every mutant applied to the formatted files gives exactly the formatted result of the old mutant applied
// to the old files. Exit 0 when that holds for every mutant. --after names the edits made by hand after oxfmt
// (after-format.json: `{ file, why, find, replace }`), applied to every formatted file they name, the formatted
// result of a mutant included; the script first checks that they turn the formatted old files into the new ones.
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const [oldDir, newDir, ...flags] = process.argv.slice(2)
if (!oldDir || !newDir) {
  console.error('usage: catalog-rewrite.mjs <old kernel dir> <new kernel dir> [--write]')
  process.exit(2)
}
const write = flags.includes('--write')
const afterFlag = flags.find((f) => f.startsWith('--after='))
const after = afterFlag ? JSON.parse(readFileSync(afterFlag.slice('--after='.length), 'utf8')) : []
const root = process.cwd()
const oxfmt = join(root, 'node_modules/.bin/oxfmt')
/** Where oxfmt is told a file of the kernel lives, so that the repository's config applies to it. */
const formatPath = (file) => relative(root, resolve(newDir, file))

/** oxfmt's output for `text` as the file `file`, then the edits made by hand after it. */
function format(file, text) {
  let out = execFileSync(oxfmt, [`--stdin-filepath=${formatPath(file)}`], { input: text, encoding: 'utf8', cwd: root })
  for (const e of after.filter((a) => a.file === file)) {
    if (!once(out, e.find)) throw new Error(`${file}: an after-format edit's find text does not occur once`)
    out = out.replace(e.find, () => e.replace)
  }
  return out
}
const once = (text, find) => text.split(find).length - 1 === 1

/** Apply a mutant's edits in order, as scripts/src/catalog.ts does; undefined when a find text is not there once. */
function apply(read, edits) {
  const out = new Map()
  for (const { file, find, replace } of edits) {
    const text = out.get(file) ?? read(file)
    if (!once(text, find)) return undefined
    out.set(file, text.replace(find, () => replace))
  }
  return out
}
const editsOf = (m) => m.edits ?? [{ file: m.file, find: m.find, replace: m.replace }]

const cache = new Map()
const readOld = (file) => readFileSync(join(oldDir, file), 'utf8')
const readNew = (file) => {
  if (!cache.has(file)) cache.set(file, readFileSync(join(newDir, file), 'utf8'))
  return cache.get(file)
}

/** The old mutant's result, formatted, file by file. */
function expected(m) {
  const mutated = apply(readOld, editsOf(m))
  if (!mutated) throw new Error(`${m.id}: does not apply to the old files`)
  return new Map([...mutated].map(([file, text]) => [file, format(file, text)]))
}

/** Line hunks turning `a` into `b`: [start, end) in a's lines, [start, end) in b's lines. A plain LCS over the lines. */
function hunks(a, b) {
  let pre = 0
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++
  let suf = 0
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++
  const x = a.slice(pre, a.length - suf)
  const y = b.slice(pre, b.length - suf)
  const l = Array.from({ length: x.length + 1 }, () => new Array(y.length + 1).fill(0))
  for (let i = x.length - 1; i >= 0; i--)
    for (let j = y.length - 1; j >= 0; j--) l[i][j] = x[i] === y[j] ? l[i + 1][j + 1] + 1 : Math.max(l[i + 1][j], l[i][j + 1])
  const out = []
  let i = 0
  let j = 0
  let open
  const close = () => {
    if (open) out.push({ a: [open.i + pre, i + pre], b: [open.j + pre, j + pre] })
    open = undefined
  }
  while (i < x.length || j < y.length) {
    if (i < x.length && j < y.length && x[i] === y[j]) {
      close()
      i++
      j++
    } else {
      open ??= { i, j }
      if (j < y.length && (i === x.length || l[i][j + 1] >= l[i + 1][j])) j++
      else i++
    }
  }
  close()
  // Hunks a few lines apart become one edit: one find text reads better than several, and is more likely unique.
  const merged = []
  for (const h of out) {
    const last = merged.at(-1)
    if (last && h.a[0] - last.a[1] <= 3) merged[merged.length - 1] = { a: [last.a[0], h.a[1]], b: [last.b[0], h.b[1]] }
    else merged.push(h)
  }
  return merged
}

/** Edits that turn `before` into `after` (one file), each find text occurring once where it applies. */
function derive(file, before, after) {
  const a = before.split('\n')
  const b = after.split('\n')
  const edits = []
  let text = before
  let shift = 0 // lines added so far by earlier edits
  for (const h of hunks(a, b)) {
    for (let context = 0; ; context++) {
      const [a0, a1] = [Math.max(0, h.a[0] - context), Math.min(a.length, h.a[1] + context)]
      const [b0, b1] = [h.b[0] - (h.a[0] - a0), h.b[1] + (a1 - h.a[1])]
      if (a0 === a1 || b0 === b1) continue // a line added or taken away: anchor it on a line that stays
      const oldLines = a.slice(a0, a1)
      const newLines = b.slice(b0, b1)
      // Leave out the first line's indentation when both sides share it.
      const indent = /^\s*/.exec(oldLines[0] ?? '')[0]
      const strip = newLines.length > 0 && newLines[0].startsWith(indent) ? indent : ''
      const find = oldLines.join('\n').slice(strip.length)
      const replace = newLines.join('\n').slice(strip.length)
      const current = text.split('\n')
      const at = current.slice(0, a0 + shift).join('\n').length + (a0 + shift > 0 ? 1 : 0) + strip.length
      if (find !== '' && once(text, find) && text.indexOf(find) === at) {
        edits.push({ file, find, replace })
        text = text.replace(find, () => replace)
        shift += newLines.length - oldLines.length
        break
      }
      if (a0 === 0 && a1 === a.length) throw new Error(`${file}: no unique find text for a hunk`)
    }
  }
  if (text !== after) throw new Error(`${file}: the derived edits ${JSON.stringify(edits)} do not reproduce the formatted mutant`)
  return edits
}

const load = async (dir) => (await import(`${pathToFileURL(resolve(dir, 'mutations.mjs')).href}?${Date.now()}`)).default

const oldCatalog = await load(oldDir)
const touched = [...new Set(oldCatalog.flatMap((m) => editsOf(m).map((e) => e.file)))]
for (const file of touched)
  if (format(file, readOld(file)) !== readNew(file)) throw new Error(`${file}: the formatted old file is not the new one`)

if (write) {
  const rewritten = []
  for (const m of oldCatalog) {
    const want = expected(m)
    const kept = apply(readNew, editsOf(m))
    if (kept && [...want].every(([file, text]) => kept.get(file) === text)) continue
    let edits
    try {
      edits = [...want].flatMap(([file, text]) => derive(file, readNew(file), text))
    } catch (e) {
      throw new Error(`${m.id}: ${e.message}`)
    }
    rewritten.push({ m, edits })
  }
  writeFileSync(join(newDir, 'mutations.mjs'), rewriteSource(readFileSync(join(newDir, 'mutations.mjs'), 'utf8'), rewritten))
  console.log(`rewrote ${rewritten.length} of ${oldCatalog.length} mutants: ${rewritten.map(({ m }) => m.id).join(', ')}`)
}

// The check.
const newCatalog = await load(newDir)
const problems = []
const oldIds = oldCatalog.map((m) => m.id).join('\n')
const newIds = newCatalog.map((m) => m.id).join('\n')
if (oldIds !== newIds) problems.push('the two catalogs do not list the same mutants in the same order')
const byId = new Map(newCatalog.map((m) => [m.id, m]))
let same = 0
for (const m of oldCatalog) {
  const n = byId.get(m.id)
  if (!n) continue
  const want = expected(m)
  const got = apply(readNew, editsOf(n))
  if (!got) problems.push(`${m.id}: a find text does not occur once in the formatted files`)
  else if (got.size !== want.size || [...want].some(([file, text]) => got.get(file) !== text))
    problems.push(`${m.id}: applied to the formatted files, it does not give the formatted old mutant`)
  else if (JSON.stringify(n.run) !== JSON.stringify(m.run) || n.timeoutMs !== m.timeoutMs || n.note !== m.note)
    problems.push(`${m.id}: its note, command or time limit changed`)
  else same++
}
for (const p of problems) console.log(p)
console.log(`${same} of ${oldCatalog.length} mutants: applied to the formatted files, each gives exactly the formatted old mutant`)
process.exit(problems.length === 0 ? 0 : 1)

/**
 * The formatted catalog's source with each rewritten mutant's find and replace texts swapped for the derived ones. A
 * mutant written `helper(id, note, find, replace)` keeps that form when it has one edit; any other mutant, or one that
 * now needs several edits, is reported, to be rewritten by hand.
 */
function rewriteSource(source, rewritten) {
  const changes = []
  for (const { m, edits } of rewritten) {
    const call = findCall(source, m.id)
    if (!call || edits.length !== 1 || m.edits) {
      console.log(`${m.id}: rewrite it by hand: ${JSON.stringify(edits)}`)
      continue
    }
    changes.push({ start: call.findStart, end: call.replaceEnd, text: `${literal(edits[0].find)}, ${literal(edits[0].replace)}` })
  }
  let out = source
  for (const c of changes.sort((a, b) => b.start - a.start)) out = out.slice(0, c.start) + c.text + out.slice(c.end)
  return out
}

/** In `helper('<id>', note, find, replace)`, where the find argument starts and the replace argument ends. */
function findCall(source, id) {
  const head = new RegExp(`\\b(\\w+)\\(\\s*${JSON.stringify(id).replaceAll('"', "'").replace(/[.*+?^${}()|[\]\\]/g, '\\$&')},`, 'g')
  const hits = [...source.matchAll(head)]
  if (hits.length !== 1 || hits[0][1] === 'multi') return undefined // multi() takes a file and a list of pairs
  let i = hits[0].index + hits[0][0].length
  const args = [] // [start, end) of each argument after the id
  let depth = 0
  let start = i
  for (; i < source.length; i++) {
    const c = source[i]
    if (c === "'" || c === '"' || c === '`') i = skipString(source, i)
    else if (c === '(' || c === '[' || c === '{') depth++
    else if (c === ')' || c === ']' || c === '}') {
      if (depth === 0) {
        args.push([start, i])
        break
      }
      depth--
    } else if (c === ',' && depth === 0) {
      args.push([start, i])
      start = i + 1
    }
  }
  const trimmed = args.map(([s, e]) => [s + (/^\s*/.exec(source.slice(s, e))[0].length), e - (/\s*$/.exec(source.slice(s, e))[0].length)])
  const real = trimmed.filter(([s, e]) => e > s) // a trailing comma leaves an empty last argument
  if (real.length !== 3) return undefined // note, find, replace
  return { findStart: real[1][0], replaceEnd: real[2][1] }
}

/** The index of a string literal's closing quote; a template literal's `${...}` holds no quote of the outer kind here. */
function skipString(s, i) {
  const q = s[i]
  for (let j = i + 1; j < s.length; j++) {
    if (s[j] === '\\') j++
    else if (s[j] === q) return j
  }
  throw new Error('unterminated string')
}

/** A JavaScript string literal for `s`, single-quoted unless it holds more single quotes than double. */
function literal(s) {
  const singles = (s.match(/'/g) ?? []).length
  const doubles = (s.match(/"/g) ?? []).length
  const q = singles > doubles ? '"' : "'"
  return (
    q +
    [...s]
      .map((c) => {
        if (c === '\\') return '\\\\'
        if (c === q) return `\\${q}`
        if (c === '\n') return '\\n'
        if (c === '\t') return '\\t'
        if (c === '\r') return '\\r'
        return c
      })
      .join('') +
    q
  )
}
