# feishu-cc mod

This Claude Code mod lets a Claude Code session be taken over from Feishu through feishu-cc. It runs inside each
interactive terminal session, background sessions included, and talks to the feishu-cc bridge, a resident Node process
on the same machine, over the bridge's Unix socket. It does nothing in `claude -p`, VS Code or the desktop app. It runs
on macOS and Linux only: it needs a Unix socket and `printenv`.

What it does:

- registers the session with the bridge when the session starts, and again whenever the process moves to another
  conversation (`/clear`, `/branch`, `/resume`, typed or sent from Feishu): it left the old one and registers the new
  one, the same way whatever the command. Whether the Feishu topic and the takeover follow is the bridge's business;
- reports what the session does: busy, waiting or idle, each main-loop turn's start and end, and, while the session is
  taken over, the turn's answer text as it streams (gathered every 300 ms, for a live preview in Feishu; the model's
  thinking is never sent);
- takes the bridge's commands with a long poll and runs them: a message typed in Feishu is submitted as the person's own
  prompt once the session is idle, a slash command is run, and the interrupt button on a turn's card aborts that turn.
  Each command is confirmed with the bridge before it runs, so none runs twice, even across a reload of the mod. The
  bridge refuses `/resume` from Feishu, and the commands it knows to open a dialog without arguments (`/model`); one
  that opens a dialog all the same is reported as such: only the person at the terminal can close it. Until they
  have, the bridge sends no new message (protocol rule 6), and one sent before waits in the terminal;
- asks the bridge, too, whatever Claude asks the person: a multiple-choice question or a plan to approve. The terminal
  shows its own dialog as ever; whichever side answers first counts;
- shows the takeover state on the status line (`● 飞书已接管` in green, `○ 飞书未接管`), or what stands in the way: the bridge
  is not running, it keeps failing, the mod needs installing again, or another Claude Code process has this session;
- adds the `/feishu` command, which the bridge answers with one line.

When the same session is open in two terminals, the one the person used last has it: the bridge sends Feishu's
commands there, and the other terminal's status line says another process has the session. Typing a prompt or
`/feishu` in that other terminal takes the session back, and so does moving a terminal into the session with a
`/resume` typed there. Neither terminal takes it from the other on its own: a reload of
the mod, or turning it off and on again, is no use. When the terminal holding the session lets go of it (its process
exits, it moves to another conversation with `/clear`, `/branch` or `/resume`, or the mod is turned off in it), the bridge hands
the session to the other terminal, within a few seconds of an exit and at once otherwise. A terminal whose mod is
turned on again takes the session back only if it was used after the other one. When the only terminal on a
conversation has its mod turned off, Feishu's messages are not run there, nor in a background session (that would
write the conversation from two processes): the bridge answers each as not run, and says how to turn the mod back on.

A session that is taken over sends its content to Feishu as it is: the turn's text, and whatever the bridge reads from
the transcript and from command output. The mod does not look at the data rules Claude Code reports for a session
(such as zero data retention). Do not take over a session that is under such rules.

The session hardly ever waits for the bridge: commands, reports and retries run in the background, and when the bridge
is not running the mod retries there. Two places wait, each with a bound. The end of a session waits up to 500 ms for
its report to reach the bridge, so that the bridge learns of an exit (and, when the mod is turned off, that this
terminal let go of the session). `/feishu` counts as a use: it first waits until the bridge has taken that use (a
report of it, or a registration when the terminal stands by), then for the bridge's answer. Each request to the
bridge gives up after 10 s: against a bridge that never answers, `/feishu` says so after 30 s in the terminal holding
the session (the report of the use, sent twice, then a registration) and after 10 s in one standing by; a bridge that
answers each request only just in time can make it wait longer. Should something fail, the mod writes a line to Claude Code's debug log.

## What it reads of Claude Code's own files

Whether a load of the mod came as its process entered the conversation (which counts as opening it) is not read from
any file: Claude Code says so itself, since its session info has no prompt id until the first prompt or command there
(a load made by `/reload-plugins` or the `/plugin` menu finds that command's). A load into a process already on the
conversation then needs a time for when it got there, and nothing records a move made with the mod off: the mod takes
when its process started, from `<Claude config dir>/sessions/<pid>.json`, a file Claude Code writes as the process
starts and removes when it exits. The file is not documented and may change. When it cannot be read, the mod asks
`ps -o etime=` instead, which gives the start to the second; when that fails too, it takes the earliest time there is,
so that such a load never takes the session from a terminal used since. The bridge reads the same files to tell
whether a terminal whose mod is off is still on a conversation (protocol rule 1); one it cannot read counts as still
there, and one whose `procStart` is not its process's start is left over from a process that is gone.

## Setup

Do not install this folder by hand. The `feishu-cc install` command copies it into
`<Claude config dir>/skills/feishu-cc/` for each configured Claude configuration directory, and writes
`hooks/install-config.ts` there with the bridge's socket path, this installation's token and the configuration
directory. The repository's copy of that file says "not installed".

The token in `hooks/install-config.ts` is written in plain text. If you keep your Claude configuration directory, or
its `skills/` folder, in a dotfiles repository, leave that file out of it. The token is not what keeps other users
out (the socket's file permissions are); it tells the bridge which installation a mod belongs to.

## Development

From the repository root:

- `npm test -w @feishu-cc/mod` runs the mod's tests; `npm run check` runs every gate of the repository.
- The protocol between the mod and the bridge is declared once, in `src/protocol.ts`, with what the bridge must do in
  its opening comment; the bridge imports it as `@feishu-cc/mod/protocol`.
- Claude Code's mod API is declared by hand in `types/claude-code.d.ts`, as far as the mod uses it, so the repository
  type-checks without Claude Code. `npm run types -w @feishu-cc/mod -- <trusted dir>` generates the full declarations
  from the Claude Code installed here, and from then on `npm run check` also checks the mod against them
  (`tsconfig.claude-code.json`); without them it says it skipped that project.
- `npm run e2e -w @feishu-cc/mod -- <trusted dir> <evidence dir>` runs the end-to-end check in a throwaway background
  session started in `<trusted dir>`, a directory Claude Code already trusts. It sends a few prompts to the model.
- `npm run explore -w @feishu-cc/mod -- [first seed] [seeds] [steps]` plays seeded random sequences of events (prompts,
  messages from Feishu, reloads, /clear, /resume, exits, pauses, sleep, the mod turned off and on, clock jumps, bridge
  and computer restarts, lost answers) against two or three instances and the reference bridge, and prints each
  invariant that fails with the seed and the shortest sequence that still fails. `-- cases` replays the fixed
  sequences of `test/sequences.ts`, `-- replay '<steps as JSON>'` one sequence. 300 seeds of 12 steps and the fixed
  sequences are part of the gate (`test/explore.test.ts`, `test/sequences.test.ts`); the known limits of the design,
  listed in `docs/limits.md`, are excused by their cause, and printed.

## License

MIT; see `LICENSE`.
