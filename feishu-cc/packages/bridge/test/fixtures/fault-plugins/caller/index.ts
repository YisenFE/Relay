// A fixture that calls callee's service and catches nothing (plugin A of spec §5.2's "认人"): `caller-now` calls its
// `now` from a timer of caller's own, `caller-later` calls its `later`, which throws later from callee's timer, and
// `caller-direct` calls a function of callee's module straight from a timer of caller's own. It waits, inactive, while
// callee is off.

import { type FactoryInput, host, type PluginModule } from '../../../../src/host/contract.ts'
import { breakers } from '../../faults.ts'
import { callee, crash } from '../callee/index.ts'

function createCaller({ clock }: FactoryInput<never>) {
  return host.plugin({
    name: 'caller',
    version: '1.0.0',
    deps: [callee],
    setup(ctx) {
      const other = ctx.use(callee)
      breakers.set('caller-now', (ms) => {
        clock.setTimeout(() => {
          other.now()
        }, ms)
      })
      breakers.set('caller-later', (ms) => {
        other.later(ms)
      })
      breakers.set('caller-direct', (ms) => {
        clock.setTimeout(() => {
          crash()
        }, ms)
      })
    },
  })
}

export const plugin: PluginModule<never> = { sections: [], factory: createCaller }
