// What the buttons fixture (test/fixtures/feishu-click-plugins/buttons/) shares with the tests: the card clicks its
// card.action handler of BUTTON was handed and the menu clicks its menu.click handler of MENU_KEY was, in order, and what
// each does with one, which the test sets. One per test file, as a module is; each world resets it.

import type { CardAction, CardAnswer, MenuClick } from '../../src/host/contract.ts'

/** The action the fixture's card.action handler taps. */
export const BUTTON = 'x'

/** The event key the fixture's menu.click handler taps. */
export const MENU_KEY = 'new_session'

/** What the fixture's card.action handler gives back: a CardAnswer, undefined, or a promise of one. */
export type Answering = CardAnswer | undefined | Promise<CardAnswer | undefined>

export class Buttons {
  /** The clicks card.action handed the fixture, in order. */
  readonly clicks: CardAction[] = []
  /** The clicks menu.click handed the fixture, in order. */
  readonly menus: MenuClick[] = []
  /** What the card.action handler gives back for a click, or throws; `{}` unless the test says otherwise. */
  card: (action: CardAction) => Answering = nothing
  /** Run as the menu.click handler is called, before it answers. */
  menu: (click: MenuClick) => void = ignore

  /** Forgets the clicks, and answers as at first. */
  reset(): void {
    this.clicks.length = 0
    this.menus.length = 0
    this.card = nothing
    this.menu = ignore
  }
}

function nothing(): CardAnswer {
  return {}
}

function ignore(): undefined {
  return undefined
}

export const buttons = new Buttons()
