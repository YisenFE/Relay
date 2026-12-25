// A fixture that provides a service whose `now` throws at once and whose `later` throws from a timer it sets: plugin B
// of spec §5.2's "认人", which caller (plugin A) calls.

import { provide, service } from '@excitedjs/dreamux-kernel'
import { type FactoryInput, host, type PluginModule } from '../../../../src/host/contract.ts'

export const NOW = 'callee throws at once'
export const LATER = 'callee throws from its own timer'

export interface Callee {
  now(): void
  later(ms: number): void
}

export const callee = service<Callee>('callee/svc', { now: true, later: true })

export const DIRECT = 'callee throws when its function is called straight'

function now(): void {
  throw new Error(NOW)
}

/** A function of callee's module that caller imports and calls itself, not through the service. */
export function crash(): never {
  throw new Error(DIRECT)
}

function createCallee({ clock }: FactoryInput<never>) {
  const later = (ms: number): void => {
    clock.setTimeout(() => {
      throw new Error(LATER)
    }, ms)
  }
  return host.plugin({ name: 'callee', version: '1.0.0', provides: [provide(callee, { now, later })] })
}

export const plugin: PluginModule<never> = { sections: [], factory: createCallee }
