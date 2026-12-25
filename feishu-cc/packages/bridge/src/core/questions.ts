// The `questions` service (spec §4.3, §7.6): the questions a session puts to the person in Feishu, a choice, a plan to
// approve or a notice that the terminal needs them, each open until it is answered or expires. A tool call has at most
// one open question: `open` checks it and refuses, and a partial unique index of the table holds it besides. An answered
// or expired question never changes again, so of a Feishu answer and a terminal answer the first one counts.

import { integer, json, oneOf, orNull, type Read, type Row, text } from './columns.ts'
import { type Parts, Refused, refuse } from './parts.ts'
import type { Json } from './plugin-store.ts'

/** What a question is (spec §4.2 `questions.kind`): a choice, a plan to approve, a notice of a prompt on the machine. */
export const QUESTION_KINDS = ['choice', 'plan', 'notice'] as const
export type QuestionKind = (typeof QUESTION_KINDS)[number]

/** Where a question stands: open, then answered or expired for good. */
export const QUESTION_STATUSES = ['open', 'answered', 'expired'] as const
export type QuestionStatus = (typeof QUESTION_STATUSES)[number]

/** What `questions.open` takes. */
export interface NewQuestion {
  /** The caller's id for it, unique. */
  readonly questionId: string
  readonly sessionId: string
  /** The tool call it asks about; null for one that asks about none, which the one-open-question rule does not hold. */
  readonly toolUseId: string | null
  readonly kind: QuestionKind
  /** The card it was asked on; null while none was sent. */
  readonly cardMessageId: string | null
  /** What the question says, as the plugin that asks it writes it; the core does not read it. */
  readonly payload: Json
}

/**
 * A question as the core holds it (spec §4.2 `questions`). Its payload and answer come back as JSON.parse gives them:
 * the store holds what any version of the plugin wrote, so the plugin checks them, as it does its store's values.
 */
export interface Question extends Omit<NewQuestion, 'payload'> {
  readonly payload: unknown
  readonly status: QuestionStatus
  /** What answered it, as the answering plugin wrote it; null unless it is answered. */
  readonly answer: unknown
  /** When it was opened, in ms on the injected clock. */
  readonly openedAt: number
}

/** What `answer` and `expire` did. */
export type Closed =
  /** The question was open and is answered, or expired, now. */
  | { readonly outcome: 'done'; readonly question: Question }
  /** It was not open (answered or expired already, or no such question): nothing changed. */
  | { readonly outcome: 'not-open'; readonly question: Question | undefined }

/** The `questions` service as plugins call it. */
export interface QuestionsService {
  /** Opens a question; refused when its id is taken, or its tool call has an open question already. */
  open(question: NewQuestion): Question
  /** An open question is answered with `answer`; any other is left as it is. */
  answer(questionId: string, answer: Json): Closed
  /** An open question expires (the person can no longer answer it in Feishu); any other is left as it is. */
  expire(questionId: string): Closed
  get(questionId: string): Question | undefined
  /** The session's questions, those in `status` only when it is given, in the order they were opened. */
  list(sessionId: string, status?: QuestionStatus): readonly Question[]
}

export class Questions implements QuestionsService {
  private readonly parts: Parts

  constructor(parts: Parts) {
    this.parts = parts
  }

  open(question: NewQuestion): Question {
    return this.parts.commits.run(() => {
      const q = question
      if (this.get(q.questionId) !== undefined) throw new Refused(`question ${q.questionId} exists already`)
      const asking = this.openFor(q.sessionId, q.toolUseId)
      if (asking !== undefined)
        throw new Refused(`tool call ${String(q.toolUseId)} has an open question already: ${asking}`)
      this.parts.db
        .prepare(
          `INSERT INTO questions
             (question_id, session_id, tool_use_id, kind, card_message_id, status, payload, opened_at)
           VALUES (?, ?, ?, ?, ?, 'open', ?, ?)`,
        )
        .run(
          q.questionId,
          q.sessionId,
          q.toolUseId,
          q.kind,
          q.cardMessageId,
          JSON.stringify(q.payload),
          this.parts.clock.now(),
        )
      return this.known(q.questionId)
    })
  }

  answer(questionId: string, answer: Json): Closed {
    return this.close(questionId, 'answered', JSON.stringify(answer))
  }

  expire(questionId: string): Closed {
    return this.close(questionId, 'expired', null)
  }

  get(questionId: string): Question | undefined {
    const row = this.parts.db.prepare('SELECT * FROM questions WHERE question_id = ?').get(questionId)
    return row === undefined ? undefined : readQuestion(row)
  }

  list(sessionId: string, status?: QuestionStatus): readonly Question[] {
    return this.parts.db
      .prepare(
        `SELECT * FROM questions WHERE session_id = ? AND (? IS NULL OR status = ?)
         ORDER BY opened_at, question_id`,
      )
      .all(sessionId, status ?? null, status ?? null)
      .map(readQuestion)
  }

  /** Moves an open question to `status`, with `answer` (JSON text or null); one not open stays as it is. */
  private close(questionId: string, status: 'answered' | 'expired', answer: string | null): Closed {
    return this.parts.commits.run(() => {
      const changed = this.parts.db
        .prepare(`UPDATE questions SET status = ?, answer = ? WHERE question_id = ? AND status = 'open'`)
        .run(status, answer, questionId)
      if (changed.changes === 0) return { outcome: 'not-open', question: this.get(questionId) }
      return { outcome: 'done', question: this.known(questionId) }
    })
  }

  /**
   * The id of the open question of the tool call `toolUseId` in the session; undefined when none, and for no tool call
   * (null), which `tool_use_id = NULL` never matches.
   */
  private openFor(sessionId: string, toolUseId: string | null): string | undefined {
    const row = this.parts.db
      .prepare(`SELECT question_id FROM questions WHERE session_id = ? AND tool_use_id = ? AND status = 'open'`)
      .get(sessionId, toolUseId)
    return row === undefined ? undefined : text({ table: 'questions', row }, 'question_id')
  }

  private known(questionId: string): Question {
    return this.get(questionId) ?? refuse(`question ${questionId} is not there`)
  }
}

function readQuestion(row: Row): Question {
  const r: Read = { table: 'questions', row }
  return {
    questionId: text(r, 'question_id'),
    sessionId: text(r, 'session_id'),
    toolUseId: orNull(r, 'tool_use_id', text),
    kind: oneOf(r, 'kind', QUESTION_KINDS),
    cardMessageId: orNull(r, 'card_message_id', text),
    status: oneOf(r, 'status', QUESTION_STATUSES),
    payload: written(r, 'payload'),
    answer: orNull(r, 'answer', written),
    openedAt: integer(r, 'opened_at'),
  }
}

/** A JSON column a plugin wrote, as JSON.parse gives it back: like the plugin store's values, the plugin checks it. */
function written(r: Read, column: string): unknown {
  return json(r, column, asParsed)
}

function asParsed(value: unknown): unknown {
  return value
}
