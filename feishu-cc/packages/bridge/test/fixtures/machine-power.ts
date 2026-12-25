// The machine's power as the `power` plugin's tests fake it (test/fixtures/power-keeper-plugins/): where it comes from,
// how often that was asked, and how many hold the computer awake. One per test file, as a module is.

import type { PowerSource } from '../../src/plugins/power/contract.ts'

export class MachinePower {
  /** Undefined: it cannot be read. */
  source: PowerSource | undefined = 'ac'
  asked = 0
  /** What to call for each that holds the computer awake now, to say that it ended by itself. */
  readonly holding: ((why: string) => void)[] = []

  reset(): void {
    this.source = 'ac'
    this.asked = 0
    this.holding.length = 0
  }

  keepAwake(gone: (why: string) => void): () => void {
    this.holding.push(gone)
    return () => {
      this.holding.splice(this.holding.indexOf(gone), 1)
    }
  }

  powerSource(): Promise<PowerSource> {
    this.asked += 1
    return this.source === undefined ? Promise.reject(new Error('no such command')) : Promise.resolve(this.source)
  }

  /** What holds the computer awake ends by itself. */
  dies(): void {
    this.holding.pop()?.('killed')
  }
}

export const machinePower = new MachinePower()
