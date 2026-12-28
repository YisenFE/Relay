// Whether the conversation rests while Claude Code calls the session busy: a background agent then runs, for hours maybe,
// and no turn does. `busy` alone does not say so: the mod may have been loaded in the middle of a turn, and a prompt is
// in before its turn is told of. So it rests only once a turn was seen to end and none followed it for SETTLE_MS.

/**
 * How long after a turn's end the next may still come: a prompt that waited in Claude Code opens one of its own, 28 to
 * 97 ms later (measured in 8 of them, 2.1.358, with and without a Stop hook).
 */
export const SETTLE_MS = 1000

export class Rest {
  private readonly after: (ms: number, then: () => void) => void
  private readonly settled: () => void
  /** An object of its own for each wait after a turn's end; undefined while a turn may run. */
  private now: object | 'resting' | undefined

  /** `settled` is told each time the conversation has come to rest. */
  constructor(after: (ms: number, then: () => void) => void, settled: () => void) {
    this.after = after
    this.settled = settled
    this.now = undefined
  }

  get resting(): boolean {
    return this.now === 'resting'
  }

  /** A turn begins or is about to, or nothing is known any more. */
  over(): void {
    this.now = undefined
  }

  /** A turn ended, or a slash command ran with none after it yet. */
  turnEnded(): void {
    const wait = {}
    this.now = wait
    this.after(SETTLE_MS, () => {
      if (this.now !== wait) return
      this.now = 'resting'
      this.settled()
    })
  }

  /** The process went to another session: what was known holds there too, unless a turn begins it. */
  moved(): void {
    if (this.now !== undefined) this.turnEnded()
  }
}
