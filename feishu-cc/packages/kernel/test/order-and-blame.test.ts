// These tests were added after implementation ticket 02's independent review: each pins a spec clause (order, versions,
// blame) that a mutant showed unguarded. The mutant ids and the spec clause are in each test's title.
import { defined } from './defined.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { host, hook, KernelError, mk, provide, service, type AnyHook, type AnyPlugin, type Service } from './fixture.ts'

type K = ReturnType<typeof mk>['k']
const state = (k: K, name: string) => {
  const p = k.explain().plugins.find((x) => x.name === name)!
  return `${p.state}${p.reason ? `: ${p.reason}` : ''}`
}
const ranks = (k: K) => Object.fromEntries(k.explain().plugins.map((p) => [p.name, p.rank]))

test("§4.1 deps name a scoped plugin verbatim: '@scope/name' is a plugin name, and its leading '@' means nothing more", async () => {
  const { k } = mk()
  await k.use(host.plugin({ name: 'wants', version: '1.0.0', deps: ['@acme/lib'] }))
  assert.equal(state(k, 'wants'), 'inactive: missing plugin @acme/lib')
  await k.use(host.plugin({ name: '@acme/lib', version: '1.2.0' }))
  assert.equal(state(k, 'wants'), 'active')
  // What was a range before feishu-cc's M3 (§18.1) is now part of the name, so it names a plugin that is not there.
  await k.use(host.plugin({ name: 'ranged', version: '1.0.0', deps: ['@acme/lib@^1'] }))
  assert.equal(state(k, 'ranged'), 'inactive: missing plugin @acme/lib@^1')
})

test('O-service-edge-dropped: §7 the provider of a service in deps ranks before its consumer, and its taps run first', async () => {
  const { k } = mk()
  const svc = service<{ m(): number }>('order/svc', { m: true })
  const heard: string[] = []
  await k.use([
    host.plugin({ name: 'alpha', version: '1.0.0', deps: [svc], note: () => void heard.push('alpha') }),
    host.plugin({
      name: 'zeta',
      version: '1.0.0',
      provides: [provide(svc, { m: () => 1 })],
      note: () => void heard.push('zeta'),
    }),
  ])
  assert.deepEqual(ranks(k), { zeta: 0, alpha: 1 })
  await k.root.call(host.note, '')
  assert.deepEqual(heard, ['zeta', 'alpha'])
})

test('O-optional-no-edges: §7 an optional plugin name or optional service ranks its target first: setups and taps follow that rank', async () => {
  for (const optional of [['zeta'], [service<{ m(): number }>('order/opt', { m: true })]] as const) {
    const { k } = mk()
    const log: string[] = []
    const svc = service<{ m(): number }>('order/opt', { m: true })
    await k.use([
      host.plugin({
        name: 'alpha',
        version: '1.0.0',
        optional,
        setup() {
          log.push('setup alpha')
        },
        note: () => void log.push('alpha'),
      }),
      host.plugin({
        name: 'zeta',
        version: '1.0.0',
        provides: [provide(svc, { m: () => 1 })],
        setup() {
          log.push('setup zeta')
        },
        note: () => void log.push('zeta'),
      }),
    ])
    assert.deepEqual(ranks(k), { zeta: 0, alpha: 1 })
    await k.root.call(host.note, '')
    assert.deepEqual(
      log,
      ['setup zeta', 'setup alpha', 'zeta', 'alpha'],
      `optional: ${typeof optional[0] === 'string' ? 'plugin name' : 'service'}`,
    )
  }
})

test("O-before-reversed: §7 before: ['y'] puts this plugin first: it ranks and sets up before y", async () => {
  const { k } = mk()
  const log: string[] = []
  await k.use([
    host.plugin({
      name: 'zeta',
      version: '1.0.0',
      before: ['alpha'],
      setup() {
        log.push('zeta')
      },
    }),
    host.plugin({
      name: 'alpha',
      version: '1.0.0',
      setup() {
        log.push('alpha')
      },
    }),
  ])
  assert.deepEqual(ranks(k), { zeta: 0, alpha: 1 })
  assert.deepEqual(log, ['zeta', 'alpha'])
})

test('X7b-after-edges-lose: §7 a named after edge beats the pre group: a pre tap of a plugin declared after b still runs after b', async () => {
  const { k } = mk()
  await k.use([
    host.plugin({ name: 'a', version: '1.0.0', after: ['b'], run: { order: 'pre', handler: (s: string) => `${s}a` } }),
    host.plugin({ name: 'b', version: '1.0.0', run: (s: string) => `${s}b` }),
  ])
  assert.equal(await k.root.call(host.run, ''), 'ba')
})

test('X5-opt-optional-hook-not-silenced: §4.2 listing a published hook in optional silences the degraded reason of a tap on it when no plugin publishes it', async () => {
  const { k } = mk()
  const moved = hook.notify('shared/moved')
  assert.deepEqual(
    await k.use(host.plugin({ name: 't', version: '1.0.0', optional: [moved], taps: (tap) => [tap(moved, () => {})] })),
    [{ name: 't', version: '1.0.0', state: 'active' }],
  )
  assert.equal(state(k, 't'), 'active')
})

// What `optional` excuses on a tap of a published hook (§4.2; feishu-cc's M5 ticket 15). `pub` publishes `event`; the
// tapper `t` taps the same id as `event` itself, as another kind, or as the same kind keyed.
const event = hook.parallel<[string]>('pub/event')
const asNotify = hook.notify<[string]>('pub/event')
const asKeyed = hook.parallel<[string]>('pub/event', { keyed: true })
type Publisher = 'missing' | 'failed' | 'inactive' | 'disabled' | 'live'

/** The tapper `t` of `pub/event` as `on` says, with `optional` as given. Its handler writes `on` to `heard`. */
function tapper(optional: readonly (string | AnyHook | Service)[], on: 'event' | 'notify' | 'keyed', heard: string[]) {
  const hear = () => void heard.push(on)
  return host.plugin({
    name: 't',
    version: '1.0.0',
    optional,
    taps: (tap) => [
      on === 'event' ? tap(event, hear) : on === 'notify' ? tap(asNotify, hear) : tap(asKeyed, { k: hear }),
    ],
  })
}

/** The state of `t` beside `pub` left as named, once the host has called `note`, which a live `pub` passes on to `event`. */
async function beside(how: Publisher, t: AnyPlugin): Promise<string> {
  const { k } = mk()
  const pub = { name: 'pub', version: '1.0.0', publishes: [event] }
  if (how === 'failed')
    await assert.rejects(
      k.use(
        host.plugin({
          ...pub,
          setup() {
            throw new Error('down')
          },
        }),
      ),
      { code: 'ACTIVATION_FAILED' },
    )
  if (how === 'inactive') await k.use(host.plugin({ ...pub, deps: ['absent'] }))
  if (how === 'live' || how === 'disabled') await k.use(host.plugin({ ...pub, note: (s, ctx) => ctx.call(event, s) }))
  if (how === 'disabled') await k.disable('pub')
  await k.use(t)
  await k.root.call(host.note, 'x')
  return state(k, 't')
}

test('X5-opt-hook-not-inactive: §4.2 a hook listed in optional lets its publisher be missing, failed, inactive or disabled: the tapper is active, with no reason', async () => {
  for (const how of ['missing', 'failed', 'inactive', 'disabled'] as const)
    assert.equal(await beside(how, tapper([event], 'event', [])), 'active', `publisher ${how}`)
})

test('X5-opt-name-excuses-missing: §4.2 a publisher named in optional may be failed, inactive or disabled, the tapper active with no reason; a missing one still degrades it, since no installed plugin publishes the hook', async () => {
  assert.equal(
    await beside('missing', tapper(['pub'], 'event', [])),
    'degraded: taps pub/event, which no installed plugin publishes',
  )
  for (const how of ['failed', 'inactive', 'disabled'] as const)
    assert.equal(await beside(how, tapper(['pub'], 'event', [])), 'active', `publisher ${how}`)
})

test('X10a-soft-problems-ignored, X10-publisher-state-not-reported: §4.2 with nothing in optional, a missing, failed, inactive or disabled publisher degrades the tapper, and the reason says which', async () => {
  const states: string[] = []
  for (const how of ['missing', 'failed', 'inactive', 'disabled'] as const)
    states.push(await beside(how, tapper([], 'event', [])))
  assert.deepEqual(states, [
    'degraded: taps pub/event, which no installed plugin publishes',
    'degraded: taps pub/event, but its publisher pub is failed',
    'degraded: taps pub/event, but its publisher pub is inactive',
    'degraded: taps pub/event, but its publisher pub is disabled',
  ])
})

test("X5-opt-any-kind-of-entry: §4.2 only an optional entry naming the tapped hook or its publisher excuses the publisher's absence: another hook, another plugin, or a service with the hook's id does not", async () => {
  const others = [hook.parallel<[string]>('pub/other'), 'other', service<{ m(): void }>('pub/event', { m: true })]
  assert.equal(
    await beside('missing', tapper(others, 'event', [])),
    'degraded: taps pub/event, which no installed plugin publishes',
  )
  assert.equal(
    await beside('disabled', tapper(others, 'event', [])),
    'degraded: taps pub/event, but its publisher pub is disabled',
  )
})

test('X5-opt-hook-hides-wrong-kind, X5-opt-name-hides-wrong-kind, X10d-keyed-mismatch-not-reported, X10d-keyed-not-named: §4.2 nothing in optional hides a live publisher of another kind, or of the same kind keyed the other way: with the hook listed, its publisher named or neither, the tapper is degraded, the reason names both kinds, and its handler never runs', async () => {
  for (const [on, token, as] of [
    ['notify', asNotify, 'notify'],
    ['keyed', asKeyed, 'keyed parallel'],
  ] as const)
    for (const [listed, optional] of [
      ['the hook', [token]],
      ['its publisher', ['pub']],
      ['nothing', []],
    ] as const) {
      const heard: string[] = []
      assert.equal(
        await beside('live', tapper(optional, on, heard)),
        `degraded: taps pub/event as ${as}, but pub publishes it as parallel`,
        `tapped as ${as}, optional lists ${listed}`,
      )
      assert.deepEqual(heard, [], `tapped as ${as}, optional lists ${listed}`)
    }
})

test('X5-opt-same-kind-heard: §4.2 a live publisher of the kind tapped: the handler runs and the tapper is active, with the hook listed, its publisher named or neither', async () => {
  for (const [listed, optional] of [
    ['the hook', [event]],
    ['its publisher', ['pub']],
    ['nothing', []],
  ] as const) {
    const heard: string[] = []
    assert.equal(await beside('live', tapper(optional, 'event', heard)), 'active', `optional lists ${listed}`)
    assert.deepEqual(heard, ['event'], `optional lists ${listed}`)
  }
})

test("E-culprit-pluginless-cause, C-timeout-not-blamed: §9.1 a timed-out call names the plugin that was running as its culprit, and counts it in that plugin's errors", async () => {
  const { k } = mk()
  await k.use(host.plugin({ name: 'slow', version: '1.0.0', run: () => new Promise<string>(() => {}) }))
  const e = await k.root.call(host.run.with({ timeout: 10 }), 'x').then(
    () => assert.fail('the call should time out'),
    (err: KernelError) => err,
  )
  assert.equal(e.code, 'TIMEOUT')
  assert.equal(e.plugin, 'slow')
  assert.equal((e.cause as KernelError).plugin, undefined, "the timer's own error names no plugin")
  assert.deepEqual(e.culprit, { plugin: 'slow', hook: 'run', scope: 'root', phase: 'call' })
  const p = k.explain().plugins.find((x) => x.name === 'slow')!
  assert.equal(p.errors, 1)
  assert.match(p.lastError ?? '', /run timed out after 10ms/)
})

test('X9d-service-error-blames-consumer: §9.1 an async service method failure is blamed on the provider (phase service), not on the consumer that used it', async () => {
  const { k } = mk()
  const svc = service<{ fail(): Promise<void> }>('blame/svc', { fail: true })
  let caught: KernelError | undefined
  await k.use([
    host.plugin({
      name: 'prov',
      version: '1.0.0',
      provides: [
        provide(svc, {
          fail: async () => {
            throw new Error('provider broke')
          },
        }),
      ],
    }),
    host.plugin({
      name: 'cons',
      version: '1.0.0',
      deps: [svc],
      cmd: {
        go: async (_s: string, ctx) => {
          try {
            await ctx.use(svc).fail()
          } catch (e) {
            caught = e as KernelError
          }
          return 'done'
        },
      },
    }),
  ])
  assert.equal(await k.root.call(host.cmd, 'go', ''), 'done')
  assert.ok(caught)
  assert.deepEqual(
    [caught.code, caught.plugin, caught.hook, caught.phase],
    ['HANDLER', 'prov', 'blame/svc.fail', 'service'],
  )
  assert.equal(caught.culprit.plugin, 'prov')
  const errors = Object.fromEntries(k.explain().plugins.map((p) => [p.name, p.errors]))
  assert.deepEqual(errors, { prov: 1, cons: 0 })
})

test("E-ACTIVATION_FAILED-code, E-ACTIVATION-not-reported: §9.3 a dependent activated as a side effect of another plugin's use() whose setup fails reaches onError as ACTIVATION_FAILED", async () => {
  const { k, errors } = mk()
  await k.use(
    host.plugin({
      name: 'app',
      version: '1.0.0',
      deps: ['lib'],
      setup() {
        throw new Error('boom')
      },
    }),
  )
  assert.equal(state(k, 'app'), 'inactive: missing plugin lib')
  // use(lib) names lib only, so its result cannot carry app's failure: onError is the only place it goes.
  assert.deepEqual(await k.use(host.plugin({ name: 'lib', version: '1.0.0' })), [
    { name: 'lib', version: '1.0.0', state: 'active' },
  ])
  assert.deepEqual(
    errors.map((e) => [e.code, e.plugin, e.phase]),
    [['ACTIVATION_FAILED', 'app', 'setup']],
  )
  assert.match(defined(errors[0]).message, /activation of app@1.0.0 failed and was rolled back: .*boom/)
  assert.match(state(k, 'app'), /^failed: activation of app@1.0.0 failed/)
})

test('UB-gap computeOrder §7 (cycle errors name the loop): a loop with a chain of two dependents downstream, which takes two rounds of pruning, is CYCLE naming the loop', async () => {
  const { k } = mk()
  // a and b are listed before the loop, so pruning reaches a only after b: one round would leave a and dead-end the walk.
  const err = await k
    .use([
      host.plugin({ name: 'a', version: '1', deps: ['y'] }),
      host.plugin({ name: 'b', version: '1', deps: ['a'] }),
      host.plugin({ name: 'x', version: '1', deps: ['y'] }),
      host.plugin({ name: 'y', version: '1', deps: ['x'] }),
    ])
    .then(
      () => undefined,
      (e: unknown) => e,
    )
  assert.ok(err instanceof KernelError, String(err))
  assert.deepEqual([err.code, err.message], ['CYCLE', 'ordering cycle: x → y → x'])
  assert.deepEqual(k.explain().plugins, [])
})

test('§7 (cycle errors name the loop): a loop of three is named whole, and a walk that enters a loop from outside it names only the loop', async () => {
  const cycleOf = async (plugins: Parameters<typeof host.plugin>[0][]) => {
    const { k } = mk()
    const err = await k.use(plugins.map((p) => host.plugin(p))).then(
      () => undefined,
      (e: unknown) => e,
    )
    assert.ok(err instanceof KernelError, String(err))
    assert.equal(err.code, 'CYCLE')
    return err.message
  }
  // Every name is in the loop, and the walk starts on it: all three are between the repeated first one.
  assert.equal(
    await cycleOf([
      { name: 'x', version: '1', deps: ['z'] },
      { name: 'y', version: '1', deps: ['x'] },
      { name: 'z', version: '1', deps: ['y'] },
    ]),
    'ordering cycle: x → y → z → x',
  )
  // a follows the loop p ↔ q and precedes the loop x ↔ y: it is left over with a successor, so pruning keeps it, and
  // the walk starts at a (first by name) and reaches x ↔ y. a is not part of the loop it names.
  assert.equal(
    await cycleOf([
      { name: 'a', version: '1', deps: ['p'] },
      { name: 'p', version: '1', deps: ['q'] },
      { name: 'q', version: '1', deps: ['p'] },
      { name: 'x', version: '1', deps: ['a', 'y'] },
      { name: 'y', version: '1', deps: ['x'] },
    ]),
    'ordering cycle: x → y → x',
  )
})
