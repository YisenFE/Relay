// The local interface between the mod and the bridge: HTTP/1.1 over the bridge's Unix socket, every request a POST
// with a JSON body. Every message is declared here once, as a reader; the mod and the bridge both import this module
// (the bridge as `@feishu-cc/mod/protocol`), so the two sides cannot drift. It lives in the mod because a mod may import
// only files inside its own folder (measured: `claude plugin validate` and the loader both refuse a path outside it).
// Runs in the mod's environment as well as in Node: standard JavaScript only.
//
// The words. A session is one conversation, named by its session id. A process is one running Claude Code; it is on
// one session at a time (a /clear, /resume or /branch moves it to another). An instance is one load of the mod in a
// process, named by its instance id; a reload of the mod, or turning it off and on, makes a new one in the same process.
// A member of a session is a process the bridge knows is on it; the holder is the member the bridge gives the session
// to, through that process's newest instance: commands go to the holder alone, and the session's state comes from it
// alone. The other members stand by. A use is the person using a process on a session: a prompt entered at that
// terminal, /feishu typed there, the process opening the session (a load of the mod counts as opening it when its first
// hook finds no prompt or command yet on the session in the process: `$.session.info()` has no `promptId`), or the
// process moving to it (a /clear or /branch whether typed there or sent from Feishu, a /resume typed there). Nothing else is: not a reload, not turning
// the mod off and on, not a turn the bridge sent. `usedAt` is when a process was last used on a session, in ms since the epoch;
// `useSeq` counts the uses the mod saw in that process. A command is one attempt at a message from Feishu: queued
// again, it is a new attempt with a new id (rules 5 to 8).
//
// What the bridge must do. Written so that a bridge can be built from this comment and the readers below alone;
// e2e/bridge.ts is a reference bridge that keeps the points about the mod, and counts what the mod sends against them.
// It leaves out three that only tell the person in Feishu: the limit on waiting messages and answering new ones at once
// for a holder judged not answering (1), and withdrawing what is queued when a turn is interrupted (8); it has the
// `withdraw` they are made of. Where the rules leave a choice to the bridge's policy, they say the default (the
// reference bridge keeps the defaults, in one place: the bridge's src/plugins/claude-code/members.ts).
//
//  1. Members and the holder. A registration (POST /sessions) makes its process a member of the session, or updates the
//     member; members are keyed by process (17), never by instance. A member is eligible while its process runs, it is
//     still on the session (it registered no other one since, 10) and it did not leave (11); only an eligible member
//     can hold the session. A member is present while its process runs and is still on the session, whether it left or
//     not. A member that left registers nothing more, so read where its process is from Claude Code's record of it,
//     `<configDir>/sessions/<pid>.json` (the registration's `configDir`), whose `sessionId` follows the process to
//     another conversation with the mod off too (measured, Claude Code 2.1.337). The file is Claude Code's own and not
//     documented: one that cannot be read or does not name a session counts as the process still being on the session,
//     so that a doubt never forks the conversation. A process those records show on the session is present too when it
//     is no member: one that moved there with its mod off, or one without the mod; read every
//     `<configDir>/sessions/*.json` of the config dirs the bridge installed the mod into and of those registrations
//     named (kept, 18). A record whose `procStart` is not the start read for its pid now (17) is stale, left by a process
//     that is gone and whose pid another one has: it shows nothing (macOS: Claude Code writes `procStart` as the text of
//     `ps -o lstart=` in UTC, measured; where it is not known to be read alike, take the record as current). The holder is the eligible member with the
//     latest `usedAt` (2); on a tie the holder stays, or else the member that registered first. Only firm evidence
//     changes who is eligible: a member whose process runs but sends nothing (paused, stuck, its mod turned off
//     unheard) keeps the session; its messages wait, within the limit below, and tell the person in Feishu that the
//     terminal is not answering. A member becomes the holder only by a registration the bridge accepts, since that
//     carries the session's state (activity, turn, events seq, unfinished commands): when the choice changes, answer
//     the chosen member's poll `register` at once (4), and until its registration comes the session is handed over:
//     list no command, apply no event, and hold its activity and turn unknown. A chosen member that never registers is
//     a holder that does not answer: choose nobody else meanwhile, and let a use of another member take the session as
//     ever. Before choosing, and before saying a session has no eligible or no present member, check the candidates'
//     processes (17). A session with no present member may be resumed in the background. One with no eligible member
//     but a present one, a terminal whose mod was turned off still on it, must not be: resuming it would write the
//     conversation from two processes. Do not queue its messages either: answer each in Feishu as not run, saying the
//     conversation is open on the computer with feishu-cc turned off there, to turn it back on or close that terminal
//     and send again; treat the messages queued and not yet handed out when that came about (the leave, 11, or the last
//     eligible member ending) the same way. Nothing need announce that: a holder can end while paused, and a terminal
//     with its mod off can arrive on the session; while messages are queued, check every LIVENESS_CHECK_MS, and again
//     before resuming a session in the background. A holder that does not answer but never left is still eligible: its
//     messages wait, as above. A message waits only for what ends by itself: the turn running in the session, a
//     handover (until the chosen member registers), a move the bridge sent (a /clear or /branch, until the process
//     registers its new session, 9), or a holder that does not answer (its process runs, its polls stopped coming).
//     Policy, by default: in the last three it waits at most 30 s, then it is answered in Feishu as not run, with a
//     resend, and new messages for a holder judged not answering are answered so at once until it answers again; behind
//     a running turn it waits for the turn to end. That limit decides only what becomes of waiting messages, never who
//     holds the session: nothing timed counts for that (17). A message that waited past it is withdrawn (8). Policy, by
//     default: when the holder's process ends, or it leaves the session, or its mod is turned off, the eligible member
//     used last holds next; turning the mod back on compares by the `usedAt` the member had. Answer a registration
//     `holder` (with the takeover, the link of the topic and the member's `usedAt`) when the registering member is the one chosen; `standby`
//     (with its `usedAt`, and the holder's pid and the takeover while there is a holder) when another is; `replaced`
//     when its instance is not the process's newest (16). Answer the same registration sent again the same way: it
//     changes nothing more (2).
//  2. Uses. A member's `usedAt` starts at its first registration's and only grows. The mod sends `fresh: true` when the
//     registration carries a use the bridge did not adopt yet (the first registration after the process opened or
//     moved to the session, a use while standing by, a use the bridge answered as not adopted), with `useSeq` naming
//     its latest use and `observedAt` the wall clock when it happened. Keep each member's highest adopted `useSeq`. A
//     registration with `fresh: true`, a `useSeq` above the adopted one and an `observedAt` within USE_ON_THE_SPOT_MS
//     of your clock when it arrives is a use as it happens: set the member's `usedAt` to the later of the reported one
//     and one more than any other member's, so that the use takes the session whatever the machine's clock did. Any
//     other registration (sent again, `fresh: false`, or a use held up longer, as by a bridge that was away) only raises
//     `usedAt` to the reported one. Either way the adopted `useSeq` rises to the registration's. A `used` event (3) from
//     the holder with a `useSeq` above the adopted one is a use as it happens too: set `usedAt` to the later of the
//     reported one and one more than any other member's, those that left included (a member whose mod was turned off
//     may have been used after the holder, and the clock may have been set back since); one sent again only raises it.
//     The mod keeps the `usedAt` an answer carries, and sends it in later registrations.
//     What the bridge may count on: the mod registers when it has no answer for the session it is on, when a poll
//     answers `register`, or when it has a use not adopted. A failing instance registers again with what it had, so
//     it never takes the session from a member used since. `useSeq` of an instance never runs back; nor does its
//     `usedAt` while its process stays on one session. A move to another session starts `usedAt` again from the time of
//     the move: the process is a new member there (10), and a time carried from the session it left could put it ahead
//     of a member used after it, once the clock was set back.
//  3. Events. Each instance numbers its events 1, 2, 3, ... in the order they happened, across every session it is on,
//     and sends them in that order, one session per request, only while it holds the session. A request whose answer is
//     lost is sent again whole: drop every event whose `seq` is not above the highest taken from that instance. A `seq`
//     more than one above it means events were lost: more than MAX_WAITING waited while the bridge was away (the oldest
//     went), or the bridge refused a request (the mod drops events answered with anything but 200). After a
//     registration the next event is above the registration's `seq`: events at or below it that have not arrived never
//     will, and that is no loss, since the registration's snapshot (activity, turn) replaces them. Events after a
//     registration may repeat what its snapshot says (the turn that runs, starting): apply each so that applying it
//     twice changes nothing. The highest `seq` taken from an instance only grows: after a restart it is the larger of
//     the events taken since and the next registration's `seq`. Answer every events request 200, and apply its events
//     only when it comes from the holder's newest instance; take anyone else's and ignore them. A `used` event is the
//     holder used (2); one from an older instance of the holder's process (a hook still running in it after a reload)
//     counts for the holder too. Say in the answer whether a `used` event of the request was adopted (`used`, with the
//     adopted `useSeq` and `usedAt`); the mod registers a use that was not.
//  4. Polls. POST /sessions/{id}/poll comes from every member's newest instance, holder or not, with the role it
//     believes it has. Answer `holder` (the takeover, the link of the topic, and the commands not yet confirmed, in the
//     order their messages came, 14) to the holder, `standby` (the
//     holder's pid and the takeover while there is a holder) to the other members, `register` to the member chosen and
//     not yet registered (1) and to an instance the bridge does not know on the session (it restarted without its
//     store, or the process left the session), and `replaced` to an instance that is not its process's newest (16).
//     Answer at once when the role differs from the one the poll believes, when the holder's `takeover` or `topicUrl` is not
//     what the bridge holds, or when one of the holder's commands is not in `held`; otherwise hold the poll for up to
//     POLL_HOLD_MS, answering as soon as one of those changes. `running` lists the commands the instance runs now,
//     whatever its role (15). Its results come beside the polls, never in their way, so a poll is never late because a
//     `done` is slow. Two delays of the mod's own show only to a bridge that answers wrongly: a poll answered at once
//     with nothing new is followed by the next a second after it went, and after a failed request (no answer, or not
//     the protocol) the mod waits 1, 2, 4 s, then BACKOFF_CAP_MS each time, before it registers again (a minute when
//     the bridge refuses its token or version, 12). The same backoff follows a registration answered `unverified` (17), a poll answered
//     `register` right after the registration it took as the holder's, and one answered so again after the
//     registration that answer brought (once is a handover between the registration and the poll; twice in a row is a
//     bridge that cannot keep the member).
//  5. Confirming. Answer `start` 200, always, with a decision. `execute` only when the asking instance is the newest
//     instance of the holder of the session the command is queued on (not handed over, 1), and nobody confirmed the
//     command. `void` in every other case; it is final for that id, which is never listed again (8). Whenever the
//     command was not confirmed by another instance and the bridge did not withdraw it (8), queue the message again as
//     a new attempt, where it stood in the queue: the asking instance may have confirmed it and not reported it (the
//     mod asks again only when no answer came, so it ran nothing, whatever its role is now), or nobody confirmed it
//     (the instance left the session, or lost it, before it asked, and will not take that id again). Nothing else is
//     needed to decide, so nothing about who a command was listed to has to survive a restart (18). A `void` names in
//     `again` the attempt the message stands as now when that is another one, queued and not yet confirmed: the one just
//     queued, or one queued before (the mod asks once more when the answer to a `void` was lost); none when the message
//     was not queued again (withdrawn, confirmed by another instance, unknown). The mod keeps the command's place in its
//     session lane for that attempt (14). Anything but a 200 with a decision makes the mod ask again shortly, whether or
//     not it still holds the session.
//  6. Results. A `done` may come more than once, and the same result may also come as `finished` in a registration's
//     `unfinished`: take the first, acknowledge every one, from whoever sends it (the holder or not, replaced or not).
//     A command whose confirming instance is gone (its process ended, 17, a newer load replaced it, 16, or its mod was
//     turned off, 11) is unknown: it may or may not have run. A `done` for it is the truth about it: record it. Unless
//     its own instance registers again without it (7), never send an unknown command again, nor its message as a new
//     attempt: tell the person in Feishu that it may or may not have run, and that the terminal's transcript says
//     which. A command confirmed by a member that lost the session stays confirmed: that instance still runs and
//     reports it. `sessionLeft`: nothing ran, because the process had left the session or Claude Code no longer took
//     commands there (as when it exits): queue the message again as a new attempt, with a new id, on the session it was
//     queued on; who runs it there is the bridge's routing as for any queued message (1). `stale`: the abort found its
//     turn over. `dialog`: the slash command opened a dialog in the terminal (a picker, a confirmation), and only the
//     person at the computer can finish it there; nothing more comes for that command. Tell the person in Feishu to go
//     to the terminal. The session waits on the person while the holder's latest activity event, or its registration,
//     says `waiting`: a dialog open (`dialog open`), a question, a permission, a plan approval. That comes from the
//     activity alone: the mod reports `dialog` only for a dialog it reported as `waiting` (that event may still arrive
//     after the result), so a `dialog` result starts no wait, and one that comes after the event that closed the dialog
//     (its first answer lost) must not start one again.
//     Until the session no longer waits (an activity event, or the holder's next registration, says it is idle or busy
//     again; or another member holds the session, or none does), send no new submit or slash command: answer each in
//     Feishu as not run, saying that a dialog is open in the terminal, to close it there and send again, or pointing to
//     where the question can be answered. Commands listed before are not affected: the mod's session lane holds them
//     until the session no longer waits. Aborts are not held up.
//  7. Reconciling. A registration's `unfinished` lists every command the instance confirmed and has not reported:
//     `confirming` (its start went out and the answer did not come back), `running`, `finished` with its result
//     (taken as reported, 6). Every command the bridge holds as confirmed by this same instance, unknown ones included,
//     that is not listed was never started by it: queue it again as a new attempt (8). A new instance knows nothing of
//     an old one's. Of a replaced instance's registration (16), take only the `finished` results.
//  8. Commands. An id names one attempt. A command queued again (5, 6, 7) is a new attempt with a new id (the inbound
//     key and the attempt number), and the old id is done with. An id the bridge voided, that was reported, or that a
//     new attempt replaced is never listed again; the mod ignores it if it is. Ids are unique across sessions: a
//     `done`, or an entry of `unfinished`, names one alone. Withdrawing: the bridge may take back a message while its
//     latest attempt is one nobody confirmed, which then runs nowhere; find that attempt from the message, whichever of
//     its ids the person's action names (the one first sent, before it was queued again): the person cancelled it in Feishu (or recalled the message), it
//     waited past its limit (1), or the turn was interrupted: every message queued on the session when the bridge
//     accepts the person's interrupt is withdrawn before the abort is listed, and every one queued when the events say
//     a turn ended aborted that the bridge did not abort itself (Esc pressed in the terminal). List it no more; answer
//     a `start` for it `void`, and do not queue it again (5). A confirmed command is not withdrawn: it may be running;
//     tell the person it was sent already. The mod forgets a held command no longer listed, and runs none answered
//     `void`. An abort is never queued again: answered `void`, or found stale, it is dropped (its turn is one process's
//     own, and another holder has no such turn). Policy, by default: an abort is listed no longer than 30 s after the
//     interrupt was accepted, the limit of 1, so that a holder that comes back later does not end the turn running
//     then.
//  9. Slash commands from Feishu. Refuse, without sending them, `/resume` in any form and by any of its aliases
//     (`RESUME_ALIASES`; it moves the process to a conversation another topic may hold), and the commands known to
//     open a dialog when sent without arguments (such as `/model`): only the person at the terminal could close the
//     dialog. (The bridge may let the person choose in Feishu, and send the command with its argument.) Compare names in lower case, without the spaces around them. `/clear` (or its aliases `reset`, `new`) and
//     `/branch` sent as `slash` commands run (measured: no dialog; the call returns within a second, or once a turn
//     that runs ends): the mod reports `ran`, and the same process then registers a new session (10). The protocol
//     does not say which session the topic, or the takeover, follows: the bridge sees the same process leave one
//     session and register another, and that is all it needs. The lists are below, beside the constants:
//     `RESUME_ALIASES` and `DIALOG_WITHOUT_ARGUMENTS`, which `refusedFromFeishu` refuses, and `SESSION_MOVING`, the
//     commands that move the process (`movesSession`).
// 10. Leaving. A process that registers another session has left the one it was on (/clear, /resume and /branch,
//     typed or sent as in 9; a /branch says `session.end` with reason `resume`): it is no longer a member there, and if
//     it held it, what the bridge knew of that session's activity and turn no longer holds; choose again (1). The mod
//     tells no command apart: every move is a leave and a registration. Its instances may still send that session's
//     `done`s: record them (6).
// 11. Ends. A session is open while a member's process runs: `session.end` is a hint, never the proof. `clear` and
//     `resume`: the process moves to another session (10). `prompt_input_exit` and `logout`: the process is about to
//     exit. `other`: not necessarily an exit (`claude stop` sends it; so, Claude Code says, does a restart of its
//     terminal UI). `unload`: the mod was turned off in a process that goes on; its instance sends POST
//     /sessions/{id}/leave first, then nothing more (measured: Claude Code stops what the unloaded instance still had
//     waiting, a command's result included). Mark the member left, so that it is not eligible (1) though it may still
//     be present, when the leave comes from the process's newest instance (an older one's late leave must not shut out
//     a newer load), whatever comes again, and hold what that instance confirmed and never reported unknown (6), as for
//     a process that ended; ignore the leave from anyone else. A later registration of the process clears the mark. A
//     reload of the mod sends no `session.end` (measured), so no leave. A leave that never arrived leaves the member
//     eligible and not answering (1): its messages wait within the limit there; tell the person in Feishu.
// 12. Hello. Answer POST /hello 200 with your own protocol version, whatever the mod's: the mod refuses a version it
//     does not speak and tells the person to reinstall. Every endpoint answers 401 to a token that is not this
//     installation's.
// 13. /feishu. Answer POST /terminal-command 200 with one line, whoever sends it. It changes nothing about who holds:
//     the person typing /feishu is using that terminal, and the mod sends the line only once that use was adopted (by
//     a `used` event's answer, or a registration's).
// 14. Time limits and order. The mod gives up on a call after CALL_TIMEOUT_MS, and on a poll after POLL_TIMEOUT_MS: a
//     held poll is answered within POLL_HOLD_MS, everything else at once. An answer that comes after the mod gave up is
//     never taken (5 counts on it). Handle each instance's requests in the order they arrive, and do not let one that
//     arrived later overtake it (an asynchronous step before handling a start or a registration, a store or a lock,
//     must keep that order): the mod sends a start again, or a registration, only after the one before it got an
//     answer or was given up, so arriving in order means handled in order. Rule 5 (a start asked again ran nothing)
//     and rule 7 (what a registration does not list was never started) both count on it: a start overtaken by its own
//     retry would run twice, and a registration handled after a later start would queue that command again.
//     What the bridge may count on for order: the mod hands Claude Code a session's submits and slash commands in the
//     order the holder's polls list them (4), a slash command alone, and asks about one only once each listed before it was confirmed,
//     answered `void` with nothing in `again`, or listed no more. Answered `void` with an `again`, it keeps the place
//     for that attempt until a poll lists it there, or a poll sent after the answer does not list it (it was not this
//     instance's, or it was withdrawn); a command whose start got no answer keeps its place until it is asked again. A
//     registration taken as the holder's drops what the instance held, which waits for the next listing. What the
//     order cannot keep: a message queued again only after a later one was confirmed (a `sessionLeft`, 6; a confirmed
//     command a registration does not list, 7; a start asked again after the session changed hands, 5) runs after it.
// 15. Stuck commands. The mod cannot tell a command that takes long from one Claude Code never finishes; the bridge
//     sees both from outside. Count from the moment the bridge answered `execute`: a command still listed in the polls'
//     `running` since then has not returned in the terminal. Judge by `running`, not by how long the command has been
//     confirmed: a confirmed command whose answer was lost is not running, and stays confirmed until the mod asks again,
//     which it does for a slash command only once no turn runs (a whole turn, maybe). A submit returns as soon as its prompt entered the
//     session: at once with no turn running, else when the tool calls under way end, which may take long and is no
//     fault of the terminal's; a slash command may run for minutes (/compact). Past a minute for a submit with the
//     session not busy, or a few for a slash command, tell the person in Feishu that the terminal has not finished it.
//     The mod's session lane takes nothing else while a slash command runs, so messages for the session wait as behind a running turn (1): the terminal
//     still answers its polls, so this is not a holder that does not answer, and the 30 s limit does not apply; the
//     person may withdraw them (8).
// 16. Loads. Each instance sends its `loadSeq`: the larger of the process's previous load's plus one and the wall
//     clock when it loaded. In a process, the instance with the largest `loadSeq` is the newest (on a tie, the one that
//     registered later); answer an older one's registrations and polls `replaced`, its starts `void`, and record its
//     dones. The newest takes the process's member over as it is (its role, `usedAt`, adopted `useSeq`); what an older
//     one confirmed and never reported is unknown. An instance answered `replaced` never registers or polls again. One
//     that registers before it heard may carry a use: answer it `replaced`, adopt the use (2) for its process's member
//     on that session if there is one, and never make a member for it, nor make it the newest again.
// 17. Processes. Read each process's start yourself, from the pid (Linux: field 22 of /proc/<pid>/stat; macOS:
//     kern.proc.pid, or `ps -o lstart=` run with TZ=UTC and LC_ALL=C and compared as text, not parsed: its text follows
//     the time zone and the locale, so without them a change of either makes every process read as another): a member's
//     process runs while a process with that pid runs with the start read when it registered. kill(pid, 0) failing with
//     EPERM still runs; a zombie (exited, not yet reaped) has ended. A read that fails (ps could not run, the process
//     table could not be read) says nothing: keep what was judged before, and read again at the next check. A
//     registration whose process cannot be read, or that finds no process with its pid (it just sent the registration,
//     so it is out of the bridge's sight, as in another pid namespace), makes no member: answer it `unverified`, and
//     the mod tries again with its backoff, saying so on its status line. Check every member when the bridge starts, the holder and a chosen
//     member every LIVENESS_CHECK_MS, and the candidates before choosing (1); a real bridge reads them on the spot
//     (macOS: kern.proc.pid takes about 0.013 ms a read), or else without blocking its requests. Nothing timed counts: a process runs or it does not (the limit on waiting messages, 1, decides
//     nothing here).
// 18. Store. Keep the members (process, config dir, newest instance and its `loadSeq`, `usedAt`, adopted `useSeq`,
//     left), the config dirs registrations named (1), the holder, each session's takeover and the queue (each command's id, session, place, state and confirming
//     instance) in one store, and change them in one transaction: a restart that kept the queue but not the holder
//     would run a message in a terminal nobody uses. Nothing else need survive a restart. The config dirs the bridge
//     installed the mod into (1) are not in the store: they are the install configuration, written by the install
//     step, so they are still there after a restart and after the store is lost. After a restart, the stored holder
//     is chosen, not registered (1): the session's activity, turn and events seq came with its registration and are
//     gone, so list it nothing until it registers again, which the mod does within its longest backoff (BACKOFF_CAP_MS)
//     of the bridge coming back. A bridge that lost its store knows no member: every instance registers again (4), and the
//     first holder is the member with the latest `usedAt` among those that come. Wait at least as long as the mod's
//     longest backoff after starting before saying a session has no eligible or no present member (1), so that the
//     members have registered again by then.
// 19. Questions. What the session puts to the person (a choice, a plan to approve, a permission) is asked of the bridge
//     by whoever can hand the answer to Claude Code, the asker: the mod for a choice and a plan, while its `tool.call`
//     hook waits beside the terminal's own dialog; the permission hook's process (`feishu-cc hook permission-request`)
//     for a permission. The asker sends POST /sessions/{id}/questions/{question}/ask with the whole question, again and
//     again under one id: the tool call's, or one the permission hook made up. The bridge holds each as it holds a poll
//     (4), answers it as soon as the person answered in Feishu, and `waiting` after POLL_HOLD_MS or when it lets go
//     early; the asker then asks again (a `waiting` that comes at once, a second after it asked). An ask answered with an
//     answer and asked again (the answer was lost) is answered the same. A question asked while the session is not taken
//     over is held like any other: the person may take the session over while it is open, and is shown it then. `pass`:
//     nobody will answer it in Feishu; ask no more, and leave it to the terminal. An asker that gets no answer goes on
//     asking with the backoff of 4: the terminal's dialog is open all the while, so nothing waits on the bridge.
//     Once the terminal settled the question first, the asker says so with POST
//     /sessions/{id}/questions/{question}/settled, sent again until it is answered. What it says counts, also over an
//     answer given in Feishu meanwhile, which then never reached Claude Code. The permission hook is told nothing when
//     the person allows in the terminal (measured), so the bridge sees that by the session no longer waiting (3), and
//     answers the hook `pass`; when they refuse, Claude Code ends the hook with SIGTERM, and it says `cancelled`.

import {
  flag,
  integer,
  list,
  literal,
  name,
  nullable,
  number,
  object,
  optional,
  type Read,
  type Reader,
  record,
  text,
  union,
} from './reader.ts'

export { parse, ProtocolError } from './reader.ts'

/**
 * The mod and the bridge each refuse a peer of another version (rule 12). Raise it when a reader's shape changes: a field
 * added, removed or changed, a command, a result or a path added; and when the old side doing as before would go wrong
 * (as `loadSeq` counted from another base would). Do not raise it for what only changes the bridge's duties, a constant
 * added, or the wording of a rule. A reader lets extra fields pass (`readObject` in reader.ts), so an optional field
 * added is compatible in fact; it still raises the version, so that no change has to be judged one by one.
 */
export const PROTOCOL_VERSION = 6

/** Every request carries the install token as `authorization: Bearer <token>`; a wrong one answers 401. */
export const AUTHORIZATION = 'authorization'

export function bearer(token: string): string {
  return `Bearer ${token}`
}

/**
 * The mod's longest wait after a failed request: it backs off 1, 2, 4 s, then this (rule 4). A bridge back from a
 * restart has every member registered again within it (rule 18).
 */
export const BACKOFF_CAP_MS = 5000

/** The bridge holds a poll open this long when it has nothing new (rule 4). */
export const POLL_HOLD_MS = 25_000

/**
 * Slash commands known to open a dialog when sent without arguments, which the bridge never sends from Feishu (rule 9):
 * it lets the person choose there. The bridge may grow the list as more are found; one not on it that opens a dialog is
 * reported `dialog` (6).
 */
export const DIALOG_WITHOUT_ARGUMENTS: readonly string[] = ['model', 'effort']

/**
 * The other names Claude Code takes `/resume` by (measured: 2.1.353 resolves `continue` to `resume`). The end-to-end run
 * checks them through Claude Code's own resolution: a hook on `command.run` that does not call `next` sees each name of
 * this list and of `SESSION_MOVING` resolved, and fails when one resolves otherwise. It can check only the names known;
 * a new alias is found only by trying names.
 */
export const RESUME_ALIASES: readonly string[] = ['continue']

/**
 * The slash commands that move the process to another session when sent from Feishu (rule 9): `/clear` with its aliases
 * `reset` and `new` (measured: resolved to `clear` before any hook sees them), and `/branch`. Not `/fork`: it copies the
 * conversation into a new background session and stays on its own (measured, 2.1.353).
 */
export const SESSION_MOVING: readonly string[] = ['clear', 'reset', 'new', 'branch']

/** Whether a slash command moves the process to another session (rule 9), compared as `refusedFromFeishu` compares. */
export function movesSession(name: string): boolean {
  return SESSION_MOVING.includes(name.trim().toLowerCase())
}

/** Whether the bridge refuses a slash command from Feishu, without sending it (rule 9): its name in any case. */
export function refusedFromFeishu(name: string, args: string): boolean {
  const command = name.trim().toLowerCase()
  if (command === 'resume' || RESUME_ALIASES.includes(command)) return true
  return args.trim() === '' && DIALOG_WITHOUT_ARGUMENTS.includes(command)
}

/** The mod's limit on a call, and on a poll, which covers the hold with room for a slow answer (rule 14). */
export const CALL_TIMEOUT_MS = 10_000
export const POLL_TIMEOUT_MS = POLL_HOLD_MS + 10_000

/** Past this many events waiting for the bridge, the oldest go (rule 3). */
export const MAX_WAITING = 1000

/** A fresh use whose `observedAt` is this close to the bridge's clock when it arrives takes the session at once (rule 2). */
export const USE_ON_THE_SPOT_MS = 60_000

/** How often the bridge checks that the holder's process, and a chosen member's, still run (rule 17). */
export const LIVENESS_CHECK_MS = 2000

// --- paths -------------------------------------------------------------------------------------------------------------

/** The protocol version is agreed in the hello, so the paths carry none. */
export const HELLO_PATH = '/hello'
export const SESSIONS_PATH = '/sessions'
export const TERMINAL_COMMAND_PATH = '/terminal-command'

function sessionPath(sessionId: string): string {
  return `${SESSIONS_PATH}/${encodeURIComponent(sessionId)}`
}

export function pollPath(sessionId: string): string {
  return `${sessionPath(sessionId)}/poll`
}

export function leavePath(sessionId: string): string {
  return `${sessionPath(sessionId)}/leave`
}

export function eventsPath(sessionId: string): string {
  return `${sessionPath(sessionId)}/events`
}

export function startPath(sessionId: string, commandId: string): string {
  return `${sessionPath(sessionId)}/commands/${encodeURIComponent(commandId)}/start`
}

export function donePath(sessionId: string, commandId: string): string {
  return `${sessionPath(sessionId)}/commands/${encodeURIComponent(commandId)}/done`
}

export function askPath(sessionId: string, questionId: string): string {
  return `${sessionPath(sessionId)}/questions/${encodeURIComponent(questionId)}/ask`
}

export function settledPath(sessionId: string, questionId: string): string {
  return `${sessionPath(sessionId)}/questions/${encodeURIComponent(questionId)}/settled`
}

/** A path under /sessions, as the bridge routes it. */
export type SessionRoute =
  | { readonly endpoint: 'poll' | 'events' | 'leave'; readonly sessionId: string }
  | { readonly endpoint: 'start' | 'done'; readonly sessionId: string; readonly commandId: string }
  | { readonly endpoint: 'ask' | 'settled'; readonly sessionId: string; readonly questionId: string }

const SESSION_ROUTE = /^\/sessions\/([^/]+)\/(?:(poll|events|leave)|commands\/([^/]+)\/(start|done))$/
const QUESTION_ROUTE = /^\/sessions\/([^/]+)\/questions\/([^/]+)\/(ask|settled)$/

/** The route of a path under /sessions, ids decoded; undefined for any other path. */
export function sessionRoute(path: string): SessionRoute | undefined {
  const match = SESSION_ROUTE.exec(path)
  if (match === null) return questionRoute(path)
  const [, session = '', endpoint, command = '', step] = match
  const sessionId = decodeURIComponent(session)
  if (endpoint === 'poll' || endpoint === 'events' || endpoint === 'leave') return { endpoint, sessionId }
  return { endpoint: step === 'start' ? 'start' : 'done', sessionId, commandId: decodeURIComponent(command) }
}

function questionRoute(path: string): SessionRoute | undefined {
  const match = QUESTION_ROUTE.exec(path)
  if (match === null) return undefined
  const [, session = '', question = '', step] = match
  const ids = { sessionId: decodeURIComponent(session), questionId: decodeURIComponent(question) }
  return { endpoint: step === 'ask' ? 'ask' : 'settled', ...ids }
}

// --- shared parts ------------------------------------------------------------------------------------------------------

/** What the session is doing, as `session.state` says; only `waiting` says on what (`waitingFor`). */
export const activity = union('status', {
  idle: {},
  busy: {},
  waiting: { waitingFor: optional(text) },
})
export type Activity = Read<typeof activity>

/** The main loop's running turn: the id `turn.start` minted and the prompt it is on, which names it in the transcript. */
export const turn = object({ turnId: name, promptId: optional(name) })
export type Turn = Read<typeof turn>

/**
 * What a command came to. `accepted` and `dropped`: a submit entered the conversation, or Claude Code refused it.
 * `ran`: a slash command finished, with its output text if it printed any. `dialog`: a slash command opened a dialog in
 * the terminal, where it finishes; nothing more is reported for it. `aborted`, or `stale` when the turn an abort named
 * was over. `sessionLeft`: not run, because the process had left the session it was given on, or Claude Code no longer
 * took commands in it (rule 6); the bridge queues it again as a new attempt. `unsupported`: this mod
 * cannot run it. `failed`: Claude Code threw.
 */
export const commandResult = union('outcome', {
  accepted: {},
  dropped: { reason: text },
  ran: { text: optional(text) },
  dialog: {},
  aborted: {},
  stale: {},
  sessionLeft: {},
  unsupported: { reason: text },
  failed: { error: text },
})
export type CommandResult = Read<typeof commandResult>

/** A command this instance confirmed, or asked to, and has not reported (rule 7). */
export const unfinished = union('phase', {
  confirming: { id: name },
  running: { id: name },
  finished: { id: name, result: commandResult },
})
export type Unfinished = Read<typeof unfinished>

// --- hello -------------------------------------------------------------------------------------------------------------

/** `POST /hello`, before every registration: the bridge answers its own protocol version, and the mod refuses another. */
export const helloRequest = object({ protocol: integer, modVersion: name })
export type HelloRequest = Read<typeof helloRequest>

export const helloResponse = object({ protocol: integer, bridgeVersion: name })
export type HelloResponse = Read<typeof helloResponse>

// --- registration ------------------------------------------------------------------------------------------------------

/** A background session is told apart by `CLAUDE_JOB_DIR`, whose last part is its short id. */
export const launch = union('kind', {
  terminal: {},
  background: { jobId: name },
})
export type Launch = Read<typeof launch>

/** `POST /sessions`: this instance's process is on the session, a member of it (rule 1). */
export const registration = object({
  sessionId: name,
  instanceId: name,
  /** When the person last used the process on the session, in ms since the epoch, as the mod keeps it (rule 2). */
  usedAt: integer,
  /** The latest use the mod saw in the process (rule 2). */
  useSeq: integer,
  /** Whether the registration carries a use the bridge did not adopt yet (rule 2). */
  fresh: flag,
  /** With `fresh`: the wall clock when that use happened (rule 2). */
  observedAt: optional(integer),
  /** Which load of the mod in the process this instance is: the newest has the largest (rule 16). */
  loadSeq: integer,
  transcriptPath: name,
  cwd: name,
  /** The Claude Code process (`CLAUDE_PID`), which the bridge watches to tell whether the session is still open. */
  pid: integer,
  launch,
  /** The configuration directory the mod was installed into, checked against the transcript path. */
  configDir: name,
  /** `CLAUDE_CONFIG_DIR` as the process has it, null when unset: a resume of the session sets it back the same. */
  configDirEnv: nullable(text),
  claudeVersion: name,
  modVersion: name,
  /** What the session is doing and its running turn, read after event `seq` (rule 3). */
  activity,
  turn: optional(turn),
  seq: integer,
  unfinished: list(unfinished),
})
export type Registration = Read<typeof registration>

/**
 * `holder`: this instance holds the session, whether it is taken over, and the link that opens its topic in Feishu once
 * it has one. `standby`: another member holds it, in the
 * process `holderPid`, or nobody does yet. `replaced`: a newer load of the mod in this process is the one the bridge
 * counts (rule 16). `usedAt`: the member's, as the bridge keeps it (rule 2).
 */
export const registrationResponse = union('kind', {
  holder: { takeover: flag, topicUrl: optional(text), usedAt: integer },
  standby: { usedAt: integer, takeover: optional(flag), holderPid: optional(integer) },
  replaced: {},
  unverified: {},
})
export type RegistrationResponse = Read<typeof registrationResponse>

// --- commands ----------------------------------------------------------------------------------------------------------

/**
 * What the bridge asks of the session; each is confirmed with `start` before it runs. `submit`: a message, entered as
 * the person's own prompt, as their Enter in the terminal would: in the running turn once the tool calls under way end,
 * or at once with none running. `slash`: `/name args`, run once no turn runs. `abort`: end the turn `turnId`, if it is
 * still running, at once.
 */
export const command = union('kind', {
  submit: { id: name, text },
  slash: { id: name, name, args: text },
  abort: { id: name, turnId: name },
})
export type Command = Read<typeof command>

/**
 * A command read on its own, so that one this mod cannot read never holds up the rest. `id` is kept when it can be
 * read, so the bridge can be told the command is unsupported instead of sending it again forever.
 */
export type Delivered =
  | { readonly ok: true; readonly command: Command }
  | { readonly ok: false; readonly id: string | undefined; readonly reason: string }

export function readCommand(value: unknown, path: string): Delivered {
  try {
    return { ok: true, command: command(value, path) }
  } catch (error) {
    return { ok: false, id: idOf(value), reason: (error as Error).message }
  }
}

function idOf(value: unknown): string | undefined {
  const id = typeof value === 'object' && value !== null ? (value as Record<string, unknown>)['id'] : undefined
  return typeof id === 'string' && id !== '' ? id : undefined
}

const delivered: Reader<Delivered> = readCommand

/**
 * `POST /sessions/{id}/poll`, from every member's newest instance. `role`: what it believes it is. `takeover`: whether
 * it shows the session as taken over. `topicUrl`: the topic's link, as it was given it. `held`: the commands it has and has not seen confirmed (a slash command kept while
 * a turn runs, one whose start is out). `running`: the commands it confirmed that have not returned in the terminal
 * yet (rule 15). Rule 4 says when to answer.
 */
export const pollRequest = object({
  instanceId: name,
  role: literal('holder', 'standby'),
  takeover: flag,
  topicUrl: optional(text),
  held: list(name),
  running: list(name),
})
export type PollRequest = Read<typeof pollRequest>

/**
 * `holder`: this instance holds the session; whether it is taken over, the link of its topic, and every command of it not yet confirmed.
 * `standby`: another member holds it, in the process `holderPid`, or nobody does yet (rule 1). `register`: register now,
 * with the session's state: the instance was chosen to hold it, or the bridge does not know it on the session.
 * `replaced`: a newer load of the mod in this process is the one the bridge counts (rule 16).
 */
export const pollResponse = union('kind', {
  holder: { takeover: flag, topicUrl: optional(text), commands: list(delivered) },
  standby: { takeover: optional(flag), holderPid: optional(integer) },
  register: {},
  replaced: {},
})
export type PollResponse = Read<typeof pollResponse>

/** `POST /sessions/{id}/leave`: the mod was turned off in this process (rule 11). Answered `{}`. */
export const leaveRequest = object({ instanceId: name })
export type LeaveRequest = Read<typeof leaveRequest>

/** `POST /sessions/{id}/commands/{command}/start`, before the command runs. */
export const startRequest = object({ instanceId: name })
export type StartRequest = Read<typeof startRequest>

/**
 * `execute`: run it now. `void`: do not run it; `again`, the attempt the message stands as now, queued and not yet
 * confirmed, when there is one. Answered with 200 and one of the two, always; which one, rule 5 says.
 */
export const startResponse = union('decision', { execute: {}, void: { again: optional(name) } })
export type StartResponse = Read<typeof startResponse>

/**
 * `POST /sessions/{id}/commands/{command}/done`: sent again until it is acknowledged, or listed `finished` in the next
 * registration (rule 6).
 */
export const doneRequest = object({ instanceId: name, result: commandResult })
export type DoneRequest = Read<typeof doneRequest>

/** The empty acknowledgement of done and leave, `{}`. */
export const ack = object({})

// --- events ------------------------------------------------------------------------------------------------------------

/**
 * What Claude Code counts of a session, as `/status`, `/usage`, `/cost` and `/context` show it. `at`: when the mod read
 * it, in ms since the epoch. `mode`: the permission mode, in Claude Code's own word. `context`: the tokens the latest
 * answer was given over, and what part of the model's window they are; only the window before the first answer.
 * `rateLimits`: each window of the account the latest answer reported (`five_hour`, `seven_day`, ...), none off a
 * subscription; `resetsAt` is ISO 8601. `costUsd`: an estimate at API prices, not a bill. `startedAt`: when the session
 * was first launched, or last cleared. `models`: the names `/model` takes, as Claude Code's own menu lists them.
 */
export const figures = object({
  at: integer,
  model: text,
  version: text,
  mode: optional(text),
  context: object({ window: number, tokens: optional(number), percent: optional(number) }),
  rateLimits: list(object({ kind: text, percentUsed: number, resetsAt: optional(text) })),
  costUsd: optional(number),
  startedAt: number,
  models: optional(list(text)),
})
export type Figures = Read<typeof figures>

/**
 * What the mod reports, each numbered (rule 3). `text` is turn.step text gathered for a short while, for a live
 * preview: the transcript is the record. It is sent only while the session is taken over.
 * `used`: the person used the holder's process at `usedAt`, its use `useSeq` (rule 2).
 * `figures`: what Claude Code counts of the session, as it is now, whole. Sent after each registration taken as the
 * holder's, which does not carry it, after each turn, and as a rate limit moves; only when something in it but `at`
 * changed since the last one sent. Keep the latest: a session whose process ended has no other.
 */
export const sessionEvent = union('kind', {
  activity: { seq: integer, activity },
  'turn.start': { seq: integer, turnId: name, promptId: optional(name) },
  text: { seq: integer, turnId: name, text },
  'turn.complete': { seq: integer, turnId: name, reason: name },
  'session.end': { seq: integer, reason: name },
  used: { seq: integer, usedAt: integer, useSeq: integer },
  figures: { seq: integer, figures },
})
export type SessionEvent = Read<typeof sessionEvent>

/** `POST /sessions/{id}/events`, from a registered holder. Answered with anything but 200, the events are dropped. */
export const eventsRequest = object({ instanceId: name, events: list(sessionEvent) })
export type EventsRequest = Read<typeof eventsRequest>

/** `used`: present when a `used` event of the request was adopted, with the member's adopted use and time (rule 2). */
export const eventsResponse = object({ used: optional(object({ useSeq: integer, usedAt: integer })) })
export type EventsResponse = Read<typeof eventsResponse>

// --- questions (rule 19) -----------------------------------------------------------------------------------------------

/** One question of a choice, as Claude's AskUserQuestion puts it; its text names it in the answers. */
export const choiceQuestion = object({
  question: name,
  header: text,
  multiSelect: flag,
  options: list(object({ label: name, description: text })),
})
export type ChoiceQuestion = Read<typeof choiceQuestion>

/**
 * What is asked. `plan`: the plan as Markdown, absent when the mod could not read it. `permission`: the tool, and what
 * it is about to do as the person reads it (`detail`: the command, or the file and what goes in it); the permission mode
 * the session is in; the kind of subagent that asks, absent for the main loop.
 */
export const asked = union('kind', {
  choice: { questions: list(choiceQuestion) },
  plan: { plan: optional(text) },
  permission: { tool: name, detail: text, cwd: text, mode: text, agentType: optional(text) },
})
export type Asked = Read<typeof asked>

/** `POST /sessions/{id}/questions/{question}/ask`. */
export const askRequest = object({ asked })
export type AskRequest = Read<typeof askRequest>

/**
 * `answers`: to a choice, by the question's text; the chosen labels of a multiple choice joined by ", ", as Claude Code
 * joins them (measured). `approve` and `revise`, with what to change: to a plan. `allow`, with the permission mode the
 * session goes on in when it is to change, and `deny`, with what Claude is told: to a permission.
 */
export const askResponse = union('kind', {
  waiting: {},
  pass: {},
  answers: { answers: record(text) },
  approve: {},
  revise: { text: name },
  allow: { mode: optional(name) },
  deny: { message: name },
})
export type AskResponse = Read<typeof askResponse>

/**
 * `POST /sessions/{id}/questions/{question}/settled`, answered `{}`: what the terminal made of it. `approved`: the plan,
 * and the permission mode the session is in after it. `cancelled`: refused, dismissed, or sent back with changes.
 */
export const settledRequest = object({
  outcome: union('kind', { answered: { answers: record(text) }, approved: { mode: optional(text) }, cancelled: {} }),
})
export type SettledRequest = Read<typeof settledRequest>
export type Settled = SettledRequest['outcome']

// --- the /feishu command -----------------------------------------------------------------------------------------------

/** `POST /terminal-command`: `/feishu <args>` typed in the terminal; the bridge answers one line to show (rule 13). */
export const terminalCommandRequest = object({ sessionId: name, instanceId: name, args: text })
export type TerminalCommandRequest = Read<typeof terminalCommandRequest>

export const terminalCommandResponse = object({ text })
export type TerminalCommandResponse = Read<typeof terminalCommandResponse>
