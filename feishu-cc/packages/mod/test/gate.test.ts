// quality/gate.json type-checks the mod against the local Claude Code's declarations only while the file it names is
// on disk, and skips that project otherwise. A path written wrong there would skip it for good, silently: this holds
// the path to the one npm run types writes, and the project to the place it reads them from.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { API, DECLARATIONS } from '../dev/types.ts'

const MOD = join(import.meta.dirname, '..')

interface Needing {
  readonly project: string
  readonly needs: string
}

function needing(typecheck: unknown): Needing[] {
  const items: unknown[] = Array.isArray(typecheck) ? typecheck : [typecheck]
  return items.filter((t): t is Needing => typeof t === 'object' && t !== null && 'needs' in t)
}

test('the type-check that waits for the local declarations waits for the file npm run types writes, and its project reads them from where that writes them', () => {
  const gate = JSON.parse(readFileSync(join(MOD, 'quality', 'gate.json'), 'utf8')) as { typecheck?: unknown }
  const [only, ...more] = needing(gate.typecheck)
  assert.ok(only !== undefined && more.length === 0, 'quality/gate.json has one typecheck project that needs a file')
  assert.equal(only.needs, API)
  assert.ok(existsSync(join(MOD, only.project)), `${only.project} does not exist`)
  // tsconfig allows comments; this one has them only on lines of their own.
  const tsconfig = readFileSync(join(MOD, only.project), 'utf8').replace(/^\s*\/\/.*$/gm, '')
  const { compilerOptions } = JSON.parse(tsconfig) as { compilerOptions: { typeRoots: string[]; types: string[] } }
  // tsc finds the types entry claude-code at <typeRoot>/claude-code/index.d.ts, the file API names.
  assert.ok(
    compilerOptions.typeRoots.map((root) => join(root)).includes(DECLARATIONS),
    `no typeRoot is ${DECLARATIONS}`,
  )
  assert.ok(compilerOptions.types.includes('claude-code'), 'the project does not load the claude-code types')
  assert.equal(join(DECLARATIONS, 'claude-code', 'index.d.ts'), API)
})
