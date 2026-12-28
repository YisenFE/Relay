// Changing a card already sent, for a plugin that has nothing better to do when Feishu does not take it than to log it.

import type { PluginLog } from '../host/contract.ts'
import type { Card, FeishuService } from '../plugins/feishu/contract.ts'

export interface ShowParts {
  readonly feishu: Pick<FeishuService, 'patch'>
  readonly log: PluginLog
}

/** Has the card `cardId` show `card`; a failure is logged as `event`. */
export async function show({ feishu, log }: ShowParts, event: string, cardId: string, card: Card): Promise<void> {
  try {
    await feishu.patch(cardId, card)
  } catch (error) {
    log.write('warn', event, { error, detail: { cardId } })
  }
}
