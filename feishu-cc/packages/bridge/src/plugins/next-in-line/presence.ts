// Whether the person is at the computer (spec §12.3), by macOS's own `ioreg`, which needs no permission for either: how
// long the keyboard and the mouse were not touched, and whether the screen is locked. The tests run it on a fake command
// of their own.

import { execFile } from 'node:child_process'
import type { Presence } from './stops.ts'

export const IOREG = '/usr/sbin/ioreg'

/** How long `ioreg` may take before it is killed: it takes some 20 ms. */
export const IOREG_LIMIT_MS = 5000

/** Rejects when it does not say how long nothing was touched. */
export async function presence(command = IOREG): Promise<Presence> {
  const [root, input] = await Promise.all([
    ioreg(command, ['-n', 'Root', '-d1']),
    ioreg(command, ['-c', 'IOHIDSystem', '-r', '-d1']),
  ])
  const idle = /"HIDIdleTime" = (\d+)/.exec(input)?.[1]
  if (idle === undefined) throw new Error('ioreg does not say how long nothing was touched')
  const locked = /"IOConsoleLocked" = (Yes|No)/.exec(root)?.[1]
  return { locked: locked === undefined ? null : locked === 'Yes', idleMs: Math.floor(Number(idle) / 1_000_000) }
}

function ioreg(command: string, args: readonly string[]): Promise<string> {
  const options = { timeout: IOREG_LIMIT_MS, killSignal: 'SIGKILL', maxBuffer: 16 * 1024 * 1024 } as const
  return new Promise((resolve, reject) => {
    execFile(command, args, options, (error, stdout) => {
      if (error === null) resolve(stdout)
      else reject(new Error(`ioreg failed: ${error.message}`, { cause: error }))
    })
  })
}
