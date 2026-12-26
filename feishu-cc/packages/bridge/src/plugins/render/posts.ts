// Which messages a turn is shown on, in order (spec §10.2, §10.4): what Claude did, on cards laid out as the terminal has
// it (process-card.ts), and its answer on a card of its own after them (turn-card.ts), as is a long text between two
// calls, such as a plan to be read before a question. A quick answer is that card alone. A pure plan over the turn; the messages are added one after another and never taken back, and a restart goes on
// from where they stood.

import { fullAt, isLong } from './process-card.ts'
import { cutText, TABLES } from './text.ts'
import { isSeen, type Turn } from './turn.ts'

/** A card of one text of the turn, from `offset` in the block `block` on. */
export interface TextPost {
  readonly kind: 'text'
  /** Null until it is sent. */
  messageId: string | null
  readonly block: number
  readonly offset: number
  /** Whether the turn went on after it was shown as its answer, which it stays. */
  kept: boolean
  /** When its message was sent, this text on it; left out for one that was there before the text. */
  sentAt?: number
}

/** A card of what Claude did: the blocks from `block` up to `to`. */
export interface ProcessPost {
  readonly kind: 'process'
  /** Null until it is sent. */
  messageId: string | null
  readonly block: number
  /** Where it ends; null while it goes on. */
  to: number | null
}

export type Post = TextPost | ProcessPost

/** The bytes of text a card takes: 25,000 less what stands above and below it. */
const ROOM = { bytes: 24_000, tables: TABLES }

export interface Plan {
  readonly turn: Turn
  readonly ended: boolean
  /** Whether the turn ended with an answer: its last text. */
  readonly answered: boolean
  /** Whether a card is due though Claude has written nothing yet. */
  readonly due: boolean
}

/** The block that is the answer; undefined while the turn runs, and for one that ended without. */
function answerOf({ turn: { blocks }, answered }: Plan): number | undefined {
  const last = blocks.length - 1
  return answered && blocks[last]?.kind === 'text' && isSeen(blocks[last]) ? last : undefined
}

/** Where the card of `post` ends in its text, `next` being the post after it. */
export function endOf(turn: Turn, post: TextPost, next: Post | undefined): number {
  if (next?.kind === 'text' && next.block === post.block) return next.offset
  const block = turn.blocks[post.block]
  return block?.kind === 'text' ? cutText(block.text, post.offset, ROOM) : post.offset
}

/** Adds to `posts` what the turn needs by now. */
export function extend(posts: Post[], plan: Plan): void {
  begin(posts, plan)
  for (;;) {
    const next = following(posts, plan)
    if (next === undefined) return
    posts.push(next)
  }
}

/**
 * The last card is a text or the process by what the turn is so far, and stays the same message as that changes: one
 * that has nothing yet, or only a text that turns out long or the answer, is that text's; a short text that may have
 * been the answer begins the process once more follows it.
 */
function begin(posts: Post[], plan: Plan): void {
  const last = posts.at(-1)
  const other = last?.kind === 'process' ? answerInstead(posts, last, plan) : last && processInstead(last, plan)
  if (last !== undefined && other !== undefined) posts[posts.length - 1] = { ...other, messageId: last.messageId }
}

function answerInstead(posts: readonly Post[], { block, to }: ProcessPost, plan: Plan): TextPost | undefined {
  const first = to === null ? postAt(plan, posts.length === 1 ? 0 : block) : undefined
  return first?.kind === 'text' ? first : undefined
}

function processInstead({ kept, offset, block }: TextPost, plan: Plan): ProcessPost | undefined {
  if (kept || offset > 0 || block === answerOf(plan) || isLongAt(plan.turn, block)) return undefined
  return plan.turn.blocks.slice(block + 1).some(isSeen) ? processAt(block) : undefined
}

function following(posts: readonly Post[], plan: Plan): Post | undefined {
  const last = posts.at(-1)
  if (last === undefined) return postAt(plan, 0) ?? (isBare(plan) ? processAt(0) : undefined)
  if (last.kind === 'text') return restOf(plan.turn, last) ?? postAt(plan, last.block + 1)
  last.to ??= endOfProcess(last, plan)
  return last.to === null ? undefined : postAt(plan, last.to)
}

/** The card that goes on where `post` is full; undefined when the text ends in it. */
function restOf(turn: Turn, post: TextPost): TextPost | undefined {
  const block = turn.blocks[post.block]
  const end = endOf(turn, post, undefined)
  return block?.kind === 'text' && end < block.text.length ? textAt(post.block, end) : undefined
}

/** Whether the turn is to be shown though there is nothing of it: it takes its time, or it ended so. */
function isBare({ turn, ended, due }: Plan): boolean {
  return (ended || due) && !turn.blocks.some(isSeen)
}

function endOfProcess({ block }: ProcessPost, plan: Plan): number | null {
  const { blocks } = plan.turn
  const long = blocks.findIndex((_, at) => at >= block && isLongAt(plan.turn, at))
  const end = answerOf(plan) ?? blocks.length
  const until = long === -1 ? end : Math.min(long, end)
  const full = fullAt(blocks.slice(0, until), block)
  return full < blocks.length || plan.ended ? full : null
}

/** Whether the block `at` is a text with a card of its own, wherever it is in the turn. */
function isLongAt({ blocks }: Turn, at: number): boolean {
  const block = blocks[at]
  return block?.kind === 'text' && isLong(block.text)
}

/** The post that begins with the block `at`; undefined when there is nothing to show from there on yet. */
function postAt(plan: Plan, at: number): Post | undefined {
  const from = plan.turn.blocks.findIndex((block, index) => index >= at && isSeen(block))
  if (from === -1) return undefined
  const isOwn = from === answerOf(plan) || isLongAt(plan.turn, from) || (at === 0 && isAlone(plan, from))
  return isOwn ? textAt(from, 0) : processAt(from)
}

/** Whether the first block seen is a text with nothing after it: it may be the answer, and is shown as one at once. */
function isAlone({ turn: { blocks }, ended }: Plan, from: number): boolean {
  return !ended && blocks[from]?.kind === 'text' && !blocks.slice(from + 1).some(isSeen)
}

function textAt(block: number, offset: number): TextPost {
  return { kind: 'text', messageId: null, block, offset, kept: false }
}

/** A card of the process to come, from the block `block` on. */
export function processAt(block: number): ProcessPost {
  return { kind: 'process', messageId: null, block, to: null }
}
