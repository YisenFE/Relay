// `feishu-cc hook permission-request` (spec §7.6): what Claude Code runs, from the entry `install` puts into its
// settings.json, whenever it is about to ask the person for a permission. It asks the bridge (protocol rule 19) and
// prints the person's answer from Feishu; the terminal's own dialog is open all the while. Whatever goes wrong it prints
// nothing and ends with 0, which leaves the question to the terminal. It runs at every such prompt of every session, so
// the entry script loads this file alone.

import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import {
  askPath,
  askResponse,
  type Asked,
  type AskResponse,
  parse,
  POLL_TIMEOUT_MS,
  settledPath,
} from '@feishu-cc/mod/protocol'
import type { ProcessEvents } from '../host/bridge.ts'
import type { Clock } from '../host/clock.ts'
import { INSTALL_FILE, readInstall } from '../host/install-file.ts'
import { type BridgeDirs, runFiles } from '../host/paths.ts'
import { postToSocket } from './admin.ts'

export interface HookPorts {
  readonly dirs: BridgeDirs
  readonly clock: Clock
  /** SIGTERM is how Claude Code ends the hook: the person refused in the terminal, or its time is up. */
  readonly events: ProcessEvents
  /** The hook's input, from stdin. */
  input(): Promise<string>
  readonly print: (line: string) => void
}

/** How long a bridge that answered once may be away, restarting, before the hook gives up. */
export const AWAY_MS = 60_000
/** Between one ask and the next. */
const PAUSE_MS = 1000
/** How long the bridge has to take the word that the terminal settled it: Claude Code kills the hook 1.5 s after SIGTERM. */
const LAST_WORD_MS = 1000

/** These two are asked by the mod, which hands their answers over itself. */
const ASKED_BY_THE_MOD = new Set(['AskUserQuestion', 'ExitPlanMode'])

/** Runs the hook; its exit status is 0 whatever happened, and 1 for a hook this command does not have. */
export async function hookCommand(args: readonly string[], ports: HookPorts): Promise<number> {
  if (args.join(' ') !== 'permission-request') return 1
  try {
    const output = await answerTo(ports, await ports.input())
    if (output !== undefined) ports.print(output)
  } catch {
    // Left to the terminal; what Claude Code would show of an error helps nobody there.
  }
  return 0
}

/** The hook's output for the input `text`; undefined when it leaves the question to the terminal. */
async function answerTo(ports: HookPorts, text: string): Promise<string | undefined> {
  const input = fieldsOf(JSON.parse(text))
  const sessionId = textAt(input, 'session_id')
  const read = readInstall(join(ports.dirs.config, INSTALL_FILE))
  if (sessionId === '' || !('token' in read) || ASKED_BY_THE_MOD.has(textAt(input, 'tool_name'))) return undefined
  const asker = new Asker(ports, { sessionId, token: read.token, questionId: randomUUID() })
  return outputFor(await asker.ask(askedIn(input)))
}

/** What the hook's input asks. */
function askedIn(input: Readonly<Record<string, unknown>>): Asked {
  const tool = textAt(input, 'tool_name')
  const agentType = input['agent_id'] === undefined ? {} : { agentType: textAt(input, 'agent_type') }
  return {
    kind: 'permission',
    tool,
    detail: detailOf(tool, input['tool_input']),
    cwd: textAt(input, 'cwd'),
    mode: textAt(input, 'permission_mode'),
    ...agentType,
  }
}

/** How many characters of one field of what the tool is about to do go on the card. */
const FIELD_LIMIT = 1500

/** The fields that say what a tool of Claude Code's own is about to do, in the order they are shown, some under a name. */
const TELLING: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  Bash: { command: '' },
  Edit: { file_path: '', old_string: '原文：', new_string: '改成：' },
  NotebookEdit: { notebook_path: '', new_source: '' },
  WebFetch: { url: '' },
  Write: { file_path: '', content: '' },
}

/** What says nothing of what is done: Claude's own words for it, and how long it may take. */
const LEFT_OUT = new Set(['description', 'timeout'])

/**
 * What the tool is about to do: for one of TELLING those fields, a line or more each, then by its name whatever else it
 * was given, such as a sandbox turned off; for any other tool its whole input.
 */
function detailOf(tool: string, input: unknown): string {
  const fields = fieldsOf(input)
  const telling = TELLING[tool]
  if (telling === undefined) return cut(JSON.stringify(input ?? {}, undefined, 2))
  const told = Object.entries(telling).flatMap(([name, title]) => {
    const text = textAt(fields, name)
    if (text === '' && title === '') return []
    return title === '' ? [cut(text)] : [title, text === '' ? '（空）' : cut(text)]
  })
  const others = Object.entries(fields).filter(
    ([name, value]) => telling[name] === undefined && !LEFT_OUT.has(name) && value !== false,
  )
  return [...told, ...others.map(([name, value]) => `${name}: ${cut(JSON.stringify(value))}`)].join('\n')
}

function cut(text: string): string {
  if (text.length <= FIELD_LIMIT) return text
  return `${text.slice(0, FIELD_LIMIT)}…\n（共 ${String(text.length)} 个字符，全文请到终端里看）`
}

/** What Claude Code reads (measured, research §9.4): `setMode` only ever for this session, never into a settings file. */
function outputFor(response: AskResponse | undefined): string | undefined {
  if (response?.kind === 'deny') return decided({ behavior: 'deny', message: response.message })
  if (response?.kind !== 'allow') return undefined
  const { mode } = response
  const updatedPermissions = [{ type: 'setMode', mode, destination: 'session' }]
  return decided({ behavior: 'allow', ...(mode === undefined ? {} : { updatedPermissions }) })
}

function decided(decision: object): string {
  return JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } })
}

/** What names the question to the bridge, and what lets the hook in. */
interface Ids {
  readonly sessionId: string
  readonly token: string
  readonly questionId: string
}

/** One question of the hook's, asked until it is answered or given up. */
class Asker {
  private readonly ports: HookPorts
  private readonly ids: Ids
  /** Aborted by SIGTERM. */
  private readonly ended: AbortController

  constructor(ports: HookPorts, ids: Ids) {
    this.ports = ports
    this.ids = ids
    this.ended = new AbortController()
  }

  /** The answer; undefined when there is none: no bridge at the first ask, one away for AWAY_MS since, or SIGTERM. */
  async ask(asked: Asked): Promise<AskResponse | undefined> {
    const { clock, events } = this.ports
    events.on('SIGTERM', () => {
      this.ended.abort()
    })
    let response = await this.round(asked)
    if (response === undefined && !this.isEnded()) return undefined
    let heardAt = clock.now()
    while (!this.isEnded() && isOpen(response) && clock.now() - heardAt < AWAY_MS) {
      await this.pause()
      response = await this.round(asked)
      if (response !== undefined) heardAt = clock.now()
    }
    if (!this.isEnded()) return response
    await this.sayCancelled()
    return undefined
  }

  /** One ask; undefined when the bridge did not answer it. */
  private async round(asked: Asked): Promise<AskResponse | undefined> {
    const { sessionId, questionId } = this.ids
    const signal = AbortSignal.any([this.ended.signal, AbortSignal.timeout(POLL_TIMEOUT_MS)])
    const body = await this.post(askPath(sessionId, questionId), { asked }, signal)
    return body === undefined ? undefined : parse(askResponse, body)
  }

  private async sayCancelled(): Promise<void> {
    const { sessionId, questionId } = this.ids
    const outcome = { kind: 'cancelled' }
    await this.post(settledPath(sessionId, questionId), { outcome }, AbortSignal.timeout(LAST_WORD_MS))
  }

  /** The body of the bridge's answer; undefined when it gives none, or refuses. */
  private async post(path: string, body: object, signal: AbortSignal): Promise<string | undefined> {
    const { socket: socketPath } = runFiles(this.ports.dirs.state)
    const { token } = this.ids
    try {
      const answer = await postToSocket({ socketPath, path, token, payload: JSON.stringify(body), signal })
      return answer !== 'unreachable' && answer.status === 200 ? answer.body : undefined
    } catch {
      return undefined
    }
  }

  private isEnded(): boolean {
    return this.ended.signal.aborted
  }

  private pause(): Promise<void> {
    const { signal } = this.ended
    return new Promise((resolve) => {
      const goOn = (): void => {
        cancel()
        signal.removeEventListener('abort', goOn)
        resolve()
      }
      const cancel = this.ports.clock.setTimeout(goOn, PAUSE_MS)
      signal.addEventListener('abort', goOn)
    })
  }
}

function isOpen(response: AskResponse | undefined): boolean {
  return response === undefined || response.kind === 'waiting'
}

function fieldsOf(value: unknown): Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null ? { ...value } : {}
}

function textAt(fields: Readonly<Record<string, unknown>>, name: string): string {
  const value = fields[name]
  return typeof value === 'string' ? value : ''
}
