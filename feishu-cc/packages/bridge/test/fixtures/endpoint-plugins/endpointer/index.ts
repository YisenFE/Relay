// The session endpoints' fixture (test/endpoint.test.ts): it taps `local.endpoint` as M6's adapter will, with a template
// for each way a handler can answer. Each answer names the object that gave it (how many objects of the plugin were
// activated, so 2 after an upgrade) and what the handler got. Every call is noted in `calls`, in the order the handlers
// were entered, and `holding` counts the polls held now, for a test to wait on.

import type { EndpointRequest, FactoryInput, Json, PluginModule } from '../../../../src/host/contract.ts'
import { host } from '../../../../src/host/contract.ts'
import { counted } from '../../setups.ts'

/** How long `/slow` waits before it answers, in real time: past the kernel's default drain (5000 ms). */
export const SLOW_MS = 5300

/** What the handlers were called with, in order: the template and the body's JSON. */
export const calls: { template: string; body: string }[] = []

/** How many polls are held now. */
export const holding = { count: 0 }

/** Resolves once `release` is aborted, at once when it is already. */
function released(release: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (release.aborted) resolve()
    else
      release.addEventListener(
        'abort',
        () => {
          resolve()
        },
        { once: true },
      )
  })
}

/** Whether the body asks the poll to be held until the release signal: `{ "wait": true }`. */
function waits(body: unknown): boolean {
  return typeof body === 'object' && body !== null && Reflect.get(body, 'wait') === true
}

/** What every answer carries: which object answered, with which parameters, for which body. */
function answer(object: number, request: EndpointRequest): Record<string, Json> {
  return { object, params: request.params, body: JSON.stringify(request.body) }
}

function note(template: string, request: EndpointRequest): void {
  calls.push({ template, body: JSON.stringify(request.body) })
}

function createEndpointer({ store }: FactoryInput<'claude'>) {
  let object = 0
  return host.plugin({
    name: 'endpointer',
    version: '1.0.0',
    'local.endpoint': {
      '/sessions/{id}/poll': async (request, release) => {
        note('/sessions/{id}/poll', request)
        const own = object
        if (!waits(request.body)) return { ...answer(own, request), released: false }
        holding.count += 1
        await released(release)
        holding.count -= 1
        return { ...answer(own, request), released: true }
      },
      '/sessions/{id}/commands/{cmd}/start': (request) => {
        note('/sessions/{id}/commands/{cmd}/start', request)
        return answer(object, request)
      },
      '/order': (request) => {
        note('/order', request)
        return { object }
      },
      '/size': (request) => {
        note('/size', request)
        return { length: typeof request.body === 'string' ? request.body.length : -1 }
      },
      '/empty': (request) => {
        note('/empty', request)
        return null
      },
      '/throws': (request) => {
        note('/throws', request)
        throw new Error('the endpointer throws')
      },
      '/cycle': (request) => {
        note('/cycle', request)
        const cyclic: Record<string, Json> = {}
        cyclic['self'] = cyclic
        return cyclic
      },
      '/slow': async (request) => {
        note('/slow', request)
        await new Promise((resolve) => setTimeout(resolve, SLOW_MS))
        return { slept: SLOW_MS }
      },
    },
    setup() {
      object = counted(store)
    },
  })
}

export const plugin: PluginModule<'claude'> = { sections: ['claude'], factory: createEndpointer }
