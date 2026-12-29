// The Claude Code processes the `claude-code` stand-in of the install tests reports (loads-plugins/claude-code), set by
// the test before the bridge starts.

import type { Load } from '../../src/cli/bridge-view.ts'

export const openLoads: { now: readonly Load[] } = { now: [] }
