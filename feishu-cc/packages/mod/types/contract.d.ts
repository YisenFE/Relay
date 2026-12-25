// The mod's contract with Claude Code (`"types"` in .claude-plugin/plugin.json): the values it keeps through `$.state`:
// `mark`, src/status.ts Mark, null while the line shows something wrong; and `kept`.
// The shape is src/host.ts Kept; src/hooks.ts hostOf hands one to the other, so the two cannot drift unnoticed.

declare module 'claude-code' {
  interface PluginState {
    'feishu-cc': {
      mark: { text: string; takenOver: boolean; topicUrl?: string } | null
      kept: { sessionId: string; pid: number; usedAt: number; useSeq: number; loadSeq: number; observedAt?: number }
    }
  }
}
