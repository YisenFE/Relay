// What a session is called (spec §7.4 item 10): Claude Code writes a title in the transcript, `custom-title` for one the
// person gave (`/rename`, `--name`), `ai-title` for one it made up, and writes it again as the session goes on, so that
// the end of the file has it (2.1.358: in the last 64 KB of each of 28 transcripts that have one, measured).

import { brief } from '../../ui/card.ts'
import type { TranscriptEntry } from './transcript.ts'

export interface Title {
  readonly name: string
  /** Whether the person gave it. */
  readonly isGiven: boolean
}

/** How much of a title is taken: Feishu takes no card with a longer one than some thousand characters. */
const LONGEST = 200

/** The title once `entry` is read, `known` being the one before: one made up never takes the place of one given. */
export function titleAfter(known: Title | undefined, entry: TranscriptEntry): Title | undefined {
  const isGiven = entry['type'] === 'custom-title'
  if (!isGiven && (entry['type'] !== 'ai-title' || known?.isGiven === true)) return known
  const name = entry[isGiven ? 'customTitle' : 'aiTitle']
  return typeof name === 'string' && name.trim() !== '' ? { name: brief(name, LONGEST), isGiven } : known
}
