// P7: a host onError that throws. Runtime.release -> bounded() calls this.onError inside its catch; nothing guards it,
// and Runtime.retire ends with `void job.finally(...)`. Expect: an unhandled rejection takes the process down.
import { createKernel, defineHost } from '/private/tmp/claude-501/s/647837354025/scratchpad/kernel-eval/packages/kernel/src/index.ts'

const host = defineHost({})
let reports = 0
const k = createKernel(host, {
  onError: (e) => { reports++; throw new Error(`log sink is down (while reporting ${e.code})`) },
})
await k.use(host.plugin({ name: 'p', version: '1.0.0', setup: () => ({ dispose() { throw new Error('dispose failed') } }) }))
await k.disable('p')
console.log('disable() resolved; waiting for the background retirement')
await new Promise((r) => setTimeout(r, 100))
console.log(`still alive after 100 ms; onError called ${reports} time(s)`)
