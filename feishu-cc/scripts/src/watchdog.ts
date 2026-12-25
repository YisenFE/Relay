// The watchdog of one run of mutator's test command (main/watchdog.ts). mutator starts every run in a session of its
// own and kills that process group when the run passes its time limit. When a run ends any other way it kills
// nothing: test files that node's test runner, the leader of the group, had started run on after the leader was
// killed (one in an endless loop, for good), and so does a whole run whose mutator is gone. So the test command
// (gate-config.ts, mutatorCommand) first starts a watchdog, which kills the group once its leader or the owner of the
// run, mutator, no longer exists.
//
// The watchdog is in a session of its own, outside the group: a process that sends SIGKILL to its own group can die
// before the signal has reached every other member (measured on macOS, where members of the group stayed). It
// therefore knows the leader and the owner by process id alone, and looks often enough that an id cannot have gone to
// another process in between. It ends once it has killed the group.

import { spawn } from 'node:child_process'
import { integer, oneOf, Where } from './parse.ts'
import { isRunning, killGroup, STARTER_CHECK_MS } from './processes.ts'

/** One run of the test command. */
export interface Run {
  /** The process the test command becomes: the leader of the run's process group. */
  readonly leader: number
  /** The process that started the run. */
  readonly owner: number
}

/** `start`: start a watchdog for the run and return; `watch`: be that watchdog. */
export interface Order {
  readonly mode: 'start' | 'watch'
  readonly run: Run
}

/** What the watchdog asks of the machine. */
export interface Host {
  isRunning(pid: number): boolean
  killGroup(group: number): void
}

export const nodeHost: Host = { isRunning, killGroup }

const ARGUMENTS = new Where('the watchdog').key('arguments')

/** The watchdog's arguments, `<start|watch> <leader> <owner>`. No group below 2 is one run: -1 names every process. */
export function parseOrder(argv: readonly string[]): Order {
  if (argv.length > 3) ARGUMENTS.fail(`takes a mode, a leader and an owner, not ${String(argv.length)} arguments`)
  return {
    mode: oneOf(argv[0], ['start', 'watch'], ARGUMENTS.item(0)),
    run: {
      leader: integer(Number(argv[1]), ARGUMENTS.item(1), 2),
      owner: integer(Number(argv[2]), ARGUMENTS.item(2), 1),
    },
  }
}

/** Looks every `everyMs` whether the run is over, and then kills its group and looks no more. */
export function watch(run: Run, host: Host, everyMs = STARTER_CHECK_MS): NodeJS.Timeout {
  const timer = setInterval(() => {
    if (host.isRunning(run.leader) && host.isRunning(run.owner)) return
    clearInterval(timer)
    host.killGroup(run.leader)
  }, everyMs)
  return timer
}

/** Starts `script`, this program's entry, as the watchdog of the run: in a session of its own, holding no pipe of ours. */
function start(script: string, run: Run): void {
  const args = [...process.execArgv, script, 'watch', String(run.leader), String(run.owner)]
  spawn(process.execPath, args, { detached: true, stdio: 'ignore' }).unref()
}

/** What `node <script> <argv>` does. */
export function watchdog(script: string, argv: readonly string[]): void {
  const order = parseOrder(argv)
  if (order.mode === 'start') start(script, order.run)
  else watch(order.run, nodeHost)
}
