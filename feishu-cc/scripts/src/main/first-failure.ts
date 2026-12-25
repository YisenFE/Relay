// The preload of mutator's test command that ends a run at its first failed test (first-failure.ts): node
// --import=<this file> (gate-config.ts, mutatorCommand). Runs only inside that command; scripts/test/e2e.test.ts runs
// it, and test/first-failure.test.ts tests the logic it applies.
import { writeFileSync } from 'node:fs'
import { afterEach } from 'node:test'
import { isMainThread } from 'node:worker_threads'
import { endRunAtFailure } from '../first-failure.ts'

endRunAtFailure({
  env: process.env,
  ppid: process.ppid,
  mainThread: isMainThread,
  argv: process.argv,
  cwd: process.cwd(),
  afterEachTest: (listener) => {
    afterEach((t) => {
      listener(t)
    })
  },
  onExit: (listener) => process.on('exit', listener),
  record: (path, text) => {
    writeFileSync(path, text, { flag: 'wx' })
  },
  terminate: (pid) => process.kill(pid, 'SIGTERM'),
})
