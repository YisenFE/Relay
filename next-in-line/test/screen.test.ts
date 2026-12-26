import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cut, draw, widthOf, wrap, type View } from '../src/screen.ts'
import type { Stop } from '../src/queue.ts'

const NOW = 1_800_000_000_000
const plain = (text: string): string => text.replace(/\x1b\[[\d;]*m/g, '')
const stop = (id: string, minutes: number): Stop => ({
  id,
  session: { id, pid: 1, name: `会话 ${id} 名字很长很长很长很长很长很长很长很长很长很长`, cwd: '/x', configDir: '/c', jobId: undefined, status: 'idle', waitingFor: undefined, statusSince: NOW, showsBatch: false },
  tail: { stopId: id, saidAt: NOW, said: '改好了。\n'.repeat(60), told: ['改一下'], question: undefined, approval: undefined },
  since: NOW - minutes * 60_000,
})
const view = (more: Partial<View> = {}): View => {
  const waiting = [stop('a', 40), stop('b', 5)]
  return { line: { waiting, stillRunning: [], setAside: [stop('c', 900)] }, shown: waiting[0], brief: { need: '缓存留 7 天还是 30 天', basis: '', advice: '', options: ['7 天', '30 天'] }, briefState: 'ready', firstPrompt: '', recall: false, asideOpen: true, input: '', notice: '', now: NOW, ...more }
}

test('no line is wider than the window and there are never too many, at any size', () => {
  for (const columns of [40, 80, 103, 104, 200]) {
    for (const rows of [8, 14, 24, 60]) {
      for (const [recall, onAside] of [[false, false], [true, false], [false, true]] as const) {
        const { lines, clicks, cursor } = draw(view({ recall, ...(onAside ? { shown: 'aside' } : {}), input: '审计那张表单独留九十天，别的都是七天'.repeat(4) }), columns, rows)
        assert.equal(lines.length, rows)
        for (const line of lines) assert.ok(widthOf(plain(line)) <= columns, `${columns}x${rows}: ${widthOf(plain(line))}`)
        for (const c of clicks) assert.ok(c.row < rows && c.from <= c.to && c.to < columns)
        if (cursor) assert.ok(cursor.column < columns)
      }
    }
  }
})

test('a click lands on the very words it is drawn under', () => {
  const { lines, clicks } = draw(view(), 160, 30)
  const under = (row: number, from: number, to: number): string => {
    const line = plain(lines[row] as string)
    return cut(line.slice(cut(line, from).length), to - from + 1)
  }
  const answer = clicks.find(c => c.click.do === 'answer')
  assert.ok(answer)
  assert.equal(under(answer.row, answer.from, answer.to), ' 7 天 ')
  const others = clicks.filter(c => c.click.do === 'go' && c.click.id === 'b')
  assert.equal(others.length, 1)
  assert.match(under(others[0]!.row, others[0]!.from, others[0]!.to), /^会话 b/)
})

test('standing on the title of the set-aside group, the last line says which arrow opens or closes it', () => {
  const last = (more: Partial<View>): string => plain(draw(view(more), 160, 30).lines.at(-1) as string)
  assert.match(last({ shown: 'aside', asideOpen: false }), /→ 展开/)
  assert.match(last({ shown: 'aside' }), /← 收起/)
  const { line } = view()
  assert.match(last({ line, shown: line.setAside[0] }), /← 收起/)
  assert.doesNotMatch(last({}), /展开|收起/)
})

test('what the arrows stand on is in sight, however long the list and small the window', () => {
  const setAside = Array.from({ length: 30 }, (_, i) => stop(`s${i}`, 900 + i))
  const line = { ...view().line, setAside }
  for (const [columns, rows] of [[160, 12], [60, 24]] as const) {
    for (const shown of ['aside', ...setAside] as const) {
      const marked = draw(view({ line, shown }), columns, rows).lines.map(plain).filter(text => text.includes('❯'))
      assert.equal(marked.length, 1)
      assert.ok(marked[0]?.includes(shown === 'aside' ? '放了两小时以上 30 个' : `会话 ${shown.id} `))
    }
  }
  const opened = draw(view({ line, shown: 'aside' }), 160, 12).lines.map(plain).join('\n')
  assert.match(opened, /会话 s0 /)
})

test('the options of a question it is held up on are shown and cannot be clicked', () => {
  const held = stop('a', 40)
  const shown = { ...held, session: { ...held.session, status: 'waiting' as const } }
  const { lines, clicks } = draw(view({ shown }), 160, 30)
  assert.ok(lines.some(line => plain(line).includes('30 天')))
  assert.equal(clicks.some(c => c.click.do === 'answer'), false)
})

test('wrapping loses nothing', () => {
  const text = '优惠那行 3 处 spacing 不对，照设计稿改。'.repeat(5)
  assert.equal(wrap(text, 17).join(''), text)
})
