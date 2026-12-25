// The processes on a detached session that Claude Code's records show and that never registered (spec §7.2 "会话的三种
// 情况"): a terminal without the mod, or a process still starting, the one a resume of the bridge's own started among
// them, which its record shows before its mod registers. The two look alike, so the session is called blocked only once
// such a process has been seen on it for UNREGISTERED_MS, and never while a resume of it runs or is watched
// (resume.ts): a resume that cannot work has such a process for some 12 s before its job says why it failed (spec
// §7.7), and the person is to be told that reason. In memory only, by one generation.

/** How long an unregistered process is seen on a detached session before the session is blocked. */
export const UNREGISTERED_MS = 10_000

export class Unregistered {
  /** By session, when such a process was first seen on it. */
  private readonly seen = new Map<string, number>()
  /** The sessions being resumed. */
  private readonly resuming = new Set<string>()

  /** Runs `resume`, a resume of the session and its watch: until it ends, a process on the session is taken for its own. */
  async during<T>(sessionId: string, resume: () => Promise<T>): Promise<T> {
    this.resuming.add(sessionId)
    try {
      return await resume()
    } finally {
      this.resuming.delete(sessionId)
    }
  }

  /** Such a process is on the session at `now`: whether it blocks the session. */
  blocks(sessionId: string, now: number): boolean {
    if (this.resuming.has(sessionId)) {
      this.seen.delete(sessionId)
      return false
    }
    const since = this.seen.get(sessionId) ?? now
    this.seen.set(sessionId, since)
    return now - since >= UNREGISTERED_MS
  }

  /** No such process is on the session, or it is judged otherwise: what was seen no longer counts. */
  forget(sessionId: string): void {
    this.seen.delete(sessionId)
  }
}
