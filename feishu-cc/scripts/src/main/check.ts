// npm run check. Runs only as a process of its own; scripts/test/e2e.test.ts covers it.
import * as os from 'node:os'
import { fileURLToPath } from 'node:url'
import { BUDGET_VARIABLE, lowerPriority } from '../budget.ts'
import { runCheck } from '../check.ts'
import { nodeEffects } from '../effects.ts'

const root = fileURLToPath(new URL('../../..', import.meta.url))
lowerPriority(os, console.log) // before anything starts: every process of the gate inherits it
const machine = { processes: process.env[BUDGET_VARIABLE], cores: os.availableParallelism() }
process.exitCode = runCheck(process.argv.slice(2), root, nodeEffects, () => performance.now(), undefined, machine)
