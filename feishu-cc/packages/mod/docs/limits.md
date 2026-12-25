# What the session ownership design cannot do

The mod and the bridge decide which terminal holds a session by the rules in `src/protocol.ts`. These are the cases
those rules knowingly leave open. The explorer (`test/explore.ts`) excuses a failed invariant only when the world it
plays shows one of these causes, prints the item it used, and the gate pins the seeds that need one
(`test/explore.test.ts`). The fixed sequences in `test/sequences.ts` (`RESIDUALS`) each meet one of them on purpose.

1. **A holder that does not answer needs someone to act.** The holder's process runs but its mod does nothing: the
   process is paused or stuck, the mod crashed, or its `leave` never reached the bridge. Two narrower ways to the same:
   the `leave` was lost when the mod was turned off and the terminal then moved to another conversation with the mod
   off, so the bridge still counts it on this one; or the mod was turned off while a new load's registration was on
   its way, so the `leave` came first and was not taken. The session stays with it until someone types in another
   terminal, or the process recovers or exits. This is the price of never handing a
   session over by mistake. Messages sent to it meanwhile wait only the bridge's limit (30 s by default, protocol
   rule 1), then are answered as not run.

2. **The first holder after the bridge lost its store.** The bridge chooses among the members that register again, by
   the times they report. That may not be the holder from before the loss, but the takeover and the queue were lost
   too, so no command goes to the wrong terminal. If the clock was set back between two uses, the later use reports
   the smaller time and loses.

3. **Uses reported late.** The bridge orders uses by what it hears:
   - Two terminals used within seconds of each other, the first one's report held up by retries: the bridge orders
     them by arrival, not by use.
   - A use reported late across a clock jump of more than `USE_ON_THE_SPOT_MS` (a minute) is not a use on the spot:
     the bridge compares the time reported, which the jump made wrong.
   - A use only the old load heard (a prompt hook still running when the mod reloaded) is reported by the new load
     `LATE_HOOK_MS` (2 s) later, or one round later when the hook is slower, or when a read of `$.state` fails or an
     answer is lost meanwhile. A sleep in between that the timers do not count pushes a late report back by the time
     asleep, whether the use was heard late or made while the bridge was down. Until the report comes the bridge goes
     by the uses it knows: another terminal used meanwhile, one registering again after the bridge lost its store, or
     the next holder chosen when the holder leaves, may take the session, and the late report takes it back. Once taken
     as a use on the spot, it counts as the latest, so a later re-decision (the store lost, a holder leaving) still
     goes by it.

4. **Two processes opened in the same second**, when only the second is known (the fallback when Claude Code's record
   of the process cannot be read): the tie rule decides.

5. **Commands whose confirming instance is gone.** A command confirmed by a load that a reload replaced, by a load whose
   mod was turned off, or by a process that exited may or may not have run: Claude Code stops what such a load had
   waiting, its result included. The bridge holds it unknown and tells the person; it never sends it again unless the
   same instance registers again without it.

6. **A new load shut out by an older one.** A new load that cannot read the previous load order (`$.state` could not
   be read, or a move emptied it in the very moment of the reload) while the clock was set back by more than the time
   between the two loads gets a smaller load order than the old load, and the bridge answers it `replaced`. The
   process then has no working mod until it is restarted and the clock has passed the old order, or the bridge loses
   its store. The status line says so (`replaced`) when `$.state` can be read then. What the old load confirmed and
   never reported stays confirmed at the bridge, since the old load still runs as far as the bridge can tell. A load
   order taken from a monotonic clock would remove this case; see the post-merge candidates of the fourth review round.

7. **A move made with the mod off has no time.** A load counts as the process entering its conversation when its
   first hook finds no prompt or command there yet (measured: a start, `--resume`, the picker, a first prompt given
   on the command line, a background session; a load made by `/reload-plugins` or the `/plugin` menu finds that
   command's id). Turning the mod on is such a command, so a load that finds nothing in `$.state` after a move made with
   the mod off (a `/clear` or `/resume` typed then) cannot tell when the process got there: nothing records it. It
   takes the process start instead, and the bridge compares by that. The terminal may then stand by though it was the
   one used last there; typing in it takes the session back. When the mod's files are rewritten, with `$.state`
   failing to write, before anything was typed in the conversation: Claude Code reloads the mod with no prompt id, and
   that reload passes for the process entering the conversation. Measured for a module saved under `--plugin-dir`; an
   install rewriting the files of an installed mod (`src/install.ts`) may reload it the same way, but that was not
   measured.

8. **Two loads writing `$.state` at once.** Each load reads before it writes, which narrows the window, but `$.state`
   has no compare-and-set, so one write can still go over the other.

9. **A message queued again after a later one ran.** The terminal takes a session's messages in the order they were
   sent, a message queued again standing where it stood (protocol rules 5 and 14). The bridge cannot hold a later
   message back behind one another instance may be running, though, so a message queued again only after a later one
   was confirmed runs after it: a command that met a `/clear` (`sessionLeft`), a confirmed command its instance's
   registration does not list, or a command whose start got no answer and that is asked again after the session
   changed hands. The explorer excuses such an order (invariant 7) by that cause.

10. **The mod turned on in a terminal opened before the clock was set back.** Its `usedAt` is the process start
    (item 7), read before the clock went back, so it may be later than a use another terminal made since on the
    clock set back: turning the mod on then takes the session from the terminal in use. Typing there takes it back.
    The explorer excuses it by that cause. Removing it would need the bridge to keep such a registration's `usedAt`
    below every other member's (protocol rule 2), which this round leaves alone.
