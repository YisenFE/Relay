// For the tests that start real processes. Nothing they start may outlive them, whatever the code under test does: a
// mutant can break the very function a test would clean up with, and mutator kills a test run that hangs before its
// hooks run. So every script here ends by itself after LIFE_MS, and the process groups a test names are killed after
// the file's tests by this file's own kill.
import assert from 'node:assert/strict'
import type { ChildProcess } from 'node:child_process'
import { after } from 'node:test'

/** How long a script that stays may live, in milliseconds: longer than any test here waits. */
export const LIFE_MS = 30_000

/** The last statement of a script that stays until it is killed. */
export const STAY = `setTimeout(() => {}, ${String(LIFE_MS)})`

/** The first statement of a module that would otherwise run for good. */
export const NOT_FOR_GOOD = `setTimeout(() => process.exit(1), ${String(LIFE_MS)})`

const groups: number[] = []
after(() => {
  for (const group of groups) kill(-group)
})

/** Kills a process, or with a negative id a process group; one that is gone is fine. */
export function kill(pid: number): void {
  try {
    process.kill(pid, 'SIGKILL')
  } catch {
    // Already gone.
  }
}

/** Has the process group killed after this file's tests. */
export function owned(group: number | undefined): void {
  if (group !== undefined) groups.push(group)
}

/** The signal that ended the child, or its exit status. */
export function exit(child: ChildProcess): Promise<NodeJS.Signals | number | null> {
  return new Promise((resolve) => {
    child.on('exit', (status, signal) => {
      resolve(signal ?? status)
    })
  })
}

/** Waits until `holds`, and fails when it never does. */
export async function eventually(what: string, holds: () => boolean): Promise<void> {
  const deadline = Date.now() + 10_000
  while (!holds()) {
    assert.ok(Date.now() < deadline, `never: ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}
