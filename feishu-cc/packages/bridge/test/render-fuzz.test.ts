// Turns made up at random (src/plugins/render/posts.ts, process-card.ts), drawn after each thing that happens as the
// plugin draws them: whatever comes in whatever order, each text and call is on the cards once at the end, a message
// keeps its place, and no card is over what Feishu takes. `FUZZ_TURNS` runs more of them.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Json, SessionUpdate } from '../src/host/contract.ts'
import { cameOf, lookOf } from '../src/plugins/claude-code/look.ts'
import { endOf, extend, type Post } from '../src/plugins/render/posts.ts'
import { processCard } from '../src/plugins/render/process-card.ts'
import { bytesOf, tablesIn } from '../src/plugins/render/text.ts'
import { type Ending, pageOf } from '../src/plugins/render/turn-card.ts'
import { type Turn, turnOf } from '../src/plugins/render/turn.ts'
import { readCard } from './render-turns.ts'

/** Numbers that look random and are the same each time (mulberry32). */
function dice(seed: number): (sides: number) => number {
  let state = seed
  return (sides) => {
    state = (state + 0x6d2b79f5) | 0
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
    return ((mixed ^ (mixed >>> 14)) >>> 0) % sides
  }
}

const FORMS: readonly ((mark: string) => string)[] = [
  (mark) => `${mark} 一句普通的话，带 \`代码\` 和 **粗体**。\n`,
  (mark) => `- ${mark} <b>"\\ & _x_ | y\n`,
  (mark) => `\n| ${mark} | b |\n|---|---|\n| 1 | 2 |\n\n`,
  (mark) => `\n\`\`\`ts\n${mark} <at id=all> "\\\n\`\`\`\n`,
  (mark) => `## ${mark}\n\n`,
]

class Play {
  private readonly roll: (sides: number) => number
  private readonly textOnly: boolean
  private readonly updates: SessionUpdate[] = []
  private readonly marks: string[] = []
  private readonly running: { readonly id: string; readonly name: string; readonly input: Json }[] = []
  private posts: Post[] = []
  private typed = ''
  private sent = 0
  private ending: Ending | undefined

  constructor(seed: number) {
    this.roll = dice(seed)
    this.textOnly = seed % 7 === 0
  }

  run(): void {
    for (let steps = 5 + this.roll(40); steps > 0; steps -= 1) this.step()
    while (this.running.length > 0) this.returned()
    this.commit(this.roll(2) === 0 ? 'end_turn' : 'tool_use')
    this.end()
    const all = this.draw().join('\n')
    for (const mark of this.marks) assert.equal(all.split(mark).length - 1, 1, `${mark} is there once:\n${all}`)
    assert.doesNotMatch(all, /Working…/)
  }

  private step(): void {
    const which = this.roll(13)
    if (which < 5) this.type()
    else if (which < 8) this.call()
    else if (which < 10) this.returned()
    else if (which === 10) this.restart()
    else if (which === 11) this.note()
    else this.stopAndGoOn()
    this.draw()
  }

  /** A text grows, by a little or by a lot, and may be in the transcript then. */
  private type(): void {
    for (let parts = 1 + this.roll(this.roll(6) === 0 ? 400 : 6); parts > 0; parts -= 1) {
      const mark = `«t${String(this.marks.length)}»`
      this.marks.push(mark)
      this.typed += FORMS[this.roll(FORMS.length)]?.(mark) ?? ''
    }
    this.draw()
    if (this.roll(3) > 0) this.commit('tool_use')
  }

  /** A note on the way, a sentence most times. */
  private note(): void {
    this.commit('tool_use')
    const mark = `«n${String(this.marks.length)}»`
    if (!this.textOnly) this.marks.push(mark)
    const text = `${mark} ${FORMS[this.roll(FORMS.length)]?.('') ?? ''}${'说明_'.repeat(this.roll(this.roll(6) === 0 ? 3000 : 20))}`
    this.add('progress_note', { text })
  }

  private commit(stopReason: string): void {
    if (this.typed !== '') this.add('message_chunk', { role: 'assistant', text: this.typed, stopReason })
    this.typed = ''
  }

  private call(): void {
    this.commit('tool_use')
    for (let calls = 1 + this.roll(this.roll(5) === 0 ? 60 : 3); calls > 0; calls -= 1) {
      const id = `c${String(this.updates.length)}`
      const mark = `(«${id}»`
      const [name, input] = [
        ['Bash', { command: `«${id}») ${'x'.repeat(this.roll(300))}` }],
        ['Edit', { file_path: `«${id}») ${'深_'.repeat(this.roll(200))}` }],
        ['Agent', { description: `«${id}») "\\` }],
      ][this.roll(3)] as [string, Json]
      if (!this.textOnly) this.marks.push(mark)
      this.running.push({ id, name, input })
      this.add('tool_call', { toolUseId: id, name, input, look: lookOf(name, input, '/') as unknown as Json })
    }
  }

  /** The result of any call that runs comes, before or after another's. */
  private returned(): void {
    const [call] = this.running.splice(this.roll(this.running.length || 1), 1)
    if (call === undefined) return
    const failed = this.roll(4) === 0
    const result = { structuredPatch: [{ lines: Array.from({ length: this.roll(200) }, () => '+"\\一行 ```') }] }
    const output = failed ? `Exit code 1 ${'"\\'.repeat(this.roll(2000))}` : ''
    const came = failed ? '' : cameOf(call.name, call.input, result, '/')
    this.add('tool_call_update', { toolUseId: call.id, status: failed ? 'failed' : 'completed', result, output, came })
  }

  /** The bridge starts again: it knows what it saved, and nothing of what was typed; the transcript has it all later. */
  private restart(): void {
    const typed = this.typed
    this.typed = ''
    this.posts = JSON.parse(JSON.stringify(this.posts)) as Post[]
    this.draw()
    this.typed = typed
    this.commit('tool_use')
  }

  /** The turn is taken for ended, or its takeover stops, and goes on: as `reopen` of session-cards.ts has it. */
  private stopAndGoOn(): void {
    this.end()
    this.draw()
    this.commit('tool_use')
    const last = this.posts.at(-1)
    if (last?.kind === 'text') last.kept = true
    else if (last !== undefined) last.to = null
    this.ending = undefined
  }

  private end(): void {
    const last = this.updates.at(-1)
    const isAnswer = this.typed !== '' || last?.kind === 'message_chunk'
    this.ending = isAnswer ? 'answer' : (['aborted', 'error', 'ended'] as const)[this.roll(3)]
  }

  private add(kind: string, content: Json): void {
    this.updates.push({ kind, uuid: `u${String(this.updates.length)}`, promptId: 'p', committed: true, content })
  }

  private turn(): Turn {
    const whole = turnOf(this.updates, this.typed)
    if (!this.textOnly) return whole
    return { ...whole, blocks: whole.blocks.map((b) => (b.kind === 'text' ? b : { kind: 'text', text: '' })) }
  }

  /** What the cards say now, each checked against what Feishu takes, each message where it was. */
  private draw(): string[] {
    const { posts, ending } = this
    const turn = this.turn()
    const ids = posts.map(({ messageId }) => messageId)
    extend(posts, { turn, ended: ending !== undefined, answered: ending === 'answer', due: false })
    for (const [index, id] of ids.entries()) assert.equal(posts[index]?.messageId, id, 'a message keeps its place')
    for (const post of posts) post.messageId ??= `om_${String((this.sent += 1))}`
    return posts.map((post, index) => {
      const card = this.cardOf(turn, post, index)
      const shown = readCard(card)
      assert.ok(bytesOf(card) <= 28_000, `${String(bytesOf(card))} bytes`)
      assert.ok((JSON.stringify(card).match(/"tag":/g)?.length ?? 0) <= 200, 'elements')
      assert.ok(tablesIn(shown.replaceAll('  ', '')) <= 3, 'tables')
      return shown
    })
  }

  private cardOf(turn: Turn, post: Post, index: number): ReturnType<typeof pageOf> {
    const later = this.posts.slice(index + 1)
    const base = { turn, ending: this.ending, opens: index === 0, late: undefined, bare: false }
    if (post.kind === 'text') {
      return pageOf({ ...base, closes: later.length === 0 }, post, endOf(turn, post, later[0]))
    }
    const rest = later.some(({ kind }) => kind === 'process') ? 'process' : 'answer'
    const followedBy = later.length === 0 ? 'nothing' : rest
    const to = post.to ?? turn.blocks.length
    const stops = this.typed === '' ? { sessionId: 's', promptId: 'p' } : undefined
    return processCard({ ...base, from: post.block, to, followedBy, granularity: 'summary', stops })
  }
}

test('whatever happens in a turn, each text and call is on its cards once, no message moves, and no card is too much', () => {
  const turns = Number(process.env['FUZZ_TURNS'] ?? 100)
  const from = Number(process.env['FUZZ_FROM'] ?? 1)
  for (let seed = from; seed < from + turns; seed += 1) {
    try {
      new Play(seed).run()
    } catch (error) {
      throw new Error(`turn ${String(seed)}`, { cause: error })
    }
  }
})
