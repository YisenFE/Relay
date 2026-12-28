// The pieces the plugins make their Feishu cards of (JSON 2.0, spec §8.3), so that a card looks the same whoever sends
// it. Pure functions: a card is plain data until the `feishu` service sends it. A button carries its action's name, by
// which `card.action` finds its handler (spec §5.4), beside the arguments the handler reads back.

import type { Json } from '../host/contract.ts'
import type { Card, Content } from '../plugins/feishu/contract.ts'

/** The colours a card's header takes here. */
export type Tone = 'blue' | 'green' | 'grey' | 'orange' | 'red'

export type ButtonStyle = 'default' | 'primary' | 'danger'

/** One element of a card's body. */
export type Element = Readonly<Record<string, Json>>

/** Text in Feishu's Markdown; with `id`, unique in its card, a stream writes a change of it alone, as if typed. */
export function markdown(content: string, id?: string): Element {
  return { tag: 'markdown', content, ...(id === undefined ? {} : { element_id: id }) }
}

/** `markdown`, one size smaller. */
export function small(content: string, id?: string): Element {
  return { ...markdown(content, id), text_size: 'notation' }
}

/** Small grey text. */
export function note(content: string): Element {
  return small(`<font color='grey'>${content}</font>`)
}

export function divider(): Element {
  return { tag: 'hr' }
}

/** A button that calls the `card.action` handler of `action`, whose click carries `{ action, ...args }` as its value. */
export function button(
  text: string,
  action: string,
  args: Readonly<Record<string, Json>> = {},
  style: ButtonStyle = 'default',
): Element {
  return {
    tag: 'button',
    type: style,
    text: { tag: 'plain_text', content: text },
    behaviors: [{ type: 'callback', value: { ...args, action } }],
  }
}

/** The button that interrupts a turn, as `value` names it. Feishu asks before it sends the click: a thumb slips onto it. */
export function interruptButton(action: string, value: Readonly<Record<string, Json>>): Element {
  const asked = { title: '中断这个回合？', text: 'Claude 会停下手头的事；已经交给它、还没看到的话，会接着执行。' }
  const confirm = Object.fromEntries(
    Object.entries(asked).map(([part, content]) => [part, { tag: 'plain_text', content }]),
  )
  return { ...button('中断', action, value), confirm }
}

/** A topic of Feishu, by its chat's ID and its own. */
export interface Topic {
  readonly chatId: string
  readonly threadId: string
}

/** The link that opens the topic in Feishu, as Feishu itself gives it for a message of a topic. */
export function topicUrl({ chatId, threadId }: Topic): string {
  const query = new URLSearchParams({ open_chat_id: chatId, open_thread_id: threadId })
  return `https://applink.feishu.cn/client/thread/open?${query.toString()}`
}

/** A button that opens the topic in Feishu. */
export function topicButton(text: string, topic: Topic, style: ButtonStyle = 'default'): Element {
  return { tag: 'button', type: style, text: { tag: 'plain_text', content: text }, behaviors: openUrl(topicUrl(topic)) }
}

function openUrl(url: string): Element[] {
  return [{ type: 'open_url', default_url: url }]
}

/** The argument `name` of a click's value, as `button` put it there; undefined when there is none. */
export function argument(value: Json, name: string): Json | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  return (value as Readonly<Record<string, Json>>)[name]
}

/** Buttons side by side, wrapping when the screen is narrow. */
export function row(...items: readonly Element[]): Element {
  return {
    tag: 'column_set',
    flex_mode: 'flow',
    columns: items.map((item) => ({ tag: 'column', width: 'auto', elements: [item] })),
  }
}

/** `left` in the room there is, and `buttons` at the right edge, one above the other: one line of a list. */
export function listed(left: Element, buttons: readonly Element[]): Element {
  const small = buttons.map((made) => ({ ...made, size: 'small' }))
  return {
    tag: 'column_set',
    flex_mode: 'none',
    columns: [
      { tag: 'column', width: 'weighted', weight: 1, vertical_align: 'center', elements: [left] },
      { tag: 'column', width: 'auto', vertical_align: 'center', elements: small },
    ],
  }
}

/** Plain text, shown exactly as it is, line breaks included. */
export function exact(content: string): Element {
  return { tag: 'div', text: { tag: 'plain_text', content } }
}

/**
 * A form (spec §8.3): what is filled in stays on the person's side until its `submit` is pressed, whose click then
 * carries every field by its name. It goes in a card's body itself, never inside another element.
 */
export function form(name: string, elements: readonly Element[]): Element {
  return { tag: 'form', name, elements }
}

/** What a field of a form is besides its name: what stands above it, in it while it is empty, and in it at first. */
interface Field {
  readonly label?: string
  readonly placeholder?: string
  readonly value?: string
}

/** How many characters Feishu lets an input take. */
export const INPUT_LIMIT = 1000

/** A field of a form to type in; `rows` makes it that many lines high, and take line breaks. */
export function input(name: string, field: Field & { readonly rows?: number }): Element {
  const { label, placeholder = '', value = '', rows } = field
  return {
    tag: 'input',
    name,
    width: 'fill',
    max_length: INPUT_LIMIT,
    ...(label === undefined ? {} : { label: { tag: 'plain_text', content: label } }),
    placeholder: { tag: 'plain_text', content: placeholder },
    ...(value === '' ? {} : { default_value: value }),
    ...(rows === undefined ? {} : { input_type: 'multiline_text', rows }),
  }
}

/**
 * A field of a form to choose one of `options` in, each with a value of its own, or with `multiple` any of them; the
 * one of `value` is chosen at first.
 */
export function select(
  name: string,
  options: readonly { readonly text: string; readonly value: string }[],
  field: Omit<Field, 'label'> & { readonly multiple?: boolean } = {},
): Element {
  const { placeholder = '请选择', value, multiple = false } = field
  const at = options.findIndex((option) => option.value === value)
  return {
    tag: multiple ? 'multi_select_static' : 'select_static',
    name,
    width: 'fill',
    placeholder: { tag: 'plain_text', content: placeholder },
    ...(at === -1 ? {} : { initial_index: at + 1 }),
    options: options.map((option) => ({ text: { tag: 'plain_text', content: option.text }, value: option.value })),
  }
}

/** The button of a form that submits it: a click as `button`'s, which brings the form's fields too. */
export function submit(
  text: string,
  action: string,
  args: Readonly<Record<string, Json>> = {},
  style: ButtonStyle = 'default',
): Element {
  return { ...button(text, action, args, style), name: action, form_action_type: 'submit' }
}

/** What the person put in the field `name` of a submitted form; empty when they left it. */
export function typed(fields: Readonly<Record<string, Json>> | undefined, name: string): string {
  const value = fields?.[name]
  return typeof value === 'string' ? value.trim() : ''
}

/** Elements folded under a title until clicked. */
export function folded(title: string, elements: readonly Element[]): Element {
  return {
    tag: 'collapsible_panel',
    expanded: false,
    header: { title: { tag: 'plain_text', content: title } },
    elements,
  }
}

/** What a card has beside its elements. */
export interface CardOptions {
  readonly title?: string
  readonly tone?: Tone
  /** What the chat list and the phone's notification show. */
  readonly summary?: string
  /** Colours of the card's own by the names its text has them under, which begin with `cus-`, each `rgba(…)`. */
  readonly colors?: Readonly<Record<string, string>>
}

/** A whole card. */
export function card(elements: readonly Element[], options: CardOptions = {}): Card {
  const { title, tone = 'blue', summary, colors } = options
  return {
    schema: '2.0',
    config: {
      update_multi: true,
      ...(summary === undefined ? {} : { summary: { content: summary } }),
      ...(colors === undefined ? {} : { style: { color: inBothModes(colors) } }),
    },
    ...(title === undefined ? {} : { header: { title: { tag: 'plain_text', content: title }, template: tone } }),
    body: { elements },
  }
}

/** Each colour the same on a light screen and on a dark one. */
function inBothModes(colors: Readonly<Record<string, string>>): Element {
  return Object.fromEntries(
    Object.entries(colors).map(([name, color]) => [name, { light_mode: color, dark_mode: color }]),
  )
}

/** A card as the content of a message. */
export function cardContent(made: Card): Content {
  return { card: made }
}

/** Text shown as it is, its Markdown and tags without effect. */
export function plain(text: string): string {
  return text
    .replaceAll('&', '&#38;')
    .replaceAll('<', '&#60;')
    .replaceAll('>', '&#62;')
    .replace(/[*_~`|[\]]/g, (c) => `&#${String(c.charCodeAt(0))};`)
}

/** `text` on one line, cut to `length` characters. */
export function brief(text: string, length: number): string {
  // Of a long output only the beginning is read.
  const line = text
    .slice(0, length * 20)
    .replace(/\s+/g, ' ')
    .trim()
  const characters = Array.from(line)
  return characters.length <= length ? line : `${characters.slice(0, length - 1).join('')}…`
}
