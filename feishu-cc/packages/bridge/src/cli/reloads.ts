// Which open Claude Code processes run the mod `feishu-cc install` just wrote (spec §3.5). Claude Code loads a mod again
// by itself when its files change, in the sessions open then too: measured on 2.1.358 with a mod of --plugin-dir, within
// 2.2 s in a session just used, 30 s after in one idle for minutes; its documentation says the same of skills
// directories. So the install waits a little, and says which have not yet. It only informs: whatever goes wrong here,
// the install is done. A session open before the mod was first there has it only once told to look.

import type { Clock } from '../host/clock.ts'
import type { RunFiles } from '../host/paths.ts'
import { type Load, viewBridge } from './bridge-view.ts'
import { pause } from './launch-agent.ts'
import { messageOf } from './setup-error.ts'

/** What an install did to the mod's folders. */
export interface Written {
  /** Whether the mod was not in one of them before. */
  readonly isNew: boolean
  /** The config directories whose mod changed, each with when the last file was written, in ms since the epoch. */
  readonly at: ReadonlyMap<string, number>
}

/** How often, and how many times, the bridge is asked who runs the new mod: 45 s. */
const ASK_MS = 1000
const RELOAD_ASKS = 45

const NEW_LINE = '- 已经开着的 Claude Code 会话：在里面敲一次 /reload-plugins 就连得上，不用关'

interface Asking {
  readonly files: RunFiles
  readonly clock: Clock
  readonly print: (line: string) => void
}

/** Says which open processes run the mod as `written`: at once when all do, or none is open. */
export async function sayReloads(asking: Asking, { isNew, at }: Written): Promise<void> {
  if (isNew) asking.print(NEW_LINE)
  if (at.size === 0) return
  try {
    const [took, old] = await settled(asking, at)
    if (took > 0) asking.print(`✓ 开着的 Claude Code：${String(took)} 个换上了新的 mod`)
    if (old.length > 0)
      asking.print(`- 还没换上的：${counted(old)}。先用着旧的；在里面敲一次 /reload-plugins 马上换，不用关`)
  } catch (error) {
    asking.print(`- 问不到开着的会话换上新的 mod 没有：${messageOf(error)}。一般半分钟内会自己换，不用关`)
  }
}

/** How many processes loaded the mod since it was written, and the sessions of those that have not: once all have, or RELOAD_ASKS were made. */
async function settled(
  { files, clock, print }: Asking,
  at: ReadonlyMap<string, number>,
): Promise<[took: number, old: string[]]> {
  for (let asks = 0; ; asks++) {
    const loads = (await loadsNow(files)).filter(({ configDir }) => at.has(configDir))
    const old = loads.filter(({ configDir, loadedAt }) => loadedAt < (at.get(configDir) ?? 0))
    if (old.length === 0 || asks === RELOAD_ASKS) return [loads.length - old.length, old.map(({ session }) => session)]
    if (asks === 0) print('- 等开着的会话自己换上新的 mod，最多 45 秒，不用关它们')
    await pause(clock, ASK_MS)
  }
}

async function loadsNow(files: RunFiles): Promise<readonly Load[]> {
  const view = await viewBridge(files)
  if (view === undefined) throw new Error('桥接程序没在运行')
  if (view.loads === undefined) throw new Error('claude-code 插件没在运行')
  return view.loads
}

/** `names`, each once, with how many times it is there when more than once. */
function counted(names: readonly string[]): string {
  const times = new Map<string, number>()
  for (const name of names) times.set(name, (times.get(name) ?? 0) + 1)
  return [...times].map(([name, n]) => (n === 1 ? name : `${name}（${String(n)} 个）`)).join('、')
}
