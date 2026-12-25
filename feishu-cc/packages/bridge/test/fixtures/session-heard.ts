// What the `heard` fixture (test/fixtures/claude-code-heard-plugins/heard/) heard of the core beside the `claude-code`
// fixture, for the tests of the plugin's events, stuck commands and `/feishu` (M6 ticket 27): every `session.state`,
// `turn.completed` and `inbound.stuck` the core raised, heard at the root, and every `/feishu on` and `/feishu off` the
// core dispatched to it through `command.terminal`, answered as the test says. One per test file, as a module is; a
// test resets it.

import type { CompletedTurn, SessionState, StuckCommand, TerminalCommand } from '../../src/host/contract.ts'

/** How the fixture answers a `/feishu` it is dispatched: the line, nothing ("not handled"), or a promise of either. */
export type TerminalAnswer = (command: TerminalCommand) => string | undefined | Promise<string | undefined>

/** By default, the line a handler that did the subcommand gives: it names what it did. */
function done(command: TerminalCommand): string {
  return `飞书：做了 ${command.args}`
}

export class SessionHeard {
  readonly states: { readonly sessionId: string; readonly state: SessionState }[] = []
  readonly turns: { readonly sessionId: string; readonly turn: CompletedTurn }[] = []
  readonly stuck: { readonly sessionId: string; readonly stuck: StuckCommand }[] = []
  /** Each `/feishu` dispatched to the fixture, in order. */
  readonly terminal: TerminalCommand[] = []
  answer: TerminalAnswer = done

  reset(): void {
    this.states.length = 0
    this.turns.length = 0
    this.stuck.length = 0
    this.terminal.length = 0
    this.answer = done
  }

  /** A `/feishu` dispatched to the fixture: kept, and answered as the test says. */
  dispatched(command: TerminalCommand): string | undefined | Promise<string | undefined> {
    this.terminal.push(command)
    return this.answer(command)
  }
}

export const sessionHeard = new SessionHeard()
