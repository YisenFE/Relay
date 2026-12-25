// The watchdog of one run of mutator's test command (watchdog.ts): node watchdog.ts start <leader> <owner> starts it
// and returns. Runs only as a process of its own; scripts/test/watchdog.test.ts starts it the way the test command does.
import { watchdog } from '../watchdog.ts'

const [, script = '', ...argv] = process.argv
watchdog(script, argv)
