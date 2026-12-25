// What mutator's test command runs after a failed run of the tests (after-failure.ts): node after-failure.ts
// <first|again> <status> <record> <notes> prints the run's first failure, and exits 0 to have the tests run once more.
// Runs only as a process of its own; scripts/test/e2e.test.ts runs it, and test/after-failure.test.ts tests the logic.
import { afterFailure, nodeHost, parseOrder } from '../after-failure.ts'

process.exitCode = afterFailure(parseOrder(process.argv.slice(2)), nodeHost(process.cwd()))
