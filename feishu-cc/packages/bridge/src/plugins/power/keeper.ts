// Keeping the computer from sleeping when idle (spec §13.6, requirements §1.5.2): while a session is taken over and, by
// `power.scope`, the power adapter is connected. `check` brings what is held in line with that as it stands; it is asked
// again at every change of a takeover and once a minute, by which it finds the adapter plugged in or pulled out.

import type { Config } from '../../host/config-schema.ts'
import type { PluginLog, PluginReport } from '../../host/contract.ts'
import type { PowerSource } from './contract.ts'

/** What the plugin reaches the machine through (commands.ts). */
export interface PowerPorts {
  /** Keeps the computer awake until what it returns is called; `gone` is told why when it stopped by itself. */
  readonly keepAwake: (gone: (why: string) => void) => () => void
  readonly powerSource: () => Promise<PowerSource>
}

export interface KeeperParts {
  readonly config: Config['power']
  readonly log: PluginLog
  readonly report: (detail: PluginReport) => void
  readonly ports: PowerPorts
  /** Whether a session is taken over. */
  readonly taken: () => boolean
  /** Aborted once the generation is disposed: nothing is held after. */
  readonly signal: AbortSignal
}

export class Keeper {
  private readonly parts: KeeperParts
  /** Lets the computer sleep again; undefined while nothing is held. */
  private letGo: (() => void) | undefined

  constructor(parts: KeeperParts) {
    this.parts = parts
  }

  async check(): Promise<void> {
    const why = await this.whyNot()
    if (this.parts.signal.aborted) return
    if (why === undefined) this.hold()
    else this.release()
    this.say(why ?? '正在阻止')
  }

  /** Why the computer may sleep now; undefined when it is to be kept awake. */
  private async whyNot(): Promise<string | undefined> {
    const { config, log, ports, taken } = this.parts
    if (!config.prevent_idle_sleep) return '配置里关掉了'
    if (taken() && config.scope === 'ac_only') {
      try {
        if ((await ports.powerSource()) !== 'ac') return '没接电源，不阻止'
      } catch (error) {
        log.write('warn', 'power.source-unknown', { error })
        return '查不到接没接电源，不阻止'
      }
    }
    return this.parts.signal.aborted || !taken() ? '没有会话被接管，不阻止' : undefined
  }

  private hold(): void {
    if (this.letGo !== undefined) return
    this.letGo = this.parts.ports.keepAwake((why) => {
      this.letGo = undefined
      this.parts.log.write('warn', 'power.not-held', { detail: { why } })
      this.say('caffeinate 停了，一分钟内重试')
    })
    this.parts.log.write('info', 'power.held')
  }

  /** Lets the computer sleep again. */
  release(): void {
    if (this.letGo === undefined) return
    this.letGo()
    this.letGo = undefined
    this.parts.log.write('info', 'power.released')
  }

  /** The line `feishu-cc status` prints under the plugin. */
  private say(state: string): void {
    this.parts.report({ message: `阻止闲置睡眠：${state}` })
  }
}
