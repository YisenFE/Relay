// The real shell of the `claude-code` plugin's process port (spec §7.2 "进程在不在"; protocol rule 17): the start of a
// process, read synchronously from its pid. macOS asks the kernel by sysctl's kern.proc.pid, called through Node's
// node:ffi (about 0.013 ms a read, docs/research/m6-adapter-endpoint.md §1); Linux reads /proc/<pid>/stat. Neither
// starts a process, so the members' logic can read starts inside the core's transaction. node:ffi is experimental: it
// prints one ExperimentalWarning line to stderr as it loads, and a later Node may change its interface (spec §20 item
// 26). So it is loaded at the first read on macOS, not with this module: a process that never reads a start there (the
// mod's tests, which import the reference bridge, or the bridge on Linux) prints nothing.
// The reference bridge (packages/mod/e2e/bridge.ts) imports this module too, so it imports nothing of the kernel.

import { readFileSync } from 'node:fs'

/** A process start that could not be read: it says nothing of whether the process runs. */
export const UNREADABLE = Symbol('unreadable')

/** The start of a process as the bridge reads it (protocol rule 17): undefined when none runs. */
export type ProcessStart = string | undefined | typeof UNREADABLE

/** The size of macOS's `struct kinfo_proc`, which kern.proc.pid fills (measured). */
export const KINFO_PROC_SIZE = 648

/** The offset of `kp_proc.p_stat` in `struct kinfo_proc`, one byte; its offset 0 is the start's seconds, an int64. */
const P_STAT = 36

/** `p_stat` of a zombie (`SZOMB`). */
const SZOMB = 5

/** libc's `int sysctl(int *name, u_int namelen, void *oldp, size_t *oldlenp, void *newp, size_t newlen)`. */
type Sysctl = (
  name: Int32Array,
  nameLength: number,
  old: Uint8Array,
  oldLength: BigUint64Array,
  value: null,
  valueLength: bigint,
) => number

/** sysctl, found in the process's own image the first time a start is read on macOS. */
let loaded: Sysctl | undefined

function sysctl(): Sysctl {
  loaded ??= process.getBuiltinModule('node:ffi').dlopen(null, {
    sysctl: { arguments: ['buffer', 'u32', 'buffer', 'buffer', 'pointer', 'u64'], return: 'i32' },
  }).functions.sysctl
  return loaded
}

/**
 * The start of the process with `pid`, as text compared and never parsed (protocol rule 17): what `ps -o lstart=`
 * prints in UTC and the C locale on macOS, field 22 of /proc/<pid>/stat on Linux. Undefined when no process has the
 * pid, or it is a zombie (exited and not yet reaped); UNREADABLE when it could not be read.
 */
export function processStart(pid: number): ProcessStart {
  return process.platform === 'linux' ? linuxStart(pid) : darwinStart(pid)
}

/**
 * macOS: kern.proc.pid into a buffer of `size` bytes. The kernel answers with no bytes when no process has the pid, and
 * fails (-1) when it cannot answer, such as into a buffer too small for its record. Another user's process is read
 * too (process 1, measured), so kill(pid, 0)'s EPERM never comes into it.
 */
export function darwinStart(pid: number, size = KINFO_PROC_SIZE): ProcessStart {
  const record = new Uint8Array(size)
  const length = new BigUint64Array([BigInt(size)])
  if (sysctl()(kernProcPid(pid), 4, record, length, null, 0n) !== 0) return UNREADABLE
  if (length[0] === 0n || record[P_STAT] === SZOMB) return undefined
  return lstart(Number(new DataView(record.buffer).getBigInt64(0, true)))
}

/** The sysctl name of kern.proc.pid for `pid`: CTL_KERN (1), KERN_PROC (14), KERN_PROC_PID (1), then the pid. */
function kernProcPid(pid: number): Int32Array {
  return new Int32Array([1, 14, 1, pid])
}

/**
 * A start `seconds` after the epoch written as `ps -o lstart=` writes it in UTC and the C locale (`%a %b %e %T %Y`, the
 * day of the month padded with a space), which is also how Claude Code writes `procStart` in its records (measured).
 */
export function lstart(seconds: number): string {
  // toUTCString is the same in every locale: `Sat, 05 Dec 2026 08:00:00 GMT`.
  const [day, date, month, year, time] = new Date(seconds * 1000).toUTCString().split(' ')
  return `${String(day).slice(0, 3)} ${String(month)} ${String(Number(date)).padStart(2, ' ')} ${String(time)} ${String(year)}`
}

/**
 * Linux: field 22 of `<root>/<pid>/stat`, the start in clock ticks after boot [设计: no Linux machine has run it]. No
 * such file is no process; a stat that cannot be read, or has too few fields, is UNREADABLE.
 */
export function linuxStart(pid: number, root = '/proc'): ProcessStart {
  let stat: string
  try {
    stat = readFileSync(`${root}/${String(pid)}/stat`, 'utf8')
  } catch (error) {
    return (error as { code?: unknown }).code === 'ENOENT' ? undefined : UNREADABLE
  }
  // The command name, in parentheses, may hold spaces and parentheses: the fields after it start with the state (3).
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
  if (fields.length < 20) return UNREADABLE
  return fields[0] === 'Z' ? undefined : fields[19]
}
