// The `settings` plugin's constructor (spec §15.2): `/settings` and the bot's menu show the settings card (cards.ts); a
// button writes its choice back to config.yaml through the core's `config.update`, whose reload puts it into effect.

import {
  type CardAction,
  type CardAnswer,
  type Clock,
  config,
  type ConfigService,
  type FactoryInput,
  host,
  type PluginLog,
} from '../../host/contract.ts'
import manifest from '../../../package.json' with { type: 'json' }
import { argument } from '../../ui/card.ts'
import { feishu, type FeishuService } from '../feishu/contract.ts'
import { SET, type Setting, SETTINGS, settingsCard, type Value } from './cards.ts'

interface Parts {
  readonly clock: Clock
  readonly log: PluginLog
  /** The person whose chat it is; undefined before the computer is paired. */
  readonly user: string | undefined
  readonly feishu: FeishuService
  readonly config: ConfigService
}

class Settings {
  private readonly parts: Parts
  /** What was written and may not be in effect yet, by key: the card shows it at once. */
  private readonly written = new Map<string, Value>()

  constructor(parts: Parts) {
    this.parts = parts
  }

  async post(): Promise<true> {
    const { feishu: service, user } = this.parts
    if (user !== undefined) await service.send({ user }, { card: this.card() })
    return true
  }

  /** A choice's button: written back, and the card as it is then. */
  set({ value: pressed }: CardAction): CardAnswer {
    const setting = SETTINGS.find(({ key }) => key === argument(pressed, 'key'))
    const choice = setting?.choices.find(({ value }) => value === argument(pressed, 'value'))
    if (setting === undefined || choice === undefined) return { toast: { kind: 'warning', text: '这个按钮已失效' } }
    const { key, title } = setting
    const { value } = choice
    const done = this.parts.config.update([{ path: key.split('.'), value }])
    this.parts.log.write('info', 'settings.set', { detail: { key, value, ...done } })
    if (!done.ok) return { toast: { kind: 'error', text: `没有改成。${done.reason}` } }
    this.written.set(key, value)
    return { toast: { kind: 'success', text: `${title}：${choice.label}` }, card: this.card() }
  }

  /** A reload put the file into effect. */
  inEffect(): void {
    this.written.clear()
  }

  private card() {
    const now = this.parts.config.get()
    return settingsCard(
      (setting: Setting) => this.written.get(setting.key) ?? setting.read(now),
      this.parts.clock.now(),
    )
  }
}

/** The `settings` plugin, versioned as the bridge is. */
export function createSettings({ config: { security }, clock, log }: FactoryInput<'security'>) {
  return host.plugin({
    name: 'settings',
    version: manifest.version,
    deps: [feishu, config],
    setup(ctx) {
      const user = security.allowlist[0]
      const settings = new Settings({ clock, log, user, feishu: ctx.use(feishu), config: ctx.use(config) })
      return {
        'command.chat': { '/settings': () => settings.post() },
        'menu.click': { settings: () => settings.post() },
        'card.action': { [SET]: (action: CardAction) => settings.set(action) },
        'config.changed': () => {
          settings.inEffect()
        },
      }
    },
  })
}
