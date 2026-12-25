// What the plugin keeps of the card a message has now (spec §4.4 "在哪里提示"): the core forgets a notice's card at every
// change of state, and a card left with buttons that no longer do anything must be closed, after a restart too. One
// entry a message, in the plugin's store, until its card is closed or the core has deleted the message.

import type { Inbound, InboundState, Store } from '../../host/contract.ts'

/** The card a message has: under it while it waits, or its notice. */
export interface Shown {
  readonly cardId: string
  /** The state and attempt of the message it was made for. */
  readonly state: InboundState
  readonly attempt: number
  /** What a waiting card says; null on a notice. */
  readonly line: string | null
  /** The mark on the message; null for none. */
  readonly reactionId: string | null
}

const PREFIX = 'card:'

/** The cards of the messages, by key. */
export class ShownCards {
  private readonly store: Store

  constructor(store: Store) {
    this.store = store
  }

  get(key: string): Shown | undefined {
    const value = this.store.get(`${PREFIX}${key}`)
    return isShown(value) ? value : undefined
  }

  set(key: string, shown: Shown): void {
    this.store.set(`${PREFIX}${key}`, { ...shown })
  }

  delete(key: string): void {
    this.store.delete(`${PREFIX}${key}`)
  }

  /** The keys of the messages that have one. */
  keys(): readonly string[] {
    return this.store.list().flatMap(({ key }) => (key.startsWith(PREFIX) ? [key.slice(PREFIX.length)] : []))
  }
}

/** Whether a stored value is a card as this version writes it. */
function isShown(value: unknown): value is Shown {
  return typeof value === 'object' && value !== null && 'cardId' in value && 'line' in value && 'attempt' in value
}

/** Whether `shown` is still the card for `row` as it stands: any waiting card while it waits, a notice of this state. */
export function stands(shown: Shown, row: Inbound): boolean {
  if (shown.line !== null) return row.state === 'queued' || row.state === 'sent'
  return shown.state === row.state && shown.attempt === row.attempt
}
