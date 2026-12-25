// Where a session was opened (spec §17 item 7). The mod reports the directory Claude Code is in as the mod loads; loaded
// again after the person moved with `cd`, it reports where they went. What does not move is the folder the session's
// transcript is in: Claude Code names it after the directory it was started in. Several directories may give one name
// (`work-notes` and `work/notes`), so the one a session was registered with comes first.

import { basename, dirname } from 'node:path'
import type { Session } from '../../host/contract.ts'

/** As many characters of a directory as its folder's name holds. */
const NAMED = 200

/**
 * The directory the session was opened in, the first of these that the folder of its transcript is named after: the one
 * it was registered with before; `cwd` and those above it; the person having gone elsewhere, that of a `known` session
 * whose transcript is in the folder too. Else the one it was registered with, or `cwd`.
 */
export function openedIn(
  { sessionId, cwd, transcriptPath }: Pick<Session, 'sessionId' | 'cwd' | 'transcriptPath'>,
  known: readonly Session[],
): string {
  const folder = dirname(transcriptPath)
  const beside = known.filter((session) => dirname(session.transcriptPath) === folder)
  const own = beside.filter((session) => session.sessionId === sessionId).map((session) => session.cwd)
  const candidates = [...own, ...upwards(cwd), ...beside.map((session) => session.cwd)]
  return candidates.find((dir) => isNamedAfter(folder, dir)) ?? own[0] ?? cwd
}

/** `dir` and every directory above it. */
function upwards(dir: string): string[] {
  const above = dirname(dir)
  return above === dir ? [dir] : [dir, ...upwards(above)]
}

function isNamedAfter(folder: string, dir: string): boolean {
  const name = dir.replaceAll(/[^a-zA-Z0-9]/g, '-')
  return name.length > NAMED ? basename(folder).startsWith(name.slice(0, NAMED)) : name === basename(folder)
}
