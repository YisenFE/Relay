// A fixture with a session scope handler: each build counts itself in `builds:<session>`, and its fragment taps
// session.update. The handler notes `<object>:<session>:<uuid>:start` in its store's `heard` list; when the update's
// content is a number it waits that long on the fake clock, or until its signal aborts, and notes `:end` or `:aborted`;
// an abort also keeps the code and scope of the signal's reason in `reason:<session>`.
// `<object>` counts the objects the factory built, so a test sees which version handled an event.
// The scope of the session SLOW_SESSION builds until the fake clock reaches SLOW_BUILD_MS, or its signal aborts.

import { KernelError } from '@excitedjs/dreamux-kernel'
import { type FactoryInput, host, type PluginModule, type SessionUpdate } from '../../../../src/host/contract.ts'
import { counted } from '../../setups.ts'
import { append } from '../../heard.ts'

export const SLOW_SESSION = 'slow-build'

export const SLOW_BUILD_MS = 30_000

function createSessioner({ store, clock }: FactoryInput<'security'>) {
  let object = 0
  async function handle(session: string, update: SessionUpdate, signal: AbortSignal): Promise<void> {
    const at = `${String(object)}:${session}:${update.uuid}`
    append(store, 'heard', JSON.stringify(`${at}:start`))
    if (typeof update.content !== 'number') return
    const ms = update.content
    const ended = await new Promise<string>((resolve) => {
      const cancel = clock.setTimeout(() => {
        resolve('end')
      }, ms)
      signal.addEventListener(
        'abort',
        () => {
          cancel()
          const reason: unknown = signal.reason
          if (reason instanceof KernelError)
            store.set(`reason:${session}`, { code: reason.code, scope: reason.scope ?? null })
          resolve('aborted')
        },
        { once: true },
      )
    })
    append(store, 'heard', JSON.stringify(`${at}:${ended}`))
  }
  function built(signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      const cancel = clock.setTimeout(resolve, SLOW_BUILD_MS)
      signal.addEventListener(
        'abort',
        () => {
          cancel()
          reject(new Error('the slow build was aborted'))
        },
        { once: true },
      )
    })
  }
  return host.plugin({
    name: 'sessioner',
    version: '1.0.0',
    setup() {
      object = counted(store)
    },
    async session({ id }, ctx) {
      const key = `builds:${id}`
      const before = store.get(key)
      store.set(key, typeof before === 'number' ? before + 1 : 1)
      if (id === SLOW_SESSION) await built(ctx.signal)
      return {
        'session.update': async (session, update, call) => handle(session, update, call.signal),
      }
    },
  })
}

export const plugin: PluginModule<'security'> = { sections: ['security'], factory: createSessioner }
