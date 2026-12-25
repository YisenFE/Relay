// Leaving no process behind. A command the gate starts in a process group of its own is killed as a group. A process
// of the gate that holds such commands gives them up when it is told to end, and also when the process that started
// it is gone: a starter that is killed outright tells the processes it started nothing.

/** How often a process looks whether the one that started it is still there, in milliseconds. */
export const STARTER_CHECK_MS = 250

/** The signals that tell a process to end. */
const STOPS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const

/** Kills every process of a group; a group that is already gone is fine. */
export function killGroup(group: number): void {
  try {
    process.kill(-group, 'SIGKILL')
  } catch {
    // The group has already exited.
  }
}

/** Whether a process has this id: one that runs, or that has exited and whose starter has not yet taken note. */
export function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/**
 * Does `work`, and `dispose` once it is over. When this process is told to end meanwhile (SIGINT, SIGTERM, SIGHUP),
 * or the process that started it is gone, it disposes and then ends by that signal (SIGTERM for a starter that is
 * gone). `dispose` runs once either way.
 */
export async function untilStopped<T>(dispose: () => void, work: () => Promise<T>): Promise<T> {
  const starter = process.ppid
  const stop = (signal: NodeJS.Signals): void => {
    settle()
    process.kill(process.pid, signal)
  }
  const watch = setInterval(() => {
    if (process.ppid !== starter) stop('SIGTERM')
  }, STARTER_CHECK_MS)
  const settle = (): void => {
    for (const signal of STOPS) process.off(signal, stop)
    clearInterval(watch)
    dispose()
  }
  for (const signal of STOPS) process.on(signal, stop)
  try {
    return await work()
  } finally {
    settle()
  }
}
