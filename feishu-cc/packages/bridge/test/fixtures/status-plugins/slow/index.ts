// A fixture whose session scope handler of session.update waits, on the bridge's clock, as many milliseconds as the
// update's content says, or until its call is aborted: an update of 20 000 runs past the dispatch queue's limit.

import { type FactoryInput, host, type PluginModule, type SessionUpdate } from '../../../../src/host/contract.ts'

function createSlow({ clock }: FactoryInput<never>) {
  async function handle(update: SessionUpdate, signal: AbortSignal): Promise<void> {
    if (typeof update.content !== 'number') return
    const ms = update.content
    await new Promise<void>((resolve) => {
      const cancel = clock.setTimeout(resolve, ms)
      signal.addEventListener(
        'abort',
        () => {
          cancel()
          resolve()
        },
        { once: true },
      )
    })
  }
  return host.plugin({
    name: 'slow',
    version: '1.0.0',
    session() {
      return { 'session.update': async (_session, update, ctx) => handle(update, ctx.signal) }
    },
  })
}

export const plugin: PluginModule<never> = { sections: [], factory: createSlow }
