// The real shell of the `power` plugin's ports (spec §13.6): macOS's own commands, by their absolute paths. The tests run
// it on fake commands of their own, never on these.

import { execFile, spawn } from 'node:child_process'
import type { PowerSource } from './contract.ts'

export const CAFFEINATE = '/usr/bin/caffeinate'
export const PMSET = '/usr/bin/pmset'

/** How long `pmset` may take before it is killed. */
export const PMSET_LIMIT_MS = 5000

/**
 * Keeps the computer from sleeping when idle, until the function this returns is called: `caffeinate -i`, which `-w`
 * ends with this process too, however that ends. `gone` is told why when it ended by itself or never started.
 */
export function keepAwake(gone: (why: string) => void, command = CAFFEINATE): () => void {
  const child = spawn(command, ['-i', '-w', String(process.pid)], { stdio: 'ignore' })
  let over = false
  const end = (why: string): void => {
    if (over) return
    over = true
    gone(why)
  }
  child.once('error', (error) => {
    end(error.message)
  })
  child.once('exit', (code, signal) => {
    end(`caffeinate ended by itself (${String(signal ?? code)})`)
  })
  return () => {
    over = true
    child.kill()
  }
}

/** Where the computer's power comes from, by the first line of `pmset -g batt`; rejects when it does not say. */
export function powerSource(command = PMSET): Promise<PowerSource> {
  return new Promise((resolve, reject) => {
    execFile(command, ['-g', 'batt'], { timeout: PMSET_LIMIT_MS, killSignal: 'SIGKILL' }, (error, stdout) => {
      const from = /Now drawing from '([^']+)'/.exec(stdout)?.[1]
      if (error !== null) reject(new Error(`pmset failed: ${error.message}`, { cause: error }))
      else if (from === undefined)
        reject(new Error(`pmset does not say where the power comes from: ${stdout.slice(0, 200)}`))
      else resolve(from === 'AC Power' ? 'ac' : 'battery')
    })
  })
}
