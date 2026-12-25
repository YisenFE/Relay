// Toy host B: a mini chat bot with nested scopes process(root) -> room -> session -> message.
import {
  createKernel,
  defineHost,
  hook,
  scope,
  type Kernel,
  type KernelOptions,
  type Scope,
} from '@excitedjs/dreamux-kernel'

export interface Room {
  id: string
  title: string
}
export interface Session {
  id: string
  user: string
}
export interface Msg {
  id: string
  user: string
  text: string
}
export interface Tool {
  name: string
  description: string
}

export const room = scope<Room>('room')
export const session = scope<Session>('session', { parent: room })
export const message = scope<Msg>('message', { parent: session })

export const chat = defineHost({
  /** Every inbound message, before anything answers it. Observers only; failures are reported, not fatal. */
  inbound: hook.notify<[msg: Msg]>('inbound'),
  /** Slash commands by name: the first handler that returns a string answers. */
  command: hook.first<[args: string[], msg: Msg], string>('command', { keyed: true }),
  /** Tools offered in a session: every contributor adds its own. */
  tools: hook.collect<[], Tool>('tools'),
  /** The outgoing text, refined by each handler in turn. */
  reply: hook.waterfall<string, [msg: Msg]>('reply'),
  room,
  session,
  message,
})

export type ChatKernel = Kernel<typeof chat.members>
export type ChatScope = Scope<typeof chat.members>
export const createChat = (o?: KernelOptions): ChatKernel => createKernel(chat, o)

/** The host's fixed per-message pipeline: open a message scope, observe, answer, refine, close. */
export async function handle(s: ChatScope, msg: Msg): Promise<string> {
  const m = await s.open(message, msg, msg.id)
  try {
    await m.call(chat.inbound, msg)
    let text = `echo: ${msg.text}`
    if (msg.text.startsWith('/')) {
      const [name = '', ...args] = msg.text.slice(1).split(/\s+/)
      text = (await m.call(chat.command, name, args, msg)) ?? `unknown command /${name}`
    }
    return await m.call(chat.reply, text, msg)
  } finally {
    await m.close()
  }
}

let seq = 0
export const say = (user: string, text: string): Msg => ({ id: `m${++seq}`, user, text })

/** Open a room and one session in it (a common test fixture). */
export async function openSession(
  k: ChatKernel,
  roomId: string,
  user: string,
): Promise<{ room: ChatScope; session: ChatScope }> {
  const r = await k.root.open(room, { id: roomId, title: roomId }, roomId)
  const s = await r.open(session, { id: `${roomId}-${user}`, user }, user)
  return { room: r, session: s }
}
