// A stand-in for the `feishu` plugin in the pairing tests (test/fixtures/pair-feishu.ts): named `feishu` and reading
// its section, as the real one; each setup reports what the test set, or fails with the error set; or its factory throws; and it
// throws from a timer of its own when the test says so. Told to, it taps power.event, which no plugin here publishes, without
// declaring it optional as the real one does: it is degraded then, running with something it would use missing. Its
// dispose() waits for what the test set, if anything.

import type { Fragment, PluginCtx } from '@excitedjs/dreamux-kernel'
import { type FactoryInput, host, type PluginModule } from '../../../../src/host/contract.ts'
import { powerEvent } from '../../../../src/plugins/power/contract.ts'
import { BROKE, pairFeishu } from '../../pair-feishu.ts'

function setup(): Fragment<typeof host.members, PluginCtx<[], [], []>> {
  if (pairFeishu.fails !== undefined) throw new Error(pairFeishu.fails)
  const { report } = pairFeishu
  if (report !== undefined) pairFeishu.tell?.(report)
  return pairFeishu.degraded ? { taps: (tap) => [tap(powerEvent, ignore)], dispose } : { dispose }
}

/** What its dispose() does: waits for what the test set, if anything. */
async function dispose(): Promise<void> {
  await pairFeishu.disposing
}

/** What its tap on power.event does: nothing. */
function ignore(): undefined {
  return undefined
}

function createStandIn({ report, clock }: FactoryInput<'feishu'>) {
  if (pairFeishu.unbuildable) throw new Error('the stand-in cannot be built')
  pairFeishu.tell = report
  pairFeishu.breaker = () => {
    clock.setTimeout(() => {
      throw new Error(BROKE)
    }, 0)
  }
  return host.plugin({ name: 'feishu', version: '1.0.0', setup })
}

export const plugin: PluginModule<'feishu'> = { sections: ['feishu'], factory: createStandIn }
