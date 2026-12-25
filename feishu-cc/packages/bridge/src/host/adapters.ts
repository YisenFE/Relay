// The host tells the core when an agent adapter stops or runs again (spec §4.4 "适配插件不在或还没报上会话时", §5.2): the
// core's own input, not a service's action (src/core/core.ts, Core.adapterChanged). Which plugin adapts which agent
// kind is read from what the kernel shows: the plugins that tap `agent.adapter` at the root, by key. After every
// lifecycle operation (the driver's `committed`: a reload's upgrade, start or turning off, the fault boundary's pause,
// stop and retry, a hold for a clash) the host reads them again: an agent whose adapter is gone stopped, whether it was
// disabled or failed to start again; an agent whose adapter is new runs, a dependent the kernel activated along with
// the plugin it waited for among them. A plugin it depends on going away leaves it degraded with its taps (kernel spec
// §8.1, "No cascades"): it runs on, and nothing changes (M6 ticket 16).
// One whose adapter is another plugin's now was replaced: the one before stopped, and its reports go with it, then the
// new one runs (ticket 54). An upgrade of the same plugin is neither: its new object goes on where the old one was,
// with what it reported. A plugin that never ran shows no taps, so it changes nothing: the core never heard that its
// agent's adapter runs, which already makes the messages of its sessions wait for the report (src/core/decide.ts,
// `unreported`).
// Each call comes after the operation committed, so after the setup() of every adapter it started: what that setup()
// reported counts once the core hears the adapter runs (src/core/changes.ts, `adapterChanged`).

import type { Explain } from '@excitedjs/dreamux-kernel'
import { agentAdapter } from './contract.ts'

/** Tells the core that the adapter of `agent` stopped (`running` false) or runs again. */
export type TellAdapter = (agent: string, running: boolean) => void

export class Adapters {
  private readonly tell: TellAdapter
  /** The plugin adapting each agent kind as last read, by agent. */
  private running: ReadonlyMap<string, string> = new Map()

  constructor(tell: TellAdapter) {
    this.tell = tell
  }

  /**
   * Reads the adapters from `taps` after a lifecycle operation, and tells the core of each that stopped, was replaced
   * (stopped, then the new one runs) or started.
   */
  changed(taps: Explain['taps']): void {
    const now = adaptersOf(taps, this.running)
    for (const [agent, plugin] of this.running) if (now.get(agent) !== plugin) this.tell(agent, false)
    for (const [agent, plugin] of now) if (this.running.get(agent) !== plugin) this.tell(agent, true)
    this.running = now
  }
}

/**
 * The plugin adapting each agent kind in `taps`: the first to tap `agent.adapter` at the root with that key, unless the
 * one that adapted it `before` still taps it. Two on one key are a clash the check after loading settles (spec §5.2
 * "加载后自查") by disabling the newcomer; until then the one that was running stays the adapter, so that its reports
 * are not dropped for a plugin about to be disabled (the kernel ranks ties by name, so a newcomer may come first).
 */
function adaptersOf(taps: Explain['taps'], before: ReadonlyMap<string, string>): Map<string, string> {
  const found = new Map<string, string>()
  for (const { hook, key, plugin, scope } of taps) {
    if (hook !== agentAdapter.id || scope !== 'root' || key === undefined) continue
    if (!found.has(key) || plugin === before.get(key)) found.set(key, plugin)
  }
  return found
}
