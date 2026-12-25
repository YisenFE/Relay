// git as the full-check record and --changed use it, for FakeEffects: status, ls-tree from fixed listings, notes in a
// map, and whatever else a test answers itself (rev-list, diff, ls-files).
import type { Captured } from '../src/effects.ts'
import type { Handler } from './fake-effects.ts'

type Answer = (args: readonly string[]) => Captured | number

/**
 * `status` is what git status prints; `listings` maps a revision to its ls-tree output; `notes` maps commit to note;
 * `more` answers other subcommands by name.
 */
export function fakeGit(
  status: string,
  listings: Record<string, string>,
  notes = new Map<string, string>(),
  more: Record<string, Answer> = {},
): Handler {
  const answers: Record<string, Answer> = {
    status: () => ({ status: 0, stdout: status }),
    'ls-tree': (args) => {
      const listing = listings[args.at(-1) ?? '']
      return listing === undefined ? 128 : { status: 0, stdout: listing }
    },
    notes: (args) => notesAnswer(args, notes),
    ...more,
  }
  return (call) => {
    const [verb = ''] = call.args.filter((a) => /^[a-z][a-z-]*$/.test(a))
    return answers[verb]?.(call.args) ?? 0
  }
}

/** git notes add, list and show. */
function notesAnswer(args: readonly string[], notes: Map<string, string>): Captured | number {
  const action = args[args.indexOf('notes') + 2]
  const commit = args.at(-1) ?? ''
  if (action === 'add') notes.set(commit, args[args.indexOf('-m') + 1] ?? '')
  if (action === 'list') return { status: 0, stdout: [...notes.keys()].map((c) => `n ${c}`).join('\n') }
  if (action === 'show') return { status: 0, stdout: notes.get(commit) ?? '' }
  return 0
}
