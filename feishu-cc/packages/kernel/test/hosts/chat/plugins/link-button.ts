import { chat } from '../host.ts'
import { render } from './card-api.ts'

/** Adds a button to every card. Knows only the card contract, not the card implementation. */
export const linkButton = (o: { onSetup?: () => void } = {}) =>
  chat.plugin({
    name: 'link-button',
    version: '1.0.0',
    setup() {
      o.onSetup?.()
    },
    taps: (tap) => [
      tap(render, (c) => ({
        ...c,
        buttons: [...c.buttons, { label: 'Open', url: `https://example.test/${encodeURIComponent(c.title)}` }],
      })),
    ],
  })
