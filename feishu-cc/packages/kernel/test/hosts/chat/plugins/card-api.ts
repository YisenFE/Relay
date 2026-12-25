import { hook } from '@excitedjs/dreamux-kernel'
import type { Msg } from '../host.ts'

export interface Card {
  title: string
  body: string
  buttons: { label: string; url: string }[]
}
/** Published by the card plugin: every plugin may refine a card before it is sent. */
export const render = hook.waterfall<Card, [msg: Msg]>('card/render')
