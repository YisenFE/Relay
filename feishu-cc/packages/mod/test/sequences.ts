// Fixed sequences for test/explore.ts: the ones the reviews of the ownership design wrote out, by their section and
// item (review-ownership REVIEW.md, and `v2` for its check of design v2, REVIEW-v2.md), and a few of the design's
// own. In the world p0 opens s-1 first and p1 a second later, so p1 holds it: p1 is the reviews' B, p0 their A. Each
// must break no invariant: test/sequences.test.ts plays each in the gate, and dev/explore.ts `cases` prints them.

import type { Step } from './explore.ts'

export interface Sequence {
  readonly name: string
  readonly steps: readonly Step[]
}

export const SEQUENCES: readonly Sequence[] = [
  {
    name: '1.1 the holder is paused (Ctrl+Z) for a minute while Feishu sends; nobody types',
    steps: [
      { kind: 'type', process: 1 },
      { kind: 'pause', process: 1 },
      { kind: 'wait', ms: 60_000 },
      { kind: 'feishu', process: 1 },
      { kind: 'wait', ms: 30_000 },
      { kind: 'continue', process: 1 },
    ],
  },
  {
    // The install itself (a new token refusing the old load for a minute, the holder's reload deferred to the end of
    // its turn) is not modelled; what the bridge sees of the holder, nothing for over a minute, is.
    name: '1.2 an install: the standby reloads at once, the holder is silent for 70 s, then reloads',
    steps: [
      { kind: 'type', process: 1 },
      { kind: 'reload', process: 0, lateUse: false },
      { kind: 'pause', process: 1 },
      { kind: 'feishu', process: 1 },
      { kind: 'wait', ms: 70_000 },
      { kind: 'continue', process: 1 },
      { kind: 'reload', process: 1, lateUse: false },
    ],
  },
  {
    name: '1.3 the computer sleeps an hour, timers counting the sleep; then Feishu sends',
    steps: [
      { kind: 'type', process: 1 },
      { kind: 'sleep', ms: 3_600_000, timersCountSleep: true },
      { kind: 'feishu', process: 1 },
    ],
  },
  {
    name: '1.3 the computer sleeps an hour, timers not counting the sleep; then Feishu sends',
    steps: [
      { kind: 'type', process: 1 },
      { kind: 'sleep', ms: 3_600_000, timersCountSleep: false },
      { kind: 'feishu', process: 1 },
    ],
  },
  {
    name: '3 the bridge restarts with its store while a message is queued',
    steps: [
      { kind: 'type', process: 1 },
      { kind: 'restart', keep: true },
      { kind: 'feishu', process: 1 },
    ],
  },
  {
    name: '3 the computer restarts, then a new terminal opens the session: it holds it',
    steps: [
      { kind: 'type', process: 1 },
      { kind: 'reboot' },
      { kind: 'wait', ms: 60_000 },
      { kind: 'open', into: 1 },
      { kind: 'feishu', process: 2 },
    ],
  },
  {
    name: '4 the holder turns its mod off and on again: it holds again (re-compared by the uses before)',
    steps: [
      { kind: 'off', process: 1, leaveLost: false },
      { kind: 'wait', ms: 5000 },
      { kind: 'on', process: 1 },
      { kind: 'feishu', process: 1 },
    ],
  },
  {
    name: '4 the holder turns its mod off and the bridge never hears: it still holds, unresponsive',
    steps: [
      { kind: 'off', process: 1, leaveLost: true },
      { kind: 'feishu', process: 1 },
    ],
  },
  {
    name: '5a a reload while the holder runs a message: its result is recorded or the message is unknown, not lost',
    steps: [
      { kind: 'feishu', process: 1 },
      { kind: 'wait', ms: 1000 },
      { kind: 'reload', process: 1, lateUse: false },
    ],
  },
  {
    name: '5 (clock) as above, then the holder is typed in again: it takes the session back',
    steps: [
      { kind: 'skew', ms: 3_600_000 },
      { kind: 'type', process: 1 },
      { kind: 'skew', ms: -3_600_000 },
      { kind: 'wait', ms: 1000 },
      { kind: 'type', process: 0 },
      { kind: 'wait', ms: 1000 },
      { kind: 'type', process: 1 },
    ],
  },
  {
    name: "v2 1.1 a reload while the holder's prompt hook still runs: the new load goes on holding",
    steps: [
      { kind: 'reloadLateHook', process: 1 },
      { kind: 'feishu', process: 1 },
    ],
  },
  {
    name: 'v2 1.2 A registers on a use and the answer is lost; B is typed in; A sends the registration again',
    steps: [
      { kind: 'lose', process: 0, request: 'register' },
      { kind: 'type', process: 0 },
      { kind: 'wait', ms: 200 },
      { kind: 'type', process: 1 },
      { kind: 'wait', ms: 5000 },
      { kind: 'feishu', process: 1 },
    ],
  },
  {
    name: 'v2 1.3 B takes the session while A still thinks it holds it, and A is typed in: A holds it',
    steps: [
      { kind: 'type', process: 0 },
      { kind: 'wait', ms: 30_000 },
      { kind: 'type', process: 1 },
      { kind: 'type', process: 0 },
      { kind: 'feishu', process: 0 },
    ],
  },
  {
    name: 'a terminal opened after the holder was last used: it takes the session, on opening it or on installing',
    steps: [
      { kind: 'openWithoutMod', into: 1 },
      { kind: 'wait', ms: 60_000 },
      { kind: 'on', process: 2 },
      { kind: 'feishu', process: 2 },
    ],
  },
  {
    name: 'what Claude Code keeps cannot be read at a reload: the new load still takes over',
    steps: [
      { kind: 'stateFails', process: 1 },
      { kind: 'reload', process: 1, lateUse: false },
      { kind: 'feishu', process: 1 },
    ],
  },
  {
    name: '6 the start answer is lost, then the other terminal is typed in',
    steps: [
      { kind: 'lose', process: 1, request: 'start' },
      { kind: 'feishu', process: 1 },
      { kind: 'wait', ms: 500 },
      { kind: 'type', process: 0 },
    ],
  },
  {
    name: '3 the computer restarts and the old pids belong to other programs: the session has nobody to run it',
    steps: [{ kind: 'type', process: 1 }, { kind: 'reboot' }, { kind: 'feishu', process: 1 }],
  },
  {
    name: '4 the holder leaves the session with /clear: the other terminal takes it (hand back on leaving)',
    steps: [
      { kind: 'clear', process: 1 },
      { kind: 'feishu', process: 0 },
    ],
  },
  {
    name: '4 the holder turns its mod off: the other terminal takes it',
    steps: [
      { kind: 'off', process: 1, leaveLost: false },
      { kind: 'feishu', process: 0 },
    ],
  },
  {
    name: '5b the clock is set back a minute just before a reload: the new load still takes over',
    steps: [
      { kind: 'skew', ms: -60_000 },
      { kind: 'reload', process: 1, lateUse: false },
      { kind: 'feishu', process: 1 },
    ],
  },
  {
    name: '5c the old load handles a /clear after the new load registered',
    steps: [
      { kind: 'reloadInClear', process: 1 },
      { kind: 'feishu', process: 1 },
    ],
  },
  {
    name: '5 (clock) the clock jumped an hour ahead when the holder was typed in, then back: the other terminal typed in takes it',
    steps: [
      { kind: 'skew', ms: 3_600_000 },
      { kind: 'type', process: 1 },
      { kind: 'skew', ms: -3_600_000 },
      { kind: 'wait', ms: 1000 },
      { kind: 'type', process: 0 },
    ],
  },
  {
    name: "v2 1.1 a reload while the standby's prompt hook still runs: the use counts, and the new load takes the session",
    steps: [{ kind: 'reloadLateHook', process: 0 }],
  },
  {
    name: 'v2 4.1 a /clear reaches only the old load: the new load finds the new session when it registers',
    steps: [
      { kind: 'reloadMissClear', process: 1 },
      { kind: 'feishu', process: 1 },
    ],
  },
  {
    name: 'the mod installed in a terminal opened earlier than the holder was last used: it stands by',
    steps: [
      { kind: 'openWithoutMod', into: 1 },
      { kind: 'wait', ms: 60_000 },
      { kind: 'type', process: 1 },
      { kind: 'wait', ms: 1000 },
      { kind: 'on', process: 2 },
      { kind: 'feishu', process: 1 },
    ],
  },
  // The fourth review of the mod (review-mod-4 REVIEW.md, by finding).
  {
    name: 'r4 2 the holder turns its mod off while a message from Feishu is being submitted: it ends unknown, not confirmed',
    steps: [
      { kind: 'feishu', process: 1 },
      { kind: 'wait', ms: 500 },
      { kind: 'off', process: 1, leaveLost: false },
    ],
  },
  {
    name: 'r4 2 as above, then the mod is turned on again 5 s later',
    steps: [
      { kind: 'feishu', process: 1 },
      { kind: 'wait', ms: 500 },
      { kind: 'off', process: 1, leaveLost: false },
      { kind: 'wait', ms: 5000 },
      { kind: 'on', process: 1 },
    ],
  },
  {
    name: 'r4 5 p1 used, its mod off, the clock set back an hour, p0 used, p1 on again: p0, used last, keeps it',
    steps: [
      { kind: 'type', process: 1 },
      { kind: 'wait', ms: 1500 },
      { kind: 'off', process: 1, leaveLost: false },
      { kind: 'wait', ms: 1500 },
      { kind: 'skew', ms: -3_600_000 },
      { kind: 'type', process: 0 },
      { kind: 'wait', ms: 1500 },
      { kind: 'on', process: 1 },
      { kind: 'wait', ms: 1500 },
      { kind: 'feishu', process: 0 },
    ],
  },
  {
    name: 'r4 6 the bridge restarts with its store while the holder’s start is on the wire: the message still runs once',
    steps: [
      { kind: 'type', process: 1 },
      { kind: 'feishu', process: 1 },
      { kind: 'restart', keep: true },
      { kind: 'type', process: 0 },
    ],
  },
  {
    name: 'r4 8 a reload during a /clear, the clock set back, a /resume into the other session: usedAt never runs back',
    steps: [
      { kind: 'reloadInClear', process: 0 },
      { kind: 'skew', ms: -3_600_000 },
      { kind: 'resume', process: 0, into: 1 },
    ],
  },
  {
    name: 'r4 8 both used, a reload during a /clear, a /resume back: usedAt never runs back',
    steps: [
      { kind: 'type', process: 0 },
      { kind: 'type', process: 1 },
      { kind: 'reloadInClear', process: 1 },
      { kind: 'resume', process: 1, into: 0 },
    ],
  },
  {
    name: 'r4 the only terminal on the session turns its mod off; Feishu sends: answered as not run; on again, it runs',
    steps: [
      { kind: 'exit', process: 0 },
      { kind: 'wait', ms: 2000 },
      { kind: 'off', process: 1, leaveLost: false },
      { kind: 'feishu', process: 1 },
      { kind: 'wait', ms: 2000 },
      { kind: 'on', process: 1 },
      { kind: 'wait', ms: 2000 },
      { kind: 'feishu', process: 1 },
    ],
  },
  {
    name: 'r4 the only terminal turns its mod off with a message queued behind a running one: both end, neither waits',
    steps: [
      { kind: 'exit', process: 0 },
      { kind: 'wait', ms: 2000 },
      { kind: 'feishu', process: 1 },
      { kind: 'feishu', process: 1 },
      { kind: 'wait', ms: 500 },
      { kind: 'off', process: 1, leaveLost: false },
    ],
  },
  {
    name: 'r4 a terminal with its mod off moves to a new conversation, which Feishu sends to: not resumed, rejected',
    steps: [
      { kind: 'off', process: 1, leaveLost: false },
      { kind: 'clear', process: 1 },
      { kind: 'feishu', process: 1 },
    ],
  },
  {
    name: 'r4 a terminal with its mod off moves to another conversation: the session it left may be resumed again',
    steps: [
      { kind: 'exit', process: 0 },
      { kind: 'wait', ms: 2000 },
      { kind: 'off', process: 1, leaveLost: false },
      { kind: 'clear', process: 1 },
      { kind: 'feishu', process: 0 },
    ],
  },
  {
    name: 'r4 a message waits for a background resume; a terminal opens the session with its mod off: rejected',
    steps: [
      { kind: 'exit', process: 1 },
      { kind: 'feishu', process: 0 },
      { kind: 'exit', process: 0 },
      { kind: 'openWithoutMod', into: 0 },
    ],
  },
  {
    name: 'r4 a reboot; the session a message waits on is opened with the mod off: rejected',
    steps: [{ kind: 'feishu', process: 0 }, { kind: 'reboot' }, { kind: 'openWithoutMod', into: 0 }],
  },
  {
    name: 'r4 the paused holder keeps a message while the other turns its mod off; the holder ends: rejected',
    steps: [
      { kind: 'pause', process: 0 },
      { kind: 'off', process: 1, leaveLost: false },
      { kind: 'feishu', process: 0 },
      { kind: 'exit', process: 0 },
    ],
  },
  {
    name: 'r4 withdraw: a message withdrawn while the start for it is on the wire: answered void, never run, not requeued',
    steps: [{ kind: 'feishu', process: 1 }, { kind: 'withdraw' }],
  },
  {
    name: 'r4 withdraw: a message waiting behind a running one is withdrawn: it never runs; the first one does',
    steps: [{ kind: 'feishu', process: 1 }, { kind: 'feishu', process: 1 }, { kind: 'withdraw' }],
  },
  {
    name: 'r4 withdraw: a message for a paused holder is withdrawn; the holder goes on: it never runs',
    steps: [
      { kind: 'pause', process: 1 },
      { kind: 'feishu', process: 1 },
      { kind: 'wait', ms: 1500 },
      { kind: 'withdraw' },
      { kind: 'continue', process: 1 },
    ],
  },
  {
    name: 'r4 withdraw: a message withdrawn, then the bridge loses its store: the message is gone with the queue',
    steps: [{ kind: 'feishu', process: 0 }, { kind: 'withdraw' }, { kind: 'restart', keep: false }],
  },
  {
    name: 'r4 sweep: a terminal moved with its mod off, turned on a minute later: it compares by its process start',
    steps: [
      { kind: 'clear', process: 1 },
      { kind: 'off', process: 0, leaveLost: false },
      { kind: 'wait', ms: 60_000 },
      { kind: 'resume', process: 0, into: 1 },
      { kind: 'on', process: 0 },
    ],
  },
  {
    name: 'r4 sweep: as above within 30 s of the start, the other typed in meanwhile: no use, the other keeps it',
    steps: [
      { kind: 'clear', process: 1 },
      { kind: 'off', process: 0, leaveLost: false },
      { kind: 'resume', process: 0, into: 1 },
      { kind: 'type', process: 1 },
      { kind: 'on', process: 0 },
    ],
  },
  {
    name: 'r4 sweep: a restart keeping the store, then the chosen holder moves and pauses at once: it keeps the session',
    steps: [
      { kind: 'reloadInClear', process: 1 },
      { kind: 'resume', process: 0, into: 1 },
      { kind: 'restart', keep: true },
      { kind: 'clear', process: 0 },
      { kind: 'pause', process: 0 },
    ],
  },
  {
    name: 'r4 sweep: two reloads during prompt hooks: the second late use counts after the first, not as the same one',
    steps: [
      { kind: 'type', process: 0 },
      { kind: 'type', process: 1 },
      { kind: 'reloadLateHook', process: 0 },
      { kind: 'skew', ms: 3_600_000 },
      { kind: 'open', into: 1 },
      { kind: 'reloadLateHook', process: 0 },
    ],
  },
  {
    name: 'r5 1: the first start’s answer lost, the second message sent at once: the new attempt enters first',
    steps: [
      { kind: 'lose', process: 1, request: 'start' },
      { kind: 'feishu', process: 1 },
      { kind: 'feishu', process: 1 },
    ],
  },
  {
    name: 'r5 1: the first start’s answer lost, the second message sent during its backoff: the new attempt enters first',
    steps: [
      { kind: 'lose', process: 1, request: 'start' },
      { kind: 'feishu', process: 1 },
      { kind: 'wait', ms: 500 },
      { kind: 'feishu', process: 1 },
    ],
  },
  {
    name: 'r5 1: messages held across a restart that kept the store are taken in the order listed again (seed 363 at 24)',
    steps: [
      { kind: 'feishu', process: 1 },
      { kind: 'feishu', process: 1 },
      { kind: 'open', into: 0 },
      { kind: 'feishu', process: 1 },
      { kind: 'withdraw' },
      { kind: 'feishu', process: 0 },
      { kind: 'reloadLateHook', process: 0 },
      { kind: 'pause', process: 1 },
      { kind: 'feishu', process: 1 },
      { kind: 'feishu', process: 0 },
      { kind: 'on', process: 2 },
      { kind: 'reloadLateHook', process: 1 },
      { kind: 'restart', keep: true },
      { kind: 'pause', process: 1 },
      { kind: 'wait', ms: 0 },
      { kind: 'type', process: 2 },
    ],
  },
  {
    name: 'r5 addendum: a terminal started with its mod off moves to a session, used later elsewhere; on within 30 s: no use',
    steps: [
      { kind: 'clear', process: 0 },
      { kind: 'openWithoutMod', into: 1 },
      { kind: 'resume', process: 2, into: 0 },
      { kind: 'type', process: 0 },
      { kind: 'on', process: 2 },
    ],
  },
  {
    name: 'r5 addendum: a terminal started with its mod off, never used, another used since; on within 30 s: no use',
    steps: [
      { kind: 'openWithoutMod', into: 1 },
      { kind: 'type', process: 1 },
      { kind: 'on', process: 2 },
    ],
  },
]

/**
 * Sequences that meet a known limit of the design (packages/mod/docs/limits.md): each must break no invariant except as
 * the explorer excuses it by that cause, and must be excused by it, so that a change that fixes or worsens one is seen.
 */
export interface Residual extends Sequence {
  /** What the explorer's excuse says, in part. */
  readonly excuse: string
}

export const RESIDUALS: readonly Residual[] = [
  {
    name: 'r4 sweep: the store lost, then a reload while a prompt hook runs: the use reported late is taken by arrival',
    steps: [
      { kind: 'restart', keep: false },
      { kind: 'wait', ms: 2000 },
      { kind: 'reloadLateHook', process: 0 },
      { kind: 'wait', ms: 4500 },
      { kind: 'feishu', process: 0 },
    ],
    excuse: 'reported late, and until it came',
  },
  {
    name: 'r4 sweep: a reload while a prompt hook runs, between two clock jumps: the late report is not a use on the spot',
    steps: [
      { kind: 'skew', ms: -3_600_000 },
      { kind: 'wait', ms: 1500 },
      { kind: 'reloadLateHook', process: 0 },
      { kind: 'wait', ms: 1000 },
      { kind: 'skew', ms: 3_600_000 },
      { kind: 'wait', ms: 4500 },
      { kind: 'feishu', process: 0 },
    ],
    excuse: 'the clock jumped before it came',
  },
  {
    name: 'r4 sweep: after a restart keeping the store, the chosen holder’s new load is shut out as it moves: it keeps it',
    steps: [
      { kind: 'reloadInClear', process: 1 },
      { kind: 'skew', ms: -3_600_000 },
      { kind: 'resume', process: 0, into: 1 },
      { kind: 'restart', keep: true },
      { kind: 'reloadMissClear', process: 0 },
      { kind: 'continue', process: 0 },
    ],
    excuse: 'could not read the previous load order',
  },
  {
    name: 'r4 sweep: a reload while a prompt hook runs, then the holder leaves: the next is chosen by the uses known',
    steps: [
      { kind: 'open', into: 0 },
      { kind: 'reloadLateHook', process: 0 },
      { kind: 'clear', process: 2 },
    ],
    excuse: 'chosen by the uses the bridge knew',
  },
  {
    name: 'r4 sweep: a reload while a prompt hook runs, a sleep the timers do not count, the clock set back: arrival decides',
    steps: [
      { kind: 'stateFails', process: 1 },
      { kind: 'reloadLateHook', process: 1 },
      { kind: 'sleep', ms: 60_000, timersCountSleep: false },
      { kind: 'skew', ms: -3_600_000 },
      { kind: 'open', into: 1 },
    ],
    excuse: 'whose use was reported late',
  },
  {
    name: 'r5 12: the mod turned on in a terminal opened before the clock was set back takes the session (review seed 1779)',
    steps: [
      { kind: 'openWithoutMod', into: 1 },
      { kind: 'skew', ms: -60_000 },
      { kind: 'open', into: 1 },
      { kind: 'wait', ms: 120_000 },
      { kind: 'on', process: 2 },
    ],
    excuse: 'limits item 10',
  },
  {
    name: 'r5 12: a holder whose leave was lost moves away with its mod off: its messages wait for it (review seed 40785)',
    steps: [
      { kind: 'clear', process: 0 },
      { kind: 'openWithoutMod', into: 0 },
      { kind: 'off', process: 0, leaveLost: true },
      { kind: 'resume', process: 0, into: 1 },
      { kind: 'open', into: 0 },
      { kind: 'feishu', process: 2 },
    ],
    excuse: 'limits item 1',
  },
]
