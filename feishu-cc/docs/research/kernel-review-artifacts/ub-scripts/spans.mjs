// Function spans of the kernel sources, named like crapper: top-level functions and arrow consts by name, class members
// as Class.member, nested arrows/functions inside a member stay with the member. Prints JSON {file, name, start, end}.
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
const require = createRequire('/private/tmp/claude-501/s/647837354025/scratchpad/ub-review/kernel-ws/package.json')
const ts = require('typescript')
const dir = process.argv[2]
for (const file of ['src/api.ts', 'src/order.ts', 'src/runtime.ts']) {
  const text = readFileSync(`${dir}/${file}`, 'utf8')
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  const line = (pos) => sf.getLineAndCharacterOfPosition(pos).line + 1
  const out = (name, node) => console.log(JSON.stringify({ file, name, start: line(node.getStart()), end: line(node.end) }))
  for (const st of sf.statements) {
    if (ts.isFunctionDeclaration(st) && st.name) out(st.name.text, st)
    else if (ts.isVariableStatement(st)) for (const d of st.declarationList.declarations) {
      if (d.initializer && (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer) || ts.isObjectLiteralExpression(d.initializer) || ts.isAsExpression(d.initializer) || ts.isCallExpression(d.initializer))) out(d.name.getText(), d)
    } else if (ts.isClassDeclaration(st) && st.name) for (const m of st.members) {
      const n = m.name ? m.name.getText() : (ts.isConstructorDeclaration(m) ? 'constructor' : '?')
      if (ts.isMethodDeclaration(m) || ts.isConstructorDeclaration(m) || ts.isGetAccessor(m)) out(`${st.name.text}.${n}`, m)
      else if (ts.isPropertyDeclaration(m) && m.initializer && (ts.isArrowFunction(m.initializer))) out(`${st.name.text}.${n}`, m)
    }
  }
}
