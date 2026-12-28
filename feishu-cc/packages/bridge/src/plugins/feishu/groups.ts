// Which chats are groups, as the `feishu` plugin knows them: by a message heard in each (spec §8.5 "群"). A topic of a
// group only comes to be after one, so whoever asks of a session's chat gets the answer, over restarts too. Everything
// else is the person's one-to-one chat with the bot.

import type { Store } from '../../host/contract.ts'

const GROUP = 'group:'

export class Groups {
  private readonly store: Store

  constructor(store: Store) {
    this.store = store
  }

  /** A message came in the group `chatId`. */
  heard(chatId: string): void {
    if (!this.has(chatId)) this.store.set(`${GROUP}${chatId}`, true)
  }

  has(chatId: string): boolean {
    return this.store.get(`${GROUP}${chatId}`) === true
  }
}
