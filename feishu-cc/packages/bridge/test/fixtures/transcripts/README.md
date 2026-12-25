# Transcript fixtures

Made 2026-12-18 with Claude Code 2.1.353 (model haiku) by `dev/transcript-fixtures.ts`, in disposable sessions, and
redacted by `dev/transcript-redact.ts` (spec §7.4 "夹具"; M6 ticket 24). Only fields the parse reads are kept; local
paths read `/work`, project folder names `-work`, and session IDs are stand-ins:

| Stand-in                               | Session                                                                       |
| -------------------------------------- | ----------------------------------------------------------------------------- |
| `00000000-0000-4000-8000-000000000001` | `sdk.jsonl`                                                                   |
| `00000000-0000-4000-8000-000000000002` | `terminal.jsonl` (and `rewind.jsonl`)                                         |
| `00000000-0000-4000-8000-000000000003` | `cleared.jsonl`                                                               |
| `00000000-0000-4000-8000-000000000009` | the Claude Code session the script ran in (`derived-from`, `via: subprocess`) |

- `sdk.jsonl`: `claude -p` (`turnOrigin: sdk`). Its first turn reads a file and runs `exit 3` and `echo hi` as two
  parallel Bash calls (the second `tool_use` hangs from the first; the `exit 3` result is `is_error: true`), with a
  PostToolUse hook from `--settings` (the `hook_success` attachments are leaves off the chain); a thinking block.
  Resumed, it counts to five; resumed again, `/compact`: `compact_boundary`, the compaction summary
  (`isCompactSummary`), the `isMeta` caveat and the slash command's records, and a `derived-from` that names the
  session itself `via: compact`.
- `terminal.jsonl`: an interactive session. A probe mod named `feishu-cc` submits the first prompt as the user
  (`origin: {kind: plugin, name: feishu-cc, asUser: true}`, `turnOrigin: system`); then one typed in the terminal
  (`turnOrigin: human`) runs `echo hi`.
- `cleared.jsonl`: the same session after `/clear` typed in the terminal: it starts with a `derived-from` naming
  `terminal.jsonl`'s session `via: clear`, the `isMeta` caveat and the `/clear` record, then one typed prompt.
- `rewind.jsonl`: **made by hand, not by Claude Code**: `terminal.jsonl` with one change, the `parentUuid` of the
  turn typed in the terminal set to that of the first turn (`null`), so that it hangs where the first turn began, as
  the next prompt does after `/rewind` to the start (spec §7.4 item 6: `/rewind` forks inside the same file). The
  interactive `/rewind` picker was not driven.

Not here (research `docs/research/m6-transcript.md` §9): subagents (`isSidechain`), long sessions, background
sessions. The tests write the `isSidechain` case by hand from an entry of these files.
