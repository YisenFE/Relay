// Added after implementation ticket 02's independent review: each test pins a spec clause on plugin lifecycle
// operations (§3.5, §8.1, §8.4 G2 G7 G9 G15, §10, §15.1 item 17) that a surviving mutant showed unguarded.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { deferred, hook, host, mk, room, tick, until, type KernelError, type PluginStatus } from './fixture.ts'

test('G7-REENTRANT-after-done (§3.5, G7): a lifecycle request from a timer set in setup(), made after that operation finished, is allowed', async () => {
  const { k } = mk()
  const later = deferred()
  let request: Promise<PluginStatus[]> | undefined
  await k.use(
    host.plugin({
      name: 'starter',
      version: '1.0.0',
      // The timer is started inside the 'use' operation, so it runs in that operation's context; it asks only once that operation is over.
      setup() {
        setTimeout(
          () =>
            void later.promise.then(() => {
              request = k.use(host.plugin({ name: 'fallback', version: '1.0.0' }))
            }),
          0,
        )
      },
    }),
  )
  later.resolve()
  await until(() => request !== undefined)
  assert.deepEqual(await request, [{ name: 'fallback', version: '1.0.0', state: 'active' }])
})

test('G15-no-inqueue-wait (§15.1 item 17, G15): an enable() queued behind a disable() of the same name waits, inside the queue, for that retirement', async () => {
  const { k } = mk({ dispose: 5000 })
  const log: string[] = []
  const closing = deferred()
  let n = 0
  await k.use(
    host.plugin({
      name: 'port',
      version: '1.0.0',
      setup(ctx) {
        const id = ++n
        ctx.resource(
          'sock',
          () => {
            log.push(`open#${id}`)
            return id
          },
          async () => {
            log.push(`closing#${id}`)
            await closing.promise
            log.push(`close#${id}`)
          },
        )
      },
    }),
  )
  // Requested in this order in one tick: when enable() is requested, 'port' is still live, so only the in-queue wait can hold it.
  const disabled = k.disable('port')
  const enabled = k.enable('port')
  await disabled
  await until(() => log.includes('closing#1'))
  await tick()
  assert.deepEqual(
    log,
    ['open#1', 'closing#1'],
    'the new generation must not open the port while the old one is still closing it',
  )
  closing.resolve()
  assert.deepEqual(await enabled, { name: 'port', version: '1.0.0', state: 'active' })
  assert.deepEqual(log, ['open#1', 'closing#1', 'close#1', 'open#2'])
})

test('L-no-FIFO (§3.5): lifecycle operations run one at a time, in request order', async () => {
  const { k } = mk({ setup: 5000 })
  const gate = deferred()
  const log: string[] = []
  const a = k.use(
    host.plugin({
      name: 'a',
      version: '1.0.0',
      async setup() {
        log.push('a start')
        await gate.promise
        log.push('a end')
      },
    }),
  )
  const b = k.use(
    host.plugin({
      name: 'b',
      version: '1.0.0',
      setup() {
        log.push('b start')
      },
    }),
  )
  await until(() => log.includes('a start'))
  await tick()
  await tick()
  assert.deepEqual(
    log,
    ['a start'],
    "the second use() must not start (nor start a's setup again) while the first is running",
  )
  gate.resolve()
  await Promise.all([a, b])
  assert.deepEqual(log, ['a start', 'a end', 'b start'])
})

test('LC-reuse-keeps-failure, LC-reuse-keeps-old-object (§3.5 use): use() of a failed name takes the new object and has its failure cleared', async () => {
  const { k } = mk()
  await assert.rejects(
    k.use(
      host.plugin({
        name: 'f',
        version: '1.0.0',
        setup() {
          throw new Error('boom')
        },
      }),
    ),
    { code: 'ACTIVATION_FAILED' },
  )
  assert.equal(k.explain().plugins.find((p) => p.name === 'f')!.state, 'failed')
  let ran = 0
  assert.deepEqual(
    await k.use(
      host.plugin({
        name: 'f',
        version: '1.1.0',
        setup() {
          ran++
        },
      }),
    ),
    [{ name: 'f', version: '1.1.0', state: 'active' }],
  )
  assert.equal(ran, 1)
})

test('LC-reuse-keeps-disabled (§3.5 use): use() of a disabled name enables it again', async () => {
  const { k } = mk()
  await k.use(host.plugin({ name: 'd', version: '1.0.0' }))
  await k.disable('d')
  assert.equal(k.explain().plugins.find((p) => p.name === 'd')!.state, 'disabled')
  assert.deepEqual(await k.use(host.plugin({ name: 'd', version: '1.1.0' })), [
    { name: 'd', version: '1.1.0', state: 'active' },
  ])
})

test('LC-reuse-keeps-old-object (§3.5 use): use() of an inactive name takes the new object, so its new deps are the ones evaluated', async () => {
  const { k } = mk()
  assert.deepEqual(await k.use(host.plugin({ name: 'i', version: '1.0.0', deps: ['absent'] })), [
    { name: 'i', version: '1.0.0', state: 'inactive', reason: 'missing plugin absent' },
  ])
  assert.deepEqual(await k.use(host.plugin({ name: 'i', version: '1.1.0' })), [
    { name: 'i', version: '1.1.0', state: 'active' },
  ])
  assert.deepEqual(k.explain().plugins.find((p) => p.name === 'i')!.deps, [])
})

test('LC-enable-keeps-failure (§3.5 enable, §8.1 "enable() → re-evaluated"): enable() of a plugin whose setup failed clears the failure and retries it', async () => {
  const { k } = mk()
  let attempts = 0
  await assert.rejects(
    k.use(
      host.plugin({
        name: 'flaky',
        version: '1.0.0',
        setup() {
          if (++attempts === 1) throw new Error('port busy')
        },
      }),
    ),
    { code: 'ACTIVATION_FAILED' },
  )
  await k.disable('flaky')
  assert.deepEqual(await k.enable('flaky'), { name: 'flaky', version: '1.0.0', state: 'active' })
  assert.equal(attempts, 2)
})

test('G9-settled-single-pass (§3.5 settled, G7): settled() also waits for a retirement that a dispose() started while it was waiting', async () => {
  const { k } = mk({ dispose: 5000 })
  const log: string[] = []
  const aGate = deferred()
  const bGate = deferred()
  await k.use(
    host.plugin({
      name: 'b',
      version: '1.0.0',
      setup: () => ({
        dispose: async () => {
          log.push('b disposing')
          await bGate.promise
          log.push('b disposed')
        },
      }),
    }),
  )
  await k.use(
    host.plugin({
      name: 'a',
      version: '1.0.0',
      setup: () => ({
        dispose: async () => {
          log.push('a disposing')
          await aGate.promise
          void k.disable('b')
          log.push('a disposed')
        },
      }),
    }),
  )
  await k.disable('a')
  await until(() => log.includes('a disposing'))
  let settled = false
  const waiting = k.settled().then(() => {
    settled = true
  })
  aGate.resolve()
  await until(() => log.includes('b disposing'))
  await tick()
  assert.equal(settled, false, "settled() resolved while b's retirement, started by a's dispose(), was still running")
  bGate.resolve()
  await waiting
  assert.deepEqual(log, ['a disposing', 'a disposed', 'b disposing', 'b disposed'])
})

test('X-rejected-not-cleared (§10 explain().rejected): a name refused by use() and then installed by a later use() is no longer listed as rejected', async () => {
  const { k } = mk()
  await assert.rejects(k.use({ name: 'x', version: '1.0.0', bogus: 1 } as never), { code: 'INVALID' })
  assert.deepEqual(
    k.explain().rejected.map((r) => r.name),
    ['x'],
  )
  await k.use(host.plugin({ name: 'x', version: '1.0.0' }))
  // An operator's status command must not keep reporting a problem that is gone.
  assert.deepEqual(k.explain().rejected, [])
})

test('G2-dispose-before-aborted-calls-settle (§8.2, G2): after the drain times out, disposal starts only once the aborted calls have settled', async () => {
  const { k } = mk({ drain: 30 })
  const started = deferred()
  let inflightAtDispose: unknown
  await k.use(
    host.plugin({
      name: 'p',
      version: '1.0.0',
      note: () => {
        started.resolve()
        return new Promise<void>(() => {})
      },
      setup: () => ({
        dispose: () => {
          inflightAtDispose = k.explain().inflight
        },
      }),
    }),
  )
  const call = k.root.call(host.note, 'x').then(
    () => 'resolved',
    (e: KernelError) => e.code,
  )
  await started.promise
  await k.disable('p')
  assert.equal(await call, 'ABORTED')
  await k.settled()
  assert.deepEqual(inflightAtDispose, [], 'dispose() ran while the aborted call was still in flight')
})

test("UB-gap Runtime.use (§7 and §8.3 step 1: a batch's prospective order sorts its own setups): a batch upgrade listed against the dependency order still runs the dependency's setup first", async () => {
  const { k } = mk()
  const log: string[] = []
  const a = (v: string) =>
    host.plugin({
      name: 'a',
      version: v,
      setup() {
        log.push(`a@${v}`)
      },
    })
  const b = (v: string) =>
    host.plugin({
      name: 'b',
      version: v,
      deps: ['a'],
      setup() {
        log.push(`b@${v}`)
      },
    })
  await k.use([a('1'), b('1')])
  log.length = 0
  await k.use([b('2'), a('2')])
  assert.deepEqual(log, ['a@2', 'b@2'])
})

test('UB-branch Runtime.use (§3.6 root.close(): use() after it is SCOPE_CLOSED): a use() queued behind a running one when the root closes is refused once its turn comes', async () => {
  const { k } = mk()
  const gate = deferred()
  let started = false
  const first = k
    .use(
      host.plugin({
        name: 'p',
        version: '1',
        async setup() {
          started = true
          await gate.promise
        },
      }),
    )
    .catch(() => undefined)
  await until(() => started)
  const refused = assert.rejects(k.use(host.plugin({ name: 'q', version: '1' })), {
    code: 'SCOPE_CLOSED',
    message: 'kernel is closed',
  })
  await k.root.close()
  gate.resolve()
  await first
  await refused
  assert.deepEqual(
    k.explain().plugins.map((p) => p.name),
    ['p'],
  )
})

// A batch either upgrades live plugins or gives plugins that are not live their objects, never both (§3.5, §18.10).
// Mixed, the upgrades were ranked at their commit against the old declarations of the other members, and a cycle in
// that intermediate set threw after the switch (the review of M3's first batch, finding 1; the old §15.1 item 18).
const mixed = [
  ...(['disabled', 'inactive', 'failed'] as const).flatMap((was) =>
    (['after', 'deps'] as const).map((edge) => ({ was, edge })),
  ),
  { was: 'not installed', edge: 'none' } as const,
]
for (const { was, edge } of mixed) {
  test(`MB-refused (§3.5 use, §18.10): a batch that upgrades live a and gives b, ${was}, a new object is INVALID before anything runs (b's old edge to a: ${edge})`, async () => {
    const { k } = mk()
    const events: string[] = []
    const a = (version: string, extra: object = {}) =>
      host.plugin({
        name: 'a',
        version,
        ...extra,
        setup(ctx) {
          events.push(`a${version} setup`)
          ctx.resource(
            'conn',
            (prev) => prev ?? `conn${version}`,
            () => {
              events.push('conn closed')
            },
          )
          return {
            dispose: (why) => {
              events.push(`a${version} dispose:${why}`)
            },
          }
        },
        run: (s: string) => `${s}a${version}`,
      })
    await k.use(a('1'))
    if (was !== 'not installed') {
      let fail = was === 'failed'
      const edges = edge === 'after' ? { after: ['a'] } : { deps: ['a'] }
      const b1 = host.plugin({
        name: 'b',
        version: '1',
        ...edges,
        ...(was === 'inactive' ? { deps: [...(edge === 'deps' ? ['a'] : []), 'nobody'] } : {}),
        setup() {
          if (fail) throw new Error('b cannot start')
        },
      })
      await k.use(b1).catch(() => undefined)
      fail = false
      if (was === 'disabled') await k.disable('b')
    }
    const { rejected: rejectedBefore, ...before } = k.explain()
    assert.deepEqual(rejectedBefore, [])
    events.length = 0
    const b2 = host.plugin({ name: 'b', version: '2', ...(was === 'inactive' ? { deps: ['nobody'] } : {}) })
    await assert.rejects(k.use([a('2', { after: ['b'] }), b2]), {
      code: 'INVALID',
      plugin: 'b',
      message: /b is not running, a is; use\(\) them separately/,
    })
    await k.settled()
    const { rejected, ...after } = k.explain()
    assert.deepEqual(after, before, 'a refused batch changes nothing')
    assert.deepEqual(
      rejected.map((r) => r.name),
      ['b'],
    )
    assert.deepEqual(events, [], 'no setup, dispose or close ran')
    assert.equal(await k.root.call(host.run, ''), 'a1')
    // The host's way: the member that is not live in one call, the upgrade in the next.
    await k.use(b2)
    await k.use(a('2', { after: ['b'] }))
    await k.settled()
    assert.equal(await k.root.call(host.run, ''), 'a2')
    assert.deepEqual(events, ['a2 setup', 'a1 dispose:upgrade'], 'the adopted connection stays open')
    assert.deepEqual(
      k.explain().plugins.map((p) => `${p.name}@${p.version}`),
      ['b@2', 'a@2'],
    )
  })
}

test('MB-refused-hook-move (§3.5 use, §18.10): a batch that moves a published hook from b, not live, to live a is refused; in two calls a@2 calls its hook from setup()', async () => {
  const { k } = mk()
  const h = hook.notify<[string]>('b/h')
  const seen: string[] = []
  await k.use(host.plugin({ name: 'b', version: '1', publishes: [h] }))
  await k.use(host.plugin({ name: 'a', version: '1' }))
  await k.disable('b')
  const a2 = host.plugin({
    name: 'a',
    version: '2',
    publishes: [h],
    async setup(ctx) {
      await ctx.call(h, 'from setup')
      seen.push('a2 called b/h')
    },
  })
  const b2 = host.plugin({ name: 'b', version: '2' })
  await assert.rejects(k.use([a2, b2]), { code: 'INVALID', plugin: 'b' })
  assert.deepEqual(seen, [])
  await k.use(b2)
  await k.use(a2)
  assert.deepEqual(seen, ['a2 called b/h'])
  assert.deepEqual(
    k.explain().plugins.map((p) => `${p.name}@${p.version} ${p.state}`),
    ['a@2 active', 'b@2 active'],
  )
})

test('MB-accepted (§3.5 use, §18.10): a batch of members that are all not live (not installed, disabled), and one of live members only (active, degraded), are accepted', async () => {
  const { k } = mk()
  const nobody = hook.notify<[string]>('nobody/h')
  await k.use(host.plugin({ name: 'd', version: '1' }))
  await k.disable('d')
  assert.deepEqual(
    (await k.use([host.plugin({ name: 'n', version: '1' }), host.plugin({ name: 'd', version: '2' })])).map(
      (s) => `${s.name} ${s.state}`,
    ),
    ['n active', 'd active'],
  )
  await k.use(host.plugin({ name: 'g', version: '1', taps: (tap) => [tap(nobody, () => undefined)] }))
  assert.equal(k.explain().plugins.find((p) => p.name === 'g')?.state, 'degraded')
  const upgraded = await k.use([
    host.plugin({ name: 'n', version: '2' }),
    host.plugin({ name: 'g', version: '2', taps: (tap) => [tap(nobody, () => undefined)] }),
  ])
  assert.deepEqual(
    upgraded.map((s) => `${s.name}@${s.version} ${s.state}`),
    ['n@2 active', 'g@2 degraded'],
  )
})

test('SM-activating (§8.1): while a plugin activates, explain() shows it inactive with the reason activating, on first activation and when it is enabled again', async () => {
  const { k } = mk()
  let gate = deferred()
  let started = false
  const p = host.plugin({
    name: 'p',
    version: '1',
    async setup() {
      started = true
      await gate.promise
    },
  })
  const status = () => k.explain().plugins.map((x) => [x.state, x.reason])
  let op: Promise<unknown> = k.use(p)
  await until(() => started)
  assert.deepEqual(status(), [['inactive', 'activating']])
  gate.resolve()
  await op
  assert.deepEqual(status(), [['active', undefined]])
  await k.disable('p')
  ;[gate, started] = [deferred(), false]
  op = k.enable('p')
  await until(() => started)
  assert.deepEqual(status(), [['inactive', 'activating']])
  gate.resolve()
  await op
  assert.deepEqual(status(), [['active', undefined]])
})

test('SM-degraded-follows-fragments (§8.1 degraded): a plugin whose scope fragments tap a hook no plugin publishes is degraded while such a fragment is built, and active again once it is disposed', async () => {
  const { k, errors } = mk()
  const ping = hook.notify('x/ping')
  await k.use(host.plugin({ name: 'a', version: '1', room: () => ({ taps: (tap) => [tap(ping, () => undefined)] }) }))
  const status = () => k.explain().plugins.map((x) => [x.state, x.reason])
  assert.deepEqual(status(), [['active', undefined]])
  const r = await k.root.open(room, { id: 'r' }, 'r')
  assert.deepEqual(status(), [['degraded', 'taps x/ping, which no installed plugin publishes']])
  await r.close()
  await k.settled()
  assert.deepEqual(status(), [['active', undefined]])
  assert.deepEqual(errors, [])
})

test('G14-retiring-kept (§10 explain().retiring, §8.2 retirement): a fragment leaves explain().retiring once disposed, while the rest of its retirement is still disposing', async () => {
  const { k, errors } = mk()
  const gate = deferred()
  const log: string[] = []
  await k.use(
    host.plugin({
      name: 'p',
      version: '1',
      setup: () => ({
        dispose: async () => {
          log.push('root dispose')
          await gate.promise
        },
      }),
      room: () => ({ dispose: () => void log.push('room dispose') }),
    }),
  )
  await k.root.open(room, { id: 'r' }, 'r')
  const retiring = () => k.explain().retiring.map((r) => `${r.scope} ${r.reason}`)
  await k.disable('p')
  await until(() => log.length === 2)
  assert.deepEqual(log, ['room dispose', 'root dispose']) // deepest first; the root's dispose is still running
  assert.deepEqual(retiring(), ['root disable'])
  gate.resolve()
  await k.settled()
  assert.deepEqual(retiring(), [])
  assert.deepEqual(errors, [])
})

test('M8-remove-reranks (§3.5 remove, §10 plugins in rank order): remove() re-ranks the plugins left, so a removed plugin no longer orders the others', async () => {
  const { k, errors } = mk()
  const p = (name: string, after: string[] = []) => host.plugin({ name, version: '1', after })
  await k.use([p('b'), p('x', ['b']), p('a', ['x'])])
  const order = () => k.explain().plugins.map((x) => x.name)
  assert.deepEqual(order(), ['b', 'x', 'a']) // b, then x after b, then a after x
  await k.remove('x')
  assert.deepEqual(order(), ['a', 'b']) // nothing orders a after b any more
  assert.deepEqual(errors, [])
})
