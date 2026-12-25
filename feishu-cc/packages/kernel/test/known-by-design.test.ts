// Known, by design: the review tests (planning prototype, reviews/hot-reload-tests/) whose expectation the kernel does not
// meet on purpose. They run as `todo`: their assertions are the reviewer's, unchanged, and they fail; the report lists
// them as TODO instead of failing the run. They are here so that the choice stays visible, not deleted quietly.
//
// R8a (from r8-batch-atomicity.test.ts): a batch `use([a, b])` is atomic only for the upgrades of live plugins.
// Fresh installs activate one at a time as their dependencies become live, and a dependent's setup() may use a
// dependency's service, so installs cannot stage together (docs/kernel-spec.md §8.4 G1, §17.2 "R8"). The narrowed
// claim is pinned by R8 in rv-hot-reload.test.ts.
//
// R8b, from the same file (upgrade a and install b in one batch: a failing b left a@2 committed), is gone: such a
// batch is refused since feishu-cc's M3 (docs/kernel-spec.md §18.10), which MB-refused in lifecycle.test.ts pins.
//
// R10a, R10b (from r10-module-reload-edges.test.ts) are not here: they tested createModuleReloader, which the package
// does not have (implementation ticket 02: no caller, the host never references it).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { deferred, hook, host, mk, until } from './fixture.ts'

const KNOWN =
  '已知、按设计 (known, by design): a batch commits its upgrades together; fresh installs activate one at a time (kernel-spec §8.4 G1)'

test(
  'R8a use([html, analytics]) (fresh installs): a call during the batch sees html without analytics',
  { todo: KNOWN },
  async () => {
    const { k } = mk({ setup: 2000 })
    const beforeEmit = hook.waterfall<string>('html/beforeEmit')
    const gate = deferred()
    let staging = false
    const html = host.plugin({
      name: 'html',
      version: '1.0.0',
      publishes: [beforeEmit],
      run: (s: string, ctx) => ctx.call(beforeEmit, `<html>${s}</html>`),
    })
    const analytics = host.plugin({
      name: 'analytics',
      version: '1.0.0',
      after: ['html'],
      taps: (tap) => [tap(beforeEmit, (page: string) => `${page}<script/>`)],
      async setup() {
        staging = true
        await gate.promise
      },
    })
    const installing = k.use([html, analytics])
    await until(() => staging)
    const during = await k.root.call(host.run, 'x')
    gate.resolve()
    await installing
    assert.equal(await k.root.call(host.run, 'x'), '<html>x</html><script/>')
    assert.equal(during, 'x', `G1: a call during use([html, analytics]) saw a mix of the batch: ${during}`)
  },
)
