// The resolve hook of mutator's test command: node --import=<this file> (gate-config.ts, mutatorCommand). Runs only
// inside that command; scripts/test/e2e.test.ts runs it.
import { realpathSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { realDependency } from '../real-dependencies.ts'

registerHooks({
  resolve(specifier, context, nextResolve) {
    const resolved = nextResolve(specifier, context)
    return { ...resolved, url: realDependency(resolved.url, realpathSync) }
  },
})
