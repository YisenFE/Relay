import { defined } from './defined.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { hook, KernelError } from '@excitedjs/dreamux-kernel'
import { bundle, bundler, createBundler } from './hosts/bundler/host.ts'
import { banner } from './hosts/bundler/plugins/banner.ts'
import { beforeEmit } from './hosts/bundler/plugins/html-api.ts'
import { html } from './hosts/bundler/plugins/html.ts'
import { injectAnalytics } from './hosts/bundler/plugins/inject-analytics.ts'
import { uppercase } from './hosts/bundler/plugins/uppercase.ts'
import { virtualModule } from './hosts/bundler/plugins/virtual-module.ts'

const files = {
  'src/main.js': `import { env } from 'virtual:env'\nimport './util.js'\nconsole.log("hello", env)`,
  'src/util.js': `export const x = "util"`,
}
const quiet = () => {
  const errors: KernelError[] = []
  return { errors, onError: (e: KernelError) => void errors.push(e) }
}

test('B1 host hooks first/first/waterfall/collect/notify with virtual-module, uppercase, banner(post)', async () => {
  const k = createBundler(quiet())
  const seen: string[] = []
  const probe = bundler.plugin({
    name: 'probe',
    version: '1.0.0',
    assets: (modules) => ({ fileName: 'manifest.json', source: JSON.stringify(modules.map((m) => m.id)) }),
    done: (out) => void seen.push(`done:${out.modules.length}`),
  })
  // Registration order deliberately puts banner first: 'post' still runs it after uppercase.
  await k.use([banner('built'), uppercase, virtualModule({ env: `export const env = "prod"` }), probe])
  const out = await bundle(k, files, 'src/main.js')
  assert.deepEqual(
    out.modules.map((m) => m.id),
    ['src/main.js', '\0virtual:env', 'src/util.js'],
  )
  assert.equal(
    defined(out.modules[0]).code,
    `/* built */\nimport { env } from 'virtual:env'\nimport './util.js'\nconsole.log("HELLO", env)`,
  )
  assert.equal(defined(out.modules[1]).code, `/* built */\nexport const env = "PROD"`)
  assert.deepEqual(out.assets, [
    { fileName: 'manifest.json', source: JSON.stringify(['src/main.js', '\0virtual:env', 'src/util.js']) },
  ])
  assert.deepEqual(seen, ['done:3'])
})

test('B2 html publishes beforeEmit (waterfall); inject-analytics taps it; non-owners cannot call it', async () => {
  const q = quiet()
  const k = createBundler(q)
  await k.use([injectAnalytics('UA-1'), html('demo')])
  const out = await bundle(k, files, 'src/util.js')
  assert.equal(defined(out.assets[0]).fileName, 'index.html')
  assert.match(
    defined(out.assets[0]).source,
    /<script src="src\/util.js"><\/script><script data-id="UA-1" src="\/analytics.js"><\/script><\/head>/,
  )

  // Runtime rejection: a plugin that bypasses the types and calls a hook it does not own.
  let rejected: unknown
  const sneaky = bundler.plugin({
    name: 'sneaky',
    version: '1.0.0',
    async done(_out, ctx) {
      try {
        // @ts-expect-error sneaky does not publish html/beforeEmit, so its ctx cannot call it
        await ctx.call(beforeEmit, { html: '', tags: [] })
      } catch (e) {
        rejected = e
      }
    },
  })
  await k.use(sneaky)
  await bundle(k, files, 'src/util.js')
  assert.ok(rejected instanceof KernelError)
  assert.equal(rejected.code, 'NOT_OWNER')
  assert.match(rejected.message, /sneaky cannot call html\/beforeEmit: only its owner html can/)
  // The host is not the owner either: rejected by the types and at runtime.
  // @ts-expect-error the host may only call host hooks
  await assert.rejects(k.root.call(beforeEmit, { html: '', tags: [] }), { code: 'NOT_OWNER' })
})

test('B3 ordering: pre/post + before/after by name, deterministic across registration orders; cycles are explicit', async () => {
  const mark = (name: string, extra: object = {}, order?: 'pre' | 'post') =>
    bundler.plugin({
      name,
      version: '1.0.0',
      ...extra,
      transform: order ? { order, handler: (c) => `${c}${name},` } : (c) => `${c}${name},`,
    })
  const plugins = [
    mark('a'),
    mark('b', { before: ['a'] }),
    mark('c', { after: ['d'] }),
    mark('d'),
    mark('late', {}, 'post'),
    mark('zz-early', {}, 'pre'),
  ]
  const permutations = [
    plugins,
    [...plugins].reverse(),
    [plugins[3], plugins[0], plugins[5], plugins[2], plugins[4], plugins[1]],
  ]
  const results = new Set<string>()
  for (const list of permutations) {
    const k = createBundler(quiet())
    for (const p of list) await k.use(defined(p)) // one at a time: registration order really differs
    results.add(defined((await bundle(k, { 'e.js': '' }, 'e.js')).modules[0]).code)
  }
  assert.deepEqual([...results], ['zz-early,b,a,d,c,late,'])

  const k = createBundler(quiet())
  await k.use(mark('x', { before: ['y'] }))
  await assert.rejects(k.use(mark('y', { before: ['x'] })), (e: KernelError) => {
    assert.equal(e.code, 'CYCLE')
    assert.match(e.message, /ordering cycle: x → y → x/)
    return true
  })
  assert.deepEqual(k.explain().rejected, [{ name: 'x', reason: 'ordering cycle: x → y → x' }])
  assert.deepEqual(
    k.explain().plugins.map((p) => p.name),
    ['x'],
  ) // nothing changed
})

test('B4 error attribution: plugin + hook, cause chain, innermost culprit, async stack names the tap', async () => {
  const k = createBundler(quiet())
  await k.use(
    bundler.plugin({
      name: 'breaks',
      version: '1.0.0',
      async transform(code, id) {
        await new Promise((r) => setTimeout(r, 1))
        if (id === 'boom.js') throw new Error('cannot transform')
        return code
      },
    }),
  )
  await assert.rejects(bundle(k, { 'boom.js': '' }, 'boom.js'), (e: KernelError) => {
    assert.equal(e.code, 'HANDLER')
    assert.equal(e.plugin, 'breaks')
    assert.equal(e.hook, 'transform')
    assert.equal(e.scope, 'root/build:1')
    assert.equal((e.cause as Error).message, 'cannot transform')
    return true
  })

  // Nested: A's transform calls A's own published hook `lint`; B's tap on it throws.
  const lint = hook.waterfall<string, [id: string]>('a/lint')
  async function failingLintTap(code: string): Promise<string> {
    await new Promise((r) => setTimeout(r, 1))
    throw new TypeError(`lint rejected ${code.length} chars`)
  }
  const k2 = createBundler(quiet())
  await k2.use([
    bundler.plugin({
      name: 'A',
      version: '1.0.0',
      publishes: [lint],
      async transform(code, id, ctx) {
        return ctx.call(lint, code, id)
      },
    }),
    bundler.plugin({ name: 'B', version: '1.0.0', taps: (tap) => [tap(lint, failingLintTap)] }),
  ])
  async function hostBuildEntry() {
    return await bundle(k2, { 'e.js': 'abc' }, 'e.js')
  }
  await assert.rejects(hostBuildEntry(), (e: KernelError) => {
    assert.deepEqual([e.plugin, e.hook], ['A', 'transform']) // outer frame
    assert.deepEqual({ ...e.culprit }, { plugin: 'B', hook: 'a/lint', scope: 'root/build:1', phase: 'call' }) // innermost culprit
    const inner = e.cause as KernelError
    assert.ok(inner instanceof KernelError)
    assert.deepEqual([inner.plugin, inner.hook], ['B', 'a/lint'])
    const original = inner.cause as Error
    assert.ok(original instanceof TypeError)
    assert.match(original.stack!, /failingLintTap/) // async stack survives: the tap function is named
    assert.match(e.stack!, /hostBuildEntry/) // and the kernel's own error keeps the host's async frames
    return true
  })
  const explained = k2.explain().plugins.find((p) => p.name === 'B')!
  assert.equal(explained.errors, 1)
  assert.equal(k2.explain().plugins.find((p) => p.name === 'A')!.errors, 0) // A is only the outer frame
})
