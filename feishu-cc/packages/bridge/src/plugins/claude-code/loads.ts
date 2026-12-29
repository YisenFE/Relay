// What the plugin reports to the host (spec §18 "插件报的状态"): how many Claude Code processes are connected, and when
// each loaded the mod it runs, by which `feishu-cc install` tells the sessions that took the new mod from those that
// have not yet (src/cli/reloads.ts).

import { basename } from 'node:path'
import { sessions } from '../../host/contract.ts'
import type { GenerationParts } from './generation.ts'
import type { MembersStore } from './members.ts'

export class Loads {
  private readonly parts: Pick<GenerationParts, 'ctx' | 'report'>
  /** The report made last, as JSON; undefined before any: what the generation before reported stands until then. */
  private told: string | undefined

  constructor(parts: Pick<GenerationParts, 'ctx' | 'report'>) {
    this.parts = parts
    this.told = undefined
  }

  /** Reports the processes of `kept` whose mod is on, when they are not as last reported. */
  tell({ places, newest }: MembersStore): void {
    const known = this.parts.ctx.use(sessions)
    const loadedAt = new Map(newest.map(({ process, loadSeq }) => [process, loadSeq]))
    const loads = places.flatMap(({ sessionId, members }) => {
      const session = known.get(sessionId)
      const name = session?.name ?? basename(session?.cwd ?? sessionId)
      return members
        .filter(({ left }) => !left)
        .map(({ process, configDir }) => ({ session: name, configDir, loadedAt: loadedAt.get(process) ?? 0 }))
    })
    const told = JSON.stringify(loads)
    if (told === this.told) return
    this.told = told
    this.parts.report({ message: `连着 ${String(loads.length)} 个 Claude Code 进程`, loads })
  }
}
