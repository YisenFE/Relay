// A finished batch as the session hands it over (`batch.json`), and what keeps it from being shown. Pure: the file
// system and git come in as functions.

/** What one item looked like before or after. */
export interface Evidence {
  /** The commit it was made with. */
  readonly code: string
  /** Paths of pictures, from the directory of `batch.json`. */
  readonly pictures?: readonly string[]
  /** What a terminal showed, word for word. */
  readonly terminal?: string
}

export interface Item {
  /** Its number where the user wrote it. */
  readonly n: number
  /** The user's own words. */
  readonly said: string
  /** What is different now, in one sentence. */
  readonly now: string
  /** Why the user should look closely; an item without it is only glanced at. */
  readonly closely?: string
  readonly before?: Evidence
  readonly after?: Evidence
  /** How this item's evidence was made, where the batch's `how` does not hold. */
  readonly how?: string
  /** What nobody tried. */
  readonly untried?: string
  /** Versions to pick from. */
  readonly choices?: readonly { readonly name: string; readonly picture: string }[]
  /** Something only the user has. */
  readonly needs?: string
}

export interface Batch {
  readonly title: string
  /** The numbers of every item the user wrote, taken from their document and not from `items`. */
  readonly asked: readonly number[]
  /** The code the user gets, and the directories in which the evidence must have been made with that very code. */
  readonly delivered: { readonly repo: string; readonly commit: string; readonly paths: readonly string[] }
  /** How the evidence was made. */
  readonly how: string
  readonly items: readonly Item[]
}

const MOST_CHOICES = 3

/** What is wrong with the batch, a line each; empty when it may be shown. */
export function problemsOf(batch: Batch, has: (picture: string) => boolean, isDelivered: (commit: string) => boolean): string[] {
  const numbers = batch.items.map(item => item.n)
  const missing = batch.asked.filter(n => !numbers.includes(n))
  const extra = numbers.filter(n => !batch.asked.includes(n))
  const twice = numbers.filter((n, at) => numbers.indexOf(n) !== at)
  return [
    ...missing.map(n => `第 ${n} 条没有结果，做没做都要写上`),
    ...extra.map(n => `第 ${n} 条不在用户写的里面`),
    ...twice.map(n => `第 ${n} 条出现了两次`),
    ...batch.items.flatMap(item => problemsOfItem(item, has, isDelivered).map(problem => `第 ${item.n} 条${problem}`)),
  ]
}

function problemsOfItem(item: Item, has: (picture: string) => boolean, isDelivered: (commit: string) => boolean): string[] {
  const { said, now, before, after, untried, choices = [] } = item
  const lost = picturesOf(item).filter(picture => !has(picture))
  return [
    ...(said.trim() === '' || now.trim() === '' ? ['缺用户的原话，或者没写现在怎样'] : []),
    ...(isEmpty(after) && choices.length === 0 && !untried ? ['没有改之后的样子，也没写没试过什么'] : []),
    ...(isEmpty(before) && !isEmpty(after) && !untried ? ['没有改之前的样子，也没写为什么'] : []),
    ...(after !== undefined && !isDelivered(after.code) ? [`拍的是 ${after.code}，不是交付的那份代码`] : []),
    ...(choices.length > MOST_CHOICES ? [`给了 ${choices.length} 个选项，最多 ${MOST_CHOICES} 个`] : []),
    ...lost.map(picture => `缺图 ${picture}`),
  ]
}

export function picturesOf({ before, after, choices = [] }: Item): string[] {
  return [...(before?.pictures ?? []), ...(after?.pictures ?? []), ...choices.map(choice => choice.picture)]
}

function isEmpty(evidence: Evidence | undefined): boolean {
  return (evidence?.pictures ?? []).length === 0 && !evidence?.terminal
}

/** What the user pressed and wrote so far. The keys are item numbers. */
export interface Answers {
  readonly returned: Readonly<Record<string, string>>
  readonly picked: Readonly<Record<string, number>>
  readonly given: Readonly<Record<string, string>>
  /** How long the page was in front of the user. */
  readonly lookedMs: number
}

export const NO_ANSWERS: Answers = { returned: {}, picked: {}, given: {}, lookedMs: 0 }

/** `value` as answers to `batch`: whatever is not one of its items, or not of the right kind, is dropped. */
export function answersOf(batch: Batch, value: unknown): Answers {
  const from = isObject(value) ? value : {}
  const pick = <T>(key: string, fit: (item: Item, own: unknown) => T | undefined): Record<string, T> => {
    const own = isObject(from[key]) ? from[key] : {}
    return Object.fromEntries(batch.items.flatMap(item => {
      const fits = fit(item, own[item.n])
      return fits === undefined ? [] : [[String(item.n), fits]]
    }))
  }
  const words = (own: unknown): string | undefined => (typeof own === 'string' && own.trim() !== '' ? own.trim().slice(0, 2000) : undefined)
  const { lookedMs } = from
  return {
    returned: pick('returned', (_, own) => words(own)),
    picked: pick('picked', (item, own) => (typeof own === 'number' && item.choices?.[own] !== undefined ? own : undefined)),
    given: pick('given', (item, own) => (item.needs === undefined ? undefined : words(own))),
    lookedMs: typeof lookedMs === 'number' && lookedMs >= 0 ? Math.round(lookedMs) : 0,
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** What the session reads once the user has taken the batch. */
export function report(batch: Batch, { returned, picked, given, lookedMs }: Answers): string {
  const back = batch.items.filter(item => returned[item.n] !== undefined)
  const taken = batch.items.filter(item => returned[item.n] === undefined)
  const chosen = taken.filter(item => item.choices !== undefined)
  const wanted = taken.filter(item => item.needs !== undefined)
  return [
    `用户看完了「${batch.title}」。`,
    `收下 ${taken.length} 条${taken.length > 0 ? `：${taken.map(item => item.n).join('、')}` : ''}`,
    `退回 ${back.length} 条${back.length > 0 ? '，用户的原话：' : ''}`,
    ...back.map(item => `  第 ${item.n} 条「${returned[item.n]}」`),
    ...chosen.map(item => `第 ${item.n} 条${picked[item.n] === undefined ? '没挑，先照原来的' : `挑了「${item.choices?.[picked[item.n] ?? 0]?.name}」`}`),
    ...wanted.map(item => `第 ${item.n} 条${given[item.n] === undefined ? `还缺：${item.needs}` : `用户填了「${given[item.n]}」`}`),
    `页面在眼前的时间：${Math.max(1, Math.round(lookedMs / 60_000))} 分钟`,
  ].join('\n')
}
