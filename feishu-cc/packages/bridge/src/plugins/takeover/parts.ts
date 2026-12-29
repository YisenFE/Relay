// What the parts of one generation of the `takeover` plugin share.

import type { PluginCtx } from '@excitedjs/dreamux-kernel'
import {
  bindings,
  type Clock,
  inbound,
  type Json,
  type PluginLog,
  sessions,
  type Store,
  sync,
  takeover,
  transaction,
} from '../../host/contract.ts'
import { feishu, feishuConnection } from '../feishu/contract.ts'
import type { Marker } from './mark.ts'

/** The services the plugin calls. */
export const DEPS = [transaction, sessions, bindings, takeover, inbound, sync, feishu] as const

/** The hook of the `feishu` plugin it taps: what could not be sent while Feishu was away is made up for once it is back. */
export const OPTIONAL = [feishuConnection] as const

export type TakeoverCtx = PluginCtx<readonly [], typeof DEPS, typeof OPTIONAL>

/** Whether Feishu is connected, as the plugin last heard. */
export interface Link {
  up: boolean
}

export interface Parts {
  readonly ctx: TakeoverCtx
  readonly store: Store
  readonly clock: Clock
  readonly log: PluginLog
  /** The person of the main chat; undefined before pairing. */
  readonly user: string | undefined
  /** Handed on from generation to generation, and new with each bridge, whose connection starts down. */
  readonly link: Link
  /** `takeover.default_new`. */
  readonly defaultNew: boolean
  /** Marks a topic in Feishu, as the person. */
  readonly marker: Marker
}

/** Runs `work` without anyone waiting for it: what it throws is logged as `event`. */
export function background(parts: Parts, event: string, work: () => Promise<unknown>): void {
  work().catch((error: unknown) => {
    parts.log.write('warn', event, { error })
  })
}

/** The string at `name` of `value`, a button's value or an update's content; empty when there is none. */
export function textAt(value: Json, name: string): string {
  const found = fieldsOf(value)[name]
  return typeof found === 'string' ? found : ''
}

function fieldsOf(value: Json): Readonly<Record<string, Json>> {
  if (typeof value !== 'object' || value === null) return {}
  return value as Readonly<Record<string, Json>>
}
