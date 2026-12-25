// A plugin with a card button's handler and a menu item's (test/fixtures/buttons.ts): it taps card.action for BUTTON and
// menu.click for MENU_KEY, records each click it is handed, and answers as the test says. In a plugin root of its own,
// so that only the tests of clicks have it.

import { type CardAction, host, type MenuClick, type PluginModule } from '../../../../src/host/contract.ts'
import { type Answering, BUTTON, buttons, MENU_KEY } from '../../buttons.ts'

function clicked(action: CardAction): Answering {
  buttons.clicks.push(action)
  return buttons.card(action)
}

function menuClicked(click: MenuClick): string {
  buttons.menus.push(click)
  buttons.menu(click)
  return 'done'
}

function createButtons() {
  return host.plugin({
    name: 'buttons',
    version: '1.0.0',
    'card.action': { [BUTTON]: clicked },
    'menu.click': { [MENU_KEY]: menuClicked },
  })
}

export const plugin: PluginModule<never> = { sections: [], factory: createButtons }
