// Which session the process is on. A /clear, a /branch and an in-session /resume each arrive as one session.load hook
// whose `next(e)` brackets a session.end and resolves with the id the process is on now (measured in real sessions of
// Claude Code 2.1, typed and run by the mod alike); /rewind and compaction keep the id. Whatever the command, a new id
// is the same thing to the mod and to the protocol: the process left the old session and is on the new one.

/** What session.load resolved to: the id now bound, or `skip` when the conversation stayed as it was. */
export interface LoadResult {
  readonly id?: string | undefined
}

export class SessionTracker {
  private currentId: string
  /** Every id the process was on while this instance ran. */
  private readonly visited = new Set<string>()

  constructor(sessionId: string) {
    this.currentId = sessionId
    this.visited.add(sessionId)
  }

  get current(): string {
    return this.currentId
  }

  /** Whether the process was on `sessionId` while this instance ran. */
  knows(sessionId: string): boolean {
    return this.visited.has(sessionId)
  }

  /** The session the process moved to, or undefined when it stayed where it was. */
  bound(result: LoadResult): string | undefined {
    if (result.id === undefined || result.id === this.currentId) return undefined
    this.currentId = result.id
    this.visited.add(result.id)
    return result.id
  }
}
