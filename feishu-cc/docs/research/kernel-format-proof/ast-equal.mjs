// Proves that two versions of some files differ in format only (feishu-cc ticket 42, M3 unit U8).
//
//   node docs/research/kernel-format-proof/ast-equal.mjs <old dir> <new dir> <path relative to both>...
//
// A .ts, .mts, .js or .mjs file is parsed by the repository's own TypeScript 7 (its JavaScript API, through
// typescript/unstable/sync) and compared as a syntax tree without positions: every node's kind, in order, with what a
// node holds that is not a child node (an identifier's name, a literal's value, a unary or type operator, a heritage
// clause's keyword, `import type`, `let`/`const`/`using`, `?.`). Normalized away, since they mean the same program:
// parentheses (the tree's shape already says what groups with what), a literal's spelling (quotes, escapes, numeric
// separators: its value is compared), a property name written as an identifier, a string or a number, and an empty
// statement in a statement list. Comments are compared on their own, as the sequence of their texts with runs of white
// space collapsed. A .json file is compared as its parsed value, key order included, except that a package.json's
// top-level keys may be reordered (oxfmt sorts them; npm reads no order there) while its `exports` must keep theirs.
// Exit 0 when every file is the same in both; otherwise each difference is printed and the exit is 1.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, extname, join, resolve } from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(join(process.cwd(), 'package.json'))
const tsRoot = require.resolve('typescript/package.json').replace(/package\.json$/, '')
const { API } = await import(join(tsRoot, 'dist/api/sync/api.js'))
const { SyntaxKind, NodeFlags } = await import(join(tsRoot, 'dist/ast/index.js'))

const [oldDir, newDir, ...paths] = process.argv.slice(2)
if (!oldDir || !newDir || paths.length === 0) {
  console.error('usage: ast-equal.mjs <old dir> <new dir> <path>...')
  process.exit(2)
}

const SCRIPT = new Set(['.ts', '.mts', '.cts', '.js', '.mjs', '.cjs'])
const KEPT_FLAGS = NodeFlags.Let | NodeFlags.Const | NodeFlags.Using | NodeFlags.OptionalChain
const LITERAL = new Set([
  SyntaxKind.StringLiteral,
  SyntaxKind.NoSubstitutionTemplateLiteral,
  SyntaxKind.TemplateHead,
  SyntaxKind.TemplateMiddle,
  SyntaxKind.TemplateTail,
  SyntaxKind.RegularExpressionLiteral,
])
const NAMED = new Set([
  SyntaxKind.PropertyAssignment,
  SyntaxKind.PropertySignature,
  SyntaxKind.PropertyDeclaration,
  SyntaxKind.MethodDeclaration,
  SyntaxKind.MethodSignature,
  SyntaxKind.GetAccessor,
  SyntaxKind.SetAccessor,
  SyntaxKind.EnumMember,
])
const LISTS = new Set([SyntaxKind.SourceFile, SyntaxKind.Block, SyntaxKind.ModuleBlock, SyntaxKind.CaseClause, SyntaxKind.DefaultClause])
const UNWRAPPED = new Set([SyntaxKind.ParenthesizedExpression, SyntaxKind.ParenthesizedType])

const kindName = (k) => SyntaxKind[k]
/** A JSON value with every object's keys in sorted order. */
const sorted = (v) =>
  Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v
const lineOf = (text, pos) => text.slice(0, pos).split('\n').length

/** The tree as a list of entries `depth kind detail`, with the line each starts on (for the report only). */
function flatten(sf) {
  const text = sf.text
  const out = []
  const visit = (n, depth, asName) => {
    if (UNWRAPPED.has(n.kind)) {
      n.forEachChild((c) => { visit(c, depth, false) })
      return
    }
    let kind = kindName(n.kind)
    let detail = ''
    if (asName && (n.kind === SyntaxKind.Identifier || n.kind === SyntaxKind.StringLiteral || n.kind === SyntaxKind.NumericLiteral)) {
      kind = 'PropertyName'
      detail = JSON.stringify(n.kind === SyntaxKind.NumericLiteral ? String(Number(n.text.replaceAll('_', ''))) : n.text)
    } else if (n.kind === SyntaxKind.Identifier || n.kind === SyntaxKind.PrivateIdentifier) detail = n.text
    else if (n.kind === SyntaxKind.NumericLiteral) detail = String(Number(n.text.replaceAll('_', '')))
    else if (n.kind === SyntaxKind.BigIntLiteral) detail = n.text.replaceAll('_', '')
    else if (LITERAL.has(n.kind)) detail = JSON.stringify(n.text)
    else if (n.kind === SyntaxKind.PrefixUnaryExpression || n.kind === SyntaxKind.PostfixUnaryExpression || n.kind === SyntaxKind.TypeOperator)
      detail = kindName(n.operator)
    else if (n.kind === SyntaxKind.HeritageClause) detail = kindName(n.token)
    else if (n.kind === SyntaxKind.MetaProperty) detail = kindName(n.keywordToken)
    else if (n.kind === SyntaxKind.ExportAssignment) detail = n.isExportEquals ? 'export =' : 'export default'
    if (
      n.kind === SyntaxKind.ImportClause ||
      n.kind === SyntaxKind.ImportSpecifier ||
      n.kind === SyntaxKind.ExportDeclaration ||
      n.kind === SyntaxKind.ExportSpecifier ||
      n.kind === SyntaxKind.ImportEqualsDeclaration
    )
      detail += n.isTypeOnly ? ' type-only' : ''
    const flags = n.flags & KEPT_FLAGS
    if (flags) detail += ` flags=${flags}`
    out.push({ entry: `${depth} ${kind} ${detail}`.trimEnd(), line: lineOf(text, skipToToken(text, n.pos)) })
    const nameAt = NAMED.has(n.kind) && n.name ? `${n.name.pos}:${n.name.end}` : undefined
    n.forEachChild((c) => {
      if (LISTS.has(n.kind) && c.kind === SyntaxKind.EmptyStatement) return
      if (n.kind === SyntaxKind.ClassDeclaration || n.kind === SyntaxKind.ClassExpression)
        if (c.kind === SyntaxKind.SemicolonClassElement) return
      visit(c, depth + 1, nameAt === `${c.pos}:${c.end}`)
    })
  }
  visit(sf, 0, false)
  return out
}

/** Every comment's text, white space collapsed, in order. String, template and regular expression literals are masked first. */
function comments(sf) {
  const text = sf.text
  const masked = [...text]
  const mask = (n) => {
    if (LITERAL.has(n.kind)) {
      const start = skipToToken(text, n.pos)
      for (let i = start; i < n.end; i++) if (masked[i] !== '\n') masked[i] = ' '
    }
    n.forEachChild(mask)
  }
  mask(sf)
  const s = masked.join('')
  const found = []
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '/' && s[i + 1] === '/') {
      const end = s.indexOf('\n', i) === -1 ? s.length : s.indexOf('\n', i)
      found.push(text.slice(i, end))
      i = end
    } else if (s[i] === '/' && s[i + 1] === '*') {
      const end = s.indexOf('*/', i + 2) + 2
      found.push(text.slice(i, end))
      i = end - 1
    }
  }
  return found.map((c) => c.replace(/\s+/g, ' ').trim())
}

/** The start of the token at `pos`: past white space and comments. */
function skipToToken(text, pos) {
  let i = pos
  for (;;) {
    while (i < text.length && /\s/.test(text[i])) i++
    if (text.startsWith('//', i)) i = text.indexOf('\n', i) === -1 ? text.length : text.indexOf('\n', i)
    else if (text.startsWith('/*', i)) i = text.indexOf('*/', i + 2) + 2
    else return i
  }
}

function firstDifference(a, b) {
  const n = Math.min(a.length, b.length)
  for (let i = 0; i < n; i++) if (a[i].entry !== b[i].entry) return i
  return a.length === b.length ? -1 : n
}

const scripts = paths.filter((p) => SCRIPT.has(extname(p)))
const others = paths.filter((p) => !SCRIPT.has(extname(p)))
let different = 0

for (const p of others) {
  if (extname(p) !== '.json') {
    console.log(`${p}: not a script or JSON file, not compared`)
    different++
    continue
  }
  const [va, vb] = [oldDir, newDir].map((dir) => JSON.parse(readFileSync(join(dir, p), 'utf8')))
  // oxfmt sorts the top-level keys of a package.json, whose order npm does not read; the order of `exports` it does.
  const manifest = basename(p) === 'package.json'
  const same = manifest
    ? JSON.stringify(sorted(va)) === JSON.stringify(sorted(vb)) && JSON.stringify(va.exports) === JSON.stringify(vb.exports)
    : JSON.stringify(va) === JSON.stringify(vb)
  if (same) console.log(`${p}: same value${manifest ? ' (keys sorted), same exports in the same order' : ''}`)
  else {
    console.log(`${p}: DIFFERENT value`)
    different++
  }
}

if (scripts.length > 0) {
  const project = mkdtempSync(join(tmpdir(), 'ast-equal-'))
  const files = scripts.flatMap((p) => [resolve(oldDir, p), resolve(newDir, p)])
  writeFileSync(
    join(project, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: { allowJs: true, noEmit: true, noLib: true, noResolve: true, types: [], target: 'esnext', module: 'nodenext' },
      files,
    }),
  )
  const api = new API({ cwd: project })
  try {
    const program = api.updateSnapshot({ openProject: join(project, 'tsconfig.json') }).getProjects()[0].program
    for (const p of scripts) {
      const [fa, fb] = [resolve(oldDir, p), resolve(newDir, p)]
      const [sa, sb] = [fa, fb].map((f) => program.getSourceFile(f))
      const syntax = [fa, fb].flatMap((f) => program.getSyntacticDiagnostics(f))
      if (syntax.length > 0) {
        console.log(`${p}: ${syntax.length} syntax error(s), not compared`)
        different++
        continue
      }
      const [ta, tb] = [flatten(sa), flatten(sb)]
      const at = firstDifference(ta, tb)
      const [ca, cb] = [comments(sa), comments(sb)]
      const cat = firstDifference(ca.map((entry) => ({ entry })), cb.map((entry) => ({ entry })))
      if (at === -1 && cat === -1) {
        console.log(`${p}: same tree (${ta.length} nodes), same comments (${ca.length})`)
        continue
      }
      different++
      if (at !== -1)
        console.log(
          `${p}: DIFFERENT tree at node ${at}: old line ${ta[at]?.line ?? 'end'} "${ta[at]?.entry ?? '(none)'}", new line ${tb[at]?.line ?? 'end'} "${tb[at]?.entry ?? '(none)'}"`,
        )
      if (cat !== -1) console.log(`${p}: DIFFERENT comment ${cat}: old "${ca[cat] ?? '(none)'}", new "${cb[cat] ?? '(none)'}"`)
    }
  } finally {
    api.close()
    rmSync(project, { recursive: true, force: true })
  }
}

console.log(different === 0 ? `all ${paths.length} file(s) the same` : `${different} of ${paths.length} file(s) differ`)
process.exit(different === 0 ? 0 : 1)
