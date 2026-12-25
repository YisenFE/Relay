// What the local fake Feishu pushes over the long connection as Feishu would (fake-feishu-ws.ts, FakeLongConnection.push):
// a person's message, as an event of im.message.receive_v1, and a click on a card button, as a card callback. Shared by
// the tests that run the real plugin on its real shells (feishu-contract.test.ts) and the acceptance run's self-test
// (acceptance-run.ts).

import type { Click } from './fake-feishu-service.ts'
import { MESSAGE_EVENT } from '../src/plugins/feishu/normalize.ts'
import { APP_ID } from './helpers.ts'

/** A person's message, as the test has it come from Feishu. */
export interface Incoming {
  readonly id: string
  readonly sender: string
  readonly chatId: string
  readonly threadId: string | null
  readonly text: string
  readonly at: number
}

/** `incoming` as Feishu pushes it over the long connection: a 2.0 event of im.message.receive_v1, of a `chatType` chat. */
export function messageFrame(incoming: Incoming, chatType: 'p2p' | 'group'): object {
  const { id, sender, chatId, threadId, text, at } = incoming
  const topic = threadId === null ? {} : { thread_id: threadId, root_id: 'om_root', parent_id: 'om_root' }
  const header = { event_id: `ev_${id}`, token: '', create_time: String(at), event_type: MESSAGE_EVENT }
  return {
    schema: '2.0',
    header: { ...header, tenant_key: 'fake_tenant_key', app_id: APP_ID },
    event: {
      message: {
        message_id: id,
        chat_id: chatId,
        chat_type: chatType,
        content: JSON.stringify({ text }),
        create_time: String(at),
        message_type: 'text',
        ...topic,
      },
      sender: { sender_id: { open_id: sender }, sender_type: 'user', tenant_key: 'fake_tenant_key' },
    },
  }
}

/** `click` as Feishu pushes a card callback over the long connection, the `n`-th of the test. */
export function clickFrame({ operator, messageId, value }: Click, n: number): object {
  return {
    schema: '2.0',
    header: {
      event_id: `ev_click_${String(n)}`,
      token: 'verification-token',
      create_time: '1797439727111',
      event_type: 'card.action.trigger',
      tenant_key: 'fake_tenant_key',
      app_id: APP_ID,
    },
    event: {
      operator: { open_id: operator },
      token: 'card-update-token',
      action: { tag: 'button', value },
      host: 'im_message',
      context: { open_message_id: messageId, open_chat_id: 'oc_p2p' },
    },
  }
}
