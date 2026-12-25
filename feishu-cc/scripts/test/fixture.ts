// Reads what the real quality tools wrote for scripts/fixtures/sample (scripts/fixtures/regenerate.sh).
import { readFileSync } from 'node:fs'
import { parseEdn, type Edn } from '../src/edn.ts'

export function fixtureText(name: string): string {
  return readFileSync(new URL(`../fixtures/out/${name}`, import.meta.url), 'utf8')
}

export function fixtureEdn(name: string): Edn {
  return parseEdn(fixtureText(name))
}
