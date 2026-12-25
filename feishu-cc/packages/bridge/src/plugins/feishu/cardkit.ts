// What a stream of the `feishu` service sends (spec §8.8 "`stream` 的句柄"): the requests of CardKit, Feishu's card
// entity API, as its documents give them (2026-12-16): a card entity made of a JSON 2.0 card written as a string; the
// interactive message that shows it, whose content names it; the whole text of one text element, which the client
// shows as typed where the new text goes on from the old; the whole card in place of the card; and the card's streaming
// mode turned on or off. Each request on a card entity carries a sequence greater than any before it on that card. And
// how a whole card given to the stream becomes those requests: against the card Feishu shows, a change of the content
// of text elements alone is a request for each of them, and any other change a request of the whole card.

import type { Json } from '../../host/contract.ts'
import { type ApiRequest, isObject, type JsonObject } from './api.ts'
import type { Card } from './contract.ts'
import { type BucketOf, jsonRequest, SEGMENT } from './messages.ts'

/** Where card entities are made; a card entity's own requests go under `<CARDS_PATH>/<card ID>`. */
export const CARDS_PATH = '/open-apis/cardkit/v1/cards'

/**
 * How many requests a card entity's bucket sends a second (spec §8.2): 10, the most cautious of what Feishu's documents
 * say of one card entity.
 */
export const CARD_RATE = 10

/** The longest content the text streaming endpoint takes, in characters: 100,000 (spec §8.8). */
export const TEXT_MAX = 100_000

/**
 * Feishu's codes for a write to a card whose streaming mode is closed (spec §8.8): 200850, closed by Feishu once its
 * time ran out, and 300309, closed. For both, its documents say to turn it on again in the card's settings.
 */
export const STREAMING_CLOSED: readonly number[] = [200850, 300309]

/** Writing the whole text of one text element of a card, by its element_id. */
export interface TextCall {
  readonly kind: 'text'
  readonly element: string
  readonly content: string
}

/** One request on a card entity: a text element's content, the whole card, or the card's streaming mode on or off. */
export type Call =
  | TextCall
  | { readonly kind: 'card'; readonly card: Card }
  | { readonly kind: 'mode'; readonly streaming: boolean }

/** The bucket of a card entity's requests, by its ID (spec §8.2). */
export function cardBucket(cardId: string): BucketOf {
  return { bucket: `card:${cardId}`, rate: CARD_RATE }
}

/** `card` as a stream sends it: in streaming mode, whatever its caller's config says of that (spec §8.8). */
export function streamingCard(card: Card): Card {
  const config = card['config']
  return { ...card, config: { ...(isObject(config) ? config : {}), streaming_mode: true } }
}

/** The content of a message that shows the card entity `cardId`: a card of type `card` that names it. */
export function entityCard(cardId: string): Card {
  return { type: 'card', data: { card_id: cardId } }
}

/** Making a card entity of `card`. */
export function createRequest(card: Card): ApiRequest {
  return jsonRequest('POST', CARDS_PATH, cardJson(card))
}

/** `call` on the card entity `cardId`, as the `sequence`-th request on it. */
export function callRequest(cardId: string, call: Call, sequence: number): ApiRequest {
  const path = `${CARDS_PATH}/${cardId}`
  if (call.kind === 'text') {
    return jsonRequest('PUT', `${path}/elements/${call.element}/content`, { content: call.content, sequence })
  }
  if (call.kind === 'card') return jsonRequest('PUT', path, { card: cardJson(call.card), sequence })
  const settings = JSON.stringify({ config: { streaming_mode: call.streaming } })
  return jsonRequest('PATCH', `${path}/settings`, { settings, sequence })
}

/** A card as CardKit takes one: its JSON as a string, of type card_json. */
function cardJson(card: Card): Readonly<Record<string, string>> {
  return { type: 'card_json', data: JSON.stringify(card) }
}

/**
 * What takes the card Feishu shows, `shown`, to `card` (spec §8.8 "`stream` 的句柄"): nothing when the two are the
 * same; when they differ only in the content of text elements, a call for each of those, in the card's order; else a
 * call of the whole card. A text element is a `markdown` or a `plain_text` whose element_id can be a name in a path,
 * as Feishu's are; its content goes alone when the endpoint takes it, 1 to TEXT_MAX characters.
 */
export function changes(shown: Card, card: Card): Call[] {
  const texts: TextCall[] = []
  return alike(shown, card, texts) ? texts : [{ kind: 'card', card }]
}

/**
 * Whether `a` and `b` are the same but for the content of text elements of `b`; each such content that differs from
 * `a`'s goes in `texts`.
 */
function alike(a: Json | undefined, b: Json | undefined, texts: TextCall[]): boolean {
  if (isObject(a)) return isObject(b) && alikeObjects(a, b, texts)
  if (isList(a)) return isList(b) && a.length === b.length && b.every((item, i) => alike(a[i], item, texts))
  return a === b
}

/** `alike` for two objects: the same keys, each with alike values, save the content of a text element of `b`. */
function alikeObjects(a: JsonObject, b: JsonObject, texts: TextCall[]): boolean {
  const keys = Object.keys(b)
  if (keys.length !== Object.keys(a).length) return false
  const text = textOf(b)
  const skipped = text === undefined ? undefined : 'content'
  if (!keys.every((key) => Object.hasOwn(a, key) && (key === skipped || alike(a[key], b[key], texts)))) return false
  if (text !== undefined && a['content'] !== text.content) texts.push(text)
  return true
}

/** The call that writes the content of `node` alone, when `node` is a text element whose content can go so. */
function textOf(node: JsonObject): TextCall | undefined {
  const element = node['element_id']
  const content = node['content']
  const text = node['tag'] === 'markdown' || node['tag'] === 'plain_text'
  if (!text || typeof element !== 'string' || !SEGMENT.test(element)) return undefined
  return typeof content === 'string' && content.length > 0 && content.length <= TEXT_MAX
    ? { kind: 'text', element, content }
    : undefined
}

/**
 * `card` with the content of its element `call.element` as `call` writes it: the card Feishu shows once it took `call`
 * (spec §8.8). Feishu's element_ids are unique within a card, so the element of that ID is the one written.
 */
export function written(card: Card, call: TextCall): Card {
  return withContent(card, call.element, call.content)
}

/**
 * The card Feishu shows when it may or may not have taken `call` (spec §8.8), a call no answer came to that could be
 * trusted: `card` with what the call wrote unknown, so that the next frame writes it whatever it holds. A text's content
 * becomes NaN, which equals nothing, not even itself, and no card read from JSON holds; a whole card becomes an empty
 * card, which no card in streaming mode equals, since each has its config. The mode writes no content.
 */
export function unsure(card: Card, call: Call): Card {
  if (call.kind === 'text') return withContent(card, call.element, Number.NaN)
  return call.kind === 'card' ? {} : card
}

/** `card` with its element `element`, wherever it is, holding `content`. */
function withContent(card: Card, element: string, content: Json): Card {
  return Object.fromEntries(Object.entries(card).map(([key, value]) => [key, rewritten(value, element, content)]))
}

/** `node` with the element `element` in it, wherever it is, holding `content`. */
function rewritten(node: Json, element: string, content: Json): Json {
  if (isList(node)) return node.map((item) => rewritten(item, element, content))
  if (!isObject(node)) return node
  if (node['element_id'] === element) return { ...node, content }
  return withContent(node, element, content)
}

/** Whether a JSON value is a list. */
function isList(value: Json | undefined): value is readonly Json[] {
  return Array.isArray(value)
}
