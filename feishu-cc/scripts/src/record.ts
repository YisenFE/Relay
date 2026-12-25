// A record that the full check passed, so that "the full check ran before the merge" can be looked up rather than
// taken on trust. When `npm run check:full` passes on a clean working tree, it adds a git note (ref notes/full-check)
// to HEAD naming the content it checked: a hash of the repository's tree at HEAD without docs/, which the gate does not
// read. `npm run check:recorded [<commit>]` passes when some note names the content of that commit (HEAD by default),
// so a commit that only changes docs/, or a rebase that changes no file, needs no second run, and any other change
// does. The note lives in the local repository; `git push origin refs/notes/full-check` shares it.
//
// A check run with --changed (scope.ts) records the same way, saying so: its note also names the commit it was measured
// from and what of each workspace the mutation steps ran on. `check:recorded` counts only a full record; with
// --changed it counts either. The nearest commit HEAD descends from that has a record of either kind is where the
// next --changed run measures from (recordedAncestor).
//
// The note also names the tsc projects the typecheck step skipped because a file they need was not on disk (a
// `needs` in quality/gate.json), so that exit 0 does not read as "every project was type-checked" on a machine
// without that file. A note written before it named them is still a record, one that does not say.

import { createHash } from 'node:crypto'
import { join } from 'node:path'
import type { Effects } from './effects.ts'
import { isJsonObject } from './parse.ts'

const NOTES = 'refs/notes/full-check'
/** The one top-level directory the record leaves out: the gate reads nothing under it. */
const UNCHECKED = 'docs'

/** A tsc project the typecheck step skipped: its workspace, its path within it, and the file it needs that was not
 *  on disk. */
export interface SkippedProject {
  readonly workspace: string
  readonly project: string
  readonly needs: string
}

/** What a changed-only check ran on: the commit it was measured from, and a line for each workspace (scope.ts). */
export interface ChangedOnly {
  readonly base: string
  readonly scope: readonly string[]
}

/** A note found for some content: the check's summary, the commit it is on, and the projects it skipped; `skipped` is
 *  undefined when the note does not say (one written before notes named them). `changed` is set when the check ran
 *  the mutation steps on changed files only. */
export interface Recorded {
  readonly summary: string
  readonly commit: string
  readonly skipped: readonly SkippedProject[] | undefined
  readonly changed?: ChangedOnly
}

/** The content key of `rev`: its top-level entries, docs/ left out, hashed; undefined when git cannot read it. */
export function contentOf(effects: Effects, root: string, rev: string): string | undefined {
  const listed = effects.capture('git', ['ls-tree', rev], root)
  if (listed.status !== 0) return undefined
  const entries = listed.stdout.split('\n').filter((line) => line.split('\t')[1] !== UNCHECKED)
  return createHash('sha256').update(entries.join('\n')).digest('hex')
}

/** What a record says beside the summary, and the content the check started on. */
export interface RecordOf {
  readonly skipped: readonly SkippedProject[]
  /** Set for a changed-only check. */
  readonly changed?: ChangedOnly | undefined
  /** The content key of HEAD when the check started; unset, not compared. */
  readonly started?: string | undefined
}

/**
 * Records a passed full check of HEAD, with the tsc projects it skipped and, for a changed-only one, what it ran on;
 * what it did, for the log. Nothing is recorded when HEAD is not what was checked: uncommitted changes outside docs/,
 * or a HEAD whose content is not the one the check started on (a commit made meanwhile). A changed-only check does
 * not replace a full record on HEAD, since a commit holds one note.
 */
export function recordFullCheck(effects: Effects, root: string, summary: string, of: RecordOf): string {
  const checked = checkedHead(effects, root, of)
  if (checked.refused !== undefined) return `not recorded: ${checked.refused}`
  const { content } = checked
  const note = JSON.stringify({
    content,
    summary,
    skipped: of.skipped,
    ...(of.changed === undefined ? {} : { changed: of.changed }),
  })
  const added = effects.capture('git', ['notes', `--ref=${NOTES}`, 'add', '-f', '-m', note, 'HEAD'], root)
  return added.status === 0
    ? `recorded in git notes (${NOTES}) for HEAD: content ${content.slice(0, 12)}`
    : 'not recorded: git notes failed'
}

/** HEAD's content when it is what was checked and may take this record; else why not. */
function checkedHead(
  effects: Effects,
  root: string,
  { changed, started }: RecordOf,
): { content: string; refused?: undefined } | { refused: string } {
  const status = effects.capture(
    'git',
    ['status', '--porcelain', '--untracked-files=all', '--', '.', `:(exclude)${UNCHECKED}`],
    root,
  )
  if (status.status !== 0) return { refused: 'git status failed' }
  if (status.stdout.trim() !== '')
    return { refused: 'the working tree has uncommitted changes, so no commit is what was checked' }
  const content = contentOf(effects, root, 'HEAD')
  if (content === undefined) return { refused: 'git cannot read HEAD' }
  if (started !== undefined && started !== content)
    return { refused: 'HEAD changed while the check ran, so it is not what was checked' }
  if (changed !== undefined && isFullRecord(noteOn(effects, root, 'HEAD', content)))
    return {
      refused: 'a full check of this content is already recorded on HEAD, and a changed-only record would replace it',
    }
  return { content }
}

/**
 * The note of a passed check whose content is `rev`'s, or undefined when there is none: a full one, or with
 * `orChanged` a changed-only one when no full one is found.
 */
export function recordedFullCheck(
  effects: Effects,
  root: string,
  rev: string,
  orChanged = false,
): Recorded | undefined {
  const content = contentOf(effects, root, rev)
  if (content === undefined) return undefined
  const found = annotated(effects, root).flatMap((commit) => {
    const note = noteOn(effects, root, commit, content)
    return note === undefined ? [] : [{ ...note, commit }]
  })
  const full = found.find((r) => r.changed === undefined)
  if (full !== undefined || !orChanged) return full
  return found[0]
}

/** The commits that carry a note. */
function annotated(effects: Effects, root: string): string[] {
  const notes = effects.capture('git', ['notes', `--ref=${NOTES}`, 'list'], root)
  if (notes.status !== 0) return []
  // `<note blob> <annotated commit>` a line.
  return notes.stdout.split('\n').flatMap((line) => {
    const [, commit] = line.split(' ')
    return commit === undefined ? [] : [commit]
  })
}

/** Whether a note is one of a full check. */
function isFullRecord(note: Omit<Recorded, 'commit'> | undefined): boolean {
  return note !== undefined && note.changed === undefined
}

function noteOn(effects: Effects, root: string, commit: string, content: string): Omit<Recorded, 'commit'> | undefined {
  return readNote(effects.capture('git', ['notes', `--ref=${NOTES}`, 'show', commit], root).stdout, content)
}

/**
 * The nearest commit HEAD descends from (HEAD included) whose own content its note records, full or changed-only:
 * where a --changed run measures from. Undefined when there is none.
 */
export function recordedAncestor(effects: Effects, root: string): { commit: string; changed: boolean } | undefined {
  const noted = new Set(annotated(effects, root))
  const listed = effects.capture('git', ['rev-list', '--topo-order', 'HEAD'], root)
  if (listed.status !== 0) return undefined
  for (const commit of listed.stdout.split('\n')) {
    if (!noted.has(commit)) continue
    const content = contentOf(effects, root, commit)
    const note = content === undefined ? undefined : noteOn(effects, root, commit, content)
    if (note !== undefined) return { commit, changed: note.changed !== undefined }
  }
  return undefined
}

/** What a note says, when it is one for `content`. */
function readNote(text: string, content: string): Omit<Recorded, 'commit'> | undefined {
  let note: unknown
  try {
    note = JSON.parse(text)
  } catch {
    return undefined
  }
  if (!isJsonObject(note) || note['content'] !== content) return undefined
  const summary = note['summary']
  if (typeof summary !== 'string') return undefined
  const skipped = skippedIn(note['skipped'])
  if (note['changed'] === undefined) return { summary, skipped }
  // A changed-only record that does not say what it ran on is no record at all, so never one of a full check.
  const changed = changedIn(note['changed'])
  return changed === undefined ? undefined : { summary, skipped, changed }
}

function changedIn(value: unknown): ChangedOnly | undefined {
  if (!isJsonObject(value)) return undefined
  const { base, scope } = value
  if (typeof base !== 'string' || !Array.isArray(scope)) return undefined
  const lines = scope.filter((line): line is string => typeof line === 'string')
  return lines.length === scope.length ? { base, scope: lines } : undefined
}

/** The skipped projects a note names; undefined when it names none in the shape recordFullCheck writes. */
function skippedIn(value: unknown): SkippedProject[] | undefined {
  if (!Array.isArray(value)) return undefined
  const read = value.filter((item) => isSkippedProject(item))
  return read.length === value.length ? read : undefined
}

function isSkippedProject(item: unknown): item is SkippedProject {
  return isJsonObject(item) && ['workspace', 'project', 'needs'].every((key) => typeof item[key] === 'string')
}

/** What a record says about skipped tsc projects, a line each. */
export function skippedLines(skipped: readonly SkippedProject[] | undefined): string[] {
  if (skipped === undefined)
    return ['the record does not say which typecheck projects were skipped (it predates records that name them)']
  if (skipped.length === 0) return ['no typecheck project was skipped']
  return skipped.map((s) => `typecheck skipped ${join(s.workspace, s.project)}: ${s.needs} was not there`)
}
