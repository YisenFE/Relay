// The world of the plugins a person sees in Feishu, `inbound` and `main-chat` (M7) and, when asked,
// `catchup` (M10): the bridge started through its one entry with those plugins as they ship, on the fake `feishu` service (fake-feishu-service.ts), with a fake agent
// adapter and a topic maker (test/fixtures/wiring-plugins/); driven by a person's messages, clicks and recalls, and by
// what the adapter reports of the session; and read as the person sees it, by the cards on Feishu's side.

import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { Activity, Attachment, Inbound, Json, Registration } from '../src/host/contract.ts'
import type { Card } from '../src/plugins/feishu/contract.ts'
import type { CardResponse } from '../src/plugins/feishu/plugin.ts'
import { FAKE_FEISHU_ROOT, fakeService } from './fake-feishu-service.ts'
import { MOD_TOKEN, type Settings, world } from './feishu-world.ts'
import { AT_COMPUTER, person } from './fixtures/presence.ts'
import { WIRED_AGENT, wired, topicOf, type Via } from './fixtures/wired.ts'
import { atEnd, post, scratch, standIn, until } from './helpers.ts'

/** The person whose chat it is. */
export const USER = 'ou_person'

/** The one-to-one chat of the bot and USER. */
export const CHAT = `oc_p2p_${USER}`

/** The instance that runs what the session is sent. */
const INSTANCE = 'instance-1'

const PLUGINS = [
  fileURLToPath(new URL('../src/plugins/inbound', import.meta.url)),
  fileURLToPath(new URL('../src/plugins/main-chat', import.meta.url)),
  fileURLToPath(new URL('fixtures/wiring-plugins/adapter', import.meta.url)),
  join(FAKE_FEISHU_ROOT, 'feishu'),
]

/** `catchup` as it ships, and the `power` fixture, by which a test tells what the computer did (fixtures/power.ts). */
export const CATCHUP = [
  fileURLToPath(new URL('../src/plugins/catchup', import.meta.url)),
  fileURLToPath(new URL('fixtures/power-plugins/power', import.meta.url)),
]

/** What makes the topics: the `takeover` plugin as it ships, or a fixture that only answers `topic.create`. */
const TAKEOVER = fileURLToPath(new URL('../src/plugins/takeover', import.meta.url))
/**
 * The `next-in-line` plugin, told by the test whether the person is at the computer (fixtures/presence.ts), and one that
 * tells it for the test that the phone rang in a topic (fixtures/shows.ts).
 */
const NEXT_IN_LINE = ['next-in-line', 'shows'].map((name) =>
  fileURLToPath(new URL(`fixtures/next-in-line-plugins/${name}`, import.meta.url)),
)
const MAKER = fileURLToPath(new URL('fixtures/wiring-plugins/maker', import.meta.url))

/** The `questions` plugin as it ships. */
export const QUESTIONS = fileURLToPath(new URL('../src/plugins/questions', import.meta.url))

/** A registration of `sessionId`, named `name`. */
export function registration(sessionId: string, name: string | null = null): Registration {
  return {
    sessionId,
    agent: WIRED_AGENT,
    configDir: '/home/u/.claude',
    cwd: '/home/u/project',
    transcriptPath: `/home/u/.claude/projects/p/${sessionId}.jsonl`,
    kind: 'terminal',
    name,
    capabilities: [],
  }
}

/**
 * What a card shows: its title, its texts from the top, its buttons by their labels, each with its click's value or the
 * link it opens, and the
 * fields of its form by their names, each with what it is filled with and, for one to choose in, its options.
 */
export interface Seen {
  readonly title: string | undefined
  readonly text: string
  readonly buttons: ReadonlyMap<string, Json>
  readonly fields: ReadonlyMap<string, FieldSeen>
}

/** A field of a form: what it is filled with, and the values to choose from, none for one to type in. */
interface FieldSeen {
  readonly value: string
  readonly options: readonly string[]
}

/** What a button does: a click with its value, or a link opened. */
interface Behavior {
  readonly value?: Json
  readonly default_url?: string
}

/** The link that opens the topic of `sessionId`, which the fixture that makes topics made (fixtures/wired.ts). */
export function linkTo(sessionId: string): string {
  const { chatId, threadId } = topicOf(sessionId)
  return `https://applink.feishu.cn/client/thread/open?open_chat_id=${chatId}&open_thread_id=${threadId}`
}

/** What a form is filled in with, by the names of its fields. */
export type Fields = Readonly<Record<string, Json>>

/** Reads `card` as a person would, the escapes of its Markdown undone. */
export function seen(card: unknown): Seen {
  const buttons = new Map<string, Json>()
  const texts: string[] = []
  const filled = new Map<string, FieldSeen>()
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) visit(item)
      return
    }
    if (isElement(node)) element(node)
  }
  const element = (fields: Readonly<Record<string, unknown>>): void => {
    texts.push(...textsOf(fields))
    if (fields['tag'] === 'button') {
      const { text, behaviors } = fields as { text: { content: string }; behaviors: Behavior[] }
      const [behavior] = behaviors
      buttons.set(text.content, behavior?.value ?? behavior?.default_url ?? null)
      return
    }
    const field = fieldOf(fields)
    if (field !== undefined) filled.set(String(fields['name']), field)
    visit(fields['elements'])
    visit(fields['columns'])
  }
  const { header, body } = card as { header?: { title: { content: string } }; body: unknown }
  visit(body)
  return { title: header?.title.content, text: texts.join('\n'), buttons, fields: filled }
}

function isElement(node: unknown): node is Readonly<Record<string, unknown>> {
  return typeof node === 'object' && node !== null
}

/** The field of a form `element` is; undefined for anything else. */
function fieldOf(element: Readonly<Record<string, unknown>>): FieldSeen | undefined {
  if (element['tag'] === 'input') {
    const { default_value: value = '' } = element as { readonly default_value?: string }
    return { value, options: [] }
  }
  if (element['tag'] !== 'select_static') return undefined
  const { options, initial_index: at = 0 } = element as {
    readonly options: readonly { readonly value: string }[]
    readonly initial_index?: number
  }
  const values = options.map(({ value }) => value)
  return { value: values[at - 1] ?? '', options: values }
}

/** The text an element shows itself: one of Markdown, or of plain text. */
function textsOf(fields: Readonly<Record<string, unknown>>): string[] {
  if (fields['tag'] === 'markdown') return [unescaped(String(fields['content']))]
  return fields['tag'] === 'div' ? [(fields as { text: { content: string } }).text.content] : []
}

function unescaped(text: string): string {
  return text
    .replaceAll(/<[^>]*>/g, '')
    .replaceAll(/&#(\d+);/g, (_all, code: string) => String.fromCodePoint(Number(code)))
}

/** The directory of what makes the topics, by chatWorld's `takeover`. */
function makerOf(takeover: boolean | string): string {
  if (typeof takeover === 'string') return takeover
  return takeover ? TAKEOVER : MAKER
}

/** What the chat world's config.yaml says besides the defaults. */
function settingsOf(
  paired: boolean,
  newDirs: readonly string[],
  reminder: readonly string[] | undefined,
  dirs: readonly string[] = ['/'],
): Settings {
  return { ...(paired ? { allowlist: [USER], newDirs } : {}), ...(reminder === undefined ? {} : { reminder }), dirs }
}

/**
 * A bridge on the two plugins, USER alone on the allowlist, connected; `paired` false leaves the allowlist empty;
 * `takeover` has the `takeover` plugin beside them, the one that ships or the one at that directory, which makes the topics then; `reminder`, the lines of that section,
 * has the `next-in-line` plugin too; `beside`, the directories of more plugins to run; `newDirs`, `new_session.dirs`;
 * `dirs`, `security.dirs`, every directory by default.
 */
export async function chatWorld(
  t: TestContext,
  {
    paired = true,
    takeover = false,
    reminder,
    beside = [],
    newDirs = [],
    dirs,
  }: {
    readonly paired?: boolean
    readonly takeover?: boolean | string
    readonly reminder?: readonly string[]
    readonly beside?: readonly string[]
    readonly newDirs?: readonly string[]
    readonly dirs?: readonly string[]
  } = {},
) {
  const root = join(scratch(t, ''), 'plugins')
  mkdirSync(root)
  const queue = reminder === undefined ? [] : NEXT_IN_LINE
  for (const dir of [...PLUGINS, makerOf(takeover), ...queue, ...beside]) standIn(root, dir)
  const settings = settingsOf(paired, newDirs, reminder, dirs)
  const w = world(t, settings, [root])
  wired.via = undefined
  wired.found = new Map()
  wired.making = topicOf
  wired.history = undefined
  wired.moves = undefined
  wired.launches = []
  Object.assign(person, { now: AT_COMPUTER, asked: 0 })
  wired.answer = (request) => (request.op === 'classify' ? { movesSession: false } : undefined)
  atEnd(t, () => {
    wired.answer = () => undefined
  })
  let bridge = await w.start()
  let sentMessages = 0
  const via = (): Via => {
    assert.ok(wired.via, 'the fake adapter runs')
    return wired.via
  }
  const side = () => fakeService.side
  /** What the message `messageId` of the bot shows now: its card, as last patched. */
  const shows = (messageId: string): Seen => {
    const updated = side().updates.findLast((update) => update.messageId === messageId)?.card
    const content = side().posted.find((posted) => posted.messageId === messageId)?.content
    assert.ok(content !== undefined && 'card' in content, `a card is ${messageId}`)
    return seen(updated ?? content.card)
  }
  /**
   * USER presses `label` on the card `messageId`, its form filled in as `form` when the button submits one: what Feishu
   * is answered, the card to put in its place read, and as it is.
   */
  const presses = async (messageId: string, label: string, form?: Fields) => {
    const value = shows(messageId).buttons.get(label)
    assert.ok(value !== undefined, `${messageId} has the button ${label}`)
    const click = { operator: USER, messageId, value, ...(form === undefined ? {} : { form }) }
    const answer: CardResponse | undefined = await fakeService.click(click)
    const data = answer?.card?.data as Card | undefined
    return { toast: answer?.toast?.content, card: data === undefined ? undefined : seen(data), data }
  }
  return {
    ...w,
    via,
    side,
    shows,
    row: (key: string): Inbound => {
      const row = via().inbound.get(key)
      assert.ok(row, `no row ${key}`)
      return row
    },
    /** `sessionId` registered, attached and idle; taken over and bound to its topic unless `takenOver` is false. */
    session: async (sessionId: string, { name = null as string | null, takenOver = true } = {}): Promise<string> => {
      via().sessions.upsert(registration(sessionId, name))
      via().sessions.setLiveness(sessionId, 'attached')
      const topic = topicOf(sessionId)
      side().place(topic.rootMessageId, topic.chatId, topic.threadId)
      await via().bindings.ensure(sessionId)
      if (takenOver) via().takeover.set(sessionId, true, 'test')
      return topic.threadId
    },
    /** The session does `state`, on what turn and waiting for what. */
    does: (sessionId: string, state: Activity, waitingFor: string | null = null): void => {
      via().sessions.setState(sessionId, { state, waitingFor, promptId: 'p-1' })
    },
    /** USER sends a message; resolves with its ID once the core has taken it. */
    says: async (text: string, threadId: string | null, attachments: readonly Attachment[] = []): Promise<string> => {
      sentMessages += 1
      const messageId = `om_user_${String(sentMessages)}`
      await fakeService.message({ sender: USER, messageId, text, threadId, attachments })
      return messageId
    },
    /** The session's holder starts `key`, as its current attempt. */
    starts: (key: string): string => {
      const id = `${key}~${String(via().inbound.get(key)?.attempt)}`
      assert.equal(via().delivery.confirm(id, INSTANCE, true).decision, 'execute')
      return id
    },
    /** Waits for the `n`-th message of the bot from the start, from 1, and gives its ID. */
    posted: async (n: number): Promise<string> => {
      await until(() => side().posted.length >= n)
      const messageId = side().posted[n - 1]?.messageId
      assert.ok(messageId)
      return messageId
    },
    /** Waits until the card `messageId` says `text`. */
    cardSays: async (messageId: string, text: string): Promise<Seen> => {
      await until(() => shows(messageId).text.includes(text))
      return shows(messageId)
    },
    presses,
    /** USER presses `label` on the card `messageId` as `presses` does, and the card they are answered shows from then on. */
    turns: async (messageId: string, label: string, form?: Fields): Promise<Seen> => {
      const { data } = await presses(messageId, label, form)
      assert.ok(data !== undefined, `${label} answers with a card`)
      side().patch(messageId, data)
      return shows(messageId)
    },
    /** POSTs `body` to the session endpoint `path` as the mod does: the answer's body, once it is a 200. */
    asks: async (path: string, body: unknown): Promise<unknown> => {
      const reply = await post(w.socket, path, MOD_TOKEN, 'POST', JSON.stringify(body))
      assert.equal(reply.status, 200, reply.body)
      return JSON.parse(reply.body) as unknown
    },
    /** The bridge stopped, and started again on the same store. */
    restart: async (): Promise<void> => {
      await bridge.stop('SIGTERM')
      bridge = await w.start()
    },
  }
}

/** Lets what was started and does not show end: a few turns of the event loop. */
export async function quiet(): Promise<void> {
  for (let i = 0; i < 30; i += 1) await new Promise((resolve) => setImmediate(resolve))
}
