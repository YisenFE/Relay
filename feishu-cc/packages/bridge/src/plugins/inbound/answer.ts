// A slash command the session's agent answers without its terminal (spec §7.5), such as `/status`: it is not sent on, and
// what it shows comes as a card of its own in the topic (notices.ts).

import type { Draft, InboundContext, SessionsService } from '../../host/contract.ts'

/** Why such a command was not sent on: it was answered, so nothing says that it did not run. */
export const ANSWERED = '已在飞书里回答'

/** Whether the session's agent answers `draft` itself, which keeps it from the terminal. */
export async function answered(
  { text }: Draft,
  { kind, sessionId }: InboundContext,
  { sessions }: { readonly sessions: SessionsService },
): Promise<string | undefined> {
  if (kind !== 'slash' || sessionId === null) return undefined
  return (await sessions.answer(sessionId, text)) === undefined ? undefined : ANSWERED
}
