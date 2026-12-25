// The `power` plugin's contract (spec §3.1, §5.4, §13.6): power.event, the hook the plugin publishes, and what it tells.
// The `feishu` and `catchup` plugins tap the hook (spec §8.1, §13.2), and the tests publish it from a fixture named
// `power`, all importing it from here: one definition, so that they never disagree on its kind. The plugin tells only
// clockJumped so far: the other events wait for the helper that hears the system's own notices (spec §13.6).

import { hook } from '@excitedjs/dreamux-kernel'

/** How the computer woke (spec §2 "完整唤醒 / 后台短暂唤醒"): full, a wake the user notices; dark, Power Nap's DarkWake. */
export type Wake = 'full' | 'dark'

/** Where the computer's power comes from (spec §13.6): the power adapter, or the battery. */
export type PowerSource = 'ac' | 'battery'

/**
 * What the computer's power did (spec §5.4 `power.event`, §13.6):
 * - willSleep: it is about to sleep, as far as the system tells in time;
 * - didWake: it woke, fully or in the dark (`wake`);
 * - sourceChanged: its power comes from `source` now;
 * - clockJumped: the clock jumped, which is no wake.
 */
export type PowerEvent =
  | { readonly kind: 'willSleep' }
  | { readonly kind: 'didWake'; readonly wake: Wake }
  | { readonly kind: 'sourceChanged'; readonly source: PowerSource }
  | { readonly kind: 'clockJumped' }

/**
 * The computer's power did something (spec §5.4): an observation hook on root, the `power` plugin's own. A plugin that
 * taps it lists this hook in its `optional`, not the plugin's name (spec §5.4 "谁的钩子"), so that it stays active with
 * no power plugin installed.
 */
export const powerEvent = hook.parallel<[event: PowerEvent]>('power/event')
