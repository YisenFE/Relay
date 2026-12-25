// The fake transcripts the `claude-code` fixture plugin (test/fixtures/claude-code-plugins/claude-code/) follows in
// place of the real shell of its follow port (src/plugins/claude-code/transcript-file.ts), as that shell tells: each
// following told the file's lines before `follow` returns, then each batch a test appends, and after a rewrite to fewer
// lines a reset and the lines the file has then. Beside it, what the `updates` fixture (claude-code-plugins/updates/)
// heard of `session.update` and its hand on the core's sync progress. One per test file, as a module is; each world
// resets it.

import type { SessionUpdate, SyncService } from '../../src/host/contract.ts'
import type { FollowTranscript, Following, TranscriptListener } from '../../src/plugins/claude-code/plugin.ts'

/** One following the plugin started: the file it follows, and whether it was stopped. */
export interface Followed {
  readonly path: string
  readonly listener: TranscriptListener
  stopped: boolean
}

export class FakeTranscripts {
  /** Each file's lines, by path; a path with none is a file not there yet. */
  readonly files = new Map<string, string[]>()
  /** Every following started, in order. */
  readonly followed: Followed[] = []
  /** What `session.update` raised, in order, as the `updates` fixture heard it. */
  readonly updates: { readonly sessionId: string; readonly update: SessionUpdate }[] = []
  /** The core's sync service, as the `updates` fixture got it in its latest setup(). */
  sync: SyncService | undefined

  reset(): void {
    this.files.clear()
    this.followed.length = 0
    this.updates.length = 0
    this.sync = undefined
  }

  /** The port: follows `path` as the real shell does. */
  port(): FollowTranscript {
    return (path, listener) => this.follow(path, listener)
  }

  /** The followings of `path` not stopped. */
  following(path: string): Followed[] {
    return this.followed.filter((followed) => followed.path === path && !followed.stopped)
  }

  /** Appends whole lines to the file at `path`, and tells its followings. */
  append(path: string, ...lines: string[]): void {
    this.files.set(path, [...(this.files.get(path) ?? []), ...lines])
    for (const followed of this.following(path)) followed.listener.lines(lines)
  }

  /** The file at `path` now holds only `lines`, fewer than before: its followings are reset and read it anew. */
  shrink(path: string, lines: string[]): void {
    this.files.set(path, lines)
    for (const followed of this.following(path)) {
      followed.listener.reset?.()
      followed.listener.lines(lines)
    }
  }

  private follow(path: string, listener: TranscriptListener): Following {
    const followed: Followed = { path, listener, stopped: false }
    this.followed.push(followed)
    listener.lines([...(this.files.get(path) ?? [])])
    return {
      stop: () => {
        followed.stopped = true
      },
    }
  }
}

export const transcripts = new FakeTranscripts()
