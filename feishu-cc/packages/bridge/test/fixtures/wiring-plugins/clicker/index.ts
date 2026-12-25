// A fixture that taps `card.action`: the action `ok` answers CLICKED, a toast and a card; the action `boom` throws.

import { type CardAnswer, host, type PluginModule } from '../../../../src/host/contract.ts'

/** What the action `ok` answers: the test finds this very object at the caller of `inbound.click`. */
export const CLICKED: CardAnswer = {
  toast: { kind: 'success', text: 'taken over' },
  card: { schema: '2.0', body: { elements: [{ tag: 'markdown', content: 'taken over' }] } },
}

function clicked(): CardAnswer {
  return CLICKED
}

function boom(): never {
  throw new Error('the click handler broke')
}

function createClicker() {
  return host.plugin({ name: 'clicker', version: '1.0.0', 'card.action': { ok: clicked, boom } })
}

export const plugin: PluginModule<never> = { sections: [], factory: createClicker }
