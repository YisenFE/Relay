// The `cards` service (spec §4.3): the cards the plugins sent to Feishu, by message id, with the session and turn each
// belongs to, its role and its state, and whether it is still open for more; what redrawing, continuing a card and
// marking cards expired go by. A card's role and state are the words of the plugins that write them (later milestones
// add roles), so the core keeps them as given.

import { integer, orNull, type Read, type Row, text } from './columns.ts'
import { type Parts, Refused, refuse } from './parts.ts'

/** What `cards.record` takes. */
export interface NewCard {
  /** The Feishu message id of the card. */
  readonly messageId: string
  /**
   * The session it belongs to, wherever it was sent (an idle reminder of a session not taken over goes to the main
   * chat, spec §12.2); null for a card of no one session, such as a watch reminder or a summary of several.
   */
  readonly sessionId: string | null
  /** The turn it shows (spec §7.4); null for a card of no turn. */
  readonly promptId: string | null
  /** What it is: `turn`, `header`, `idle-reminder`, `watch-reminder`, `notice`, `question`, … */
  readonly role: string
  /** Where it stands, in its plugin's words, such as `expired`. */
  readonly state: string
  /** Whether it is still open for more content, rather than a new card. */
  readonly open: boolean
}

/** A card as the core holds it (spec §4.2 `cards`). */
export interface Card extends NewCard {
  /** When it was recorded, in ms on the injected clock. */
  readonly recordedAt: number
}

/** Which of a session's cards `cards.list` gives. */
export interface CardFilter {
  readonly role?: string
  readonly open?: boolean
}

/** The `cards` service as plugins call it. */
export interface CardsService {
  /** Records a card sent; refused when its message id is recorded already. */
  record(card: NewCard): Card
  /** Writes the card's state; refused for a card not recorded. */
  setState(messageId: string, state: string): Card
  /** Writes whether the card is still open for more; refused for a card not recorded. */
  setOpen(messageId: string, open: boolean): Card
  get(messageId: string): Card | undefined
  /** The cards of the session (null: of no session), as `filter` narrows them, in the order they were recorded. */
  list(sessionId: string | null, filter?: CardFilter): readonly Card[]
}

export class Cards implements CardsService {
  private readonly parts: Parts

  constructor(parts: Parts) {
    this.parts = parts
  }

  record(card: NewCard): Card {
    return this.parts.commits.run(() => {
      const c = card
      if (this.get(c.messageId) !== undefined) throw new Refused(`card ${c.messageId} is recorded already`)
      this.parts.db
        .prepare(
          `INSERT INTO cards (message_id, session_id, prompt_id, role, state, open, recorded_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(c.messageId, c.sessionId, c.promptId, c.role, c.state, c.open ? 1 : 0, this.parts.clock.now())
      return this.known(c.messageId)
    })
  }

  setState(messageId: string, state: string): Card {
    return this.set(messageId, 'UPDATE cards SET state = ? WHERE message_id = ?', state)
  }

  setOpen(messageId: string, open: boolean): Card {
    return this.set(messageId, 'UPDATE cards SET open = ? WHERE message_id = ?', open ? 1 : 0)
  }

  get(messageId: string): Card | undefined {
    const row = this.parts.db.prepare('SELECT * FROM cards WHERE message_id = ?').get(messageId)
    return row === undefined ? undefined : readCard(row)
  }

  list(sessionId: string | null, filter: CardFilter = {}): readonly Card[] {
    const open = filter.open === undefined ? null : Number(filter.open)
    return this.parts.db
      .prepare(
        `SELECT * FROM cards WHERE session_id IS ? AND (? IS NULL OR role = ?) AND (? IS NULL OR open = ?)
         ORDER BY recorded_at, message_id`,
      )
      .all(sessionId, filter.role ?? null, filter.role ?? null, open, open)
      .map(readCard)
  }

  /** Runs `update` with `value` on the card, which must be recorded. */
  private set(messageId: string, update: string, value: string | number): Card {
    return this.parts.commits.run(() => {
      this.parts.db.prepare(update).run(value, messageId)
      return this.known(messageId)
    })
  }

  private known(messageId: string): Card {
    return this.get(messageId) ?? refuse(`card ${messageId} is not recorded`)
  }
}

function readCard(row: Row): Card {
  const r: Read = { table: 'cards', row }
  return {
    messageId: text(r, 'message_id'),
    sessionId: orNull(r, 'session_id', text),
    promptId: orNull(r, 'prompt_id', text),
    role: text(r, 'role'),
    state: text(r, 'state'),
    open: integer(r, 'open') === 1,
    recordedAt: integer(r, 'recorded_at'),
  }
}
