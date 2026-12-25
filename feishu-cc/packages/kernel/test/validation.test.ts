// Added after implementation ticket 02's independent review: each test pins a validation clause of the spec (every
// malformed input fails loudly, with the right code) that a mutant showed no test guarded. Titles name the mutant ids
// and the spec clause.
import { defined } from './defined.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  defineHost,
  deferred,
  hook,
  host,
  KernelError,
  mk,
  provide,
  room,
  scope,
  service,
  tick,
  within,
  type SetupCtx,
} from './fixture.ts'

// The spec's list, written out: a list read from the source would shrink with the source.
const PLUGIN_FIELD_NAMES = [
  'name',
  'version',
  'publishes',
  'deps',
  'optional',
  'provides',
  'before',
  'after',
  'taps',
  'setup',
  'dispose',
]

// Named failure: a host names a hook 'dispose' (or 'taps', 'members'); `host.plugin({ dispose: ... })` can then no
// longer tell the plugin's own field from a tap on that hook.
test('A-reserved-plugin-fields-allowed, A-reserved-members-plugin-allowed, A-reserved-dispose-dropped: defineHost rejects every plugin field name and members/plugin as a member name (§3.1)', () => {
  for (const key of [...PLUGIN_FIELD_NAMES, 'members', 'plugin'])
    assert.throws(
      () => defineHost({ [key]: hook.notify(key) }),
      { name: 'TypeError', message: new RegExp(`host member '${key}' collides with a reserved name`) },
      key,
    )
  assert.doesNotThrow(() => defineHost({ named: hook.notify('named'), setups: scope('setups') }))
})

// Named failure: `defineHost({ ev: hook.notify('other') })`; plugins tap `ev` by key while calls resolve by id 'other'.
test('A-member-id-mismatch-allowed: defineHost rejects a member whose key differs from its id (§3.1)', () => {
  assert.throws(() => defineHost({ ev: hook.notify('other') }), {
    name: 'TypeError',
    message: /host member 'ev' has id 'other'/,
  })
  assert.throws(() => defineHost({ box: scope('crate') }), {
    name: 'TypeError',
    message: /host member 'box' has id 'crate'/,
  })
})

// Named failure: a timeout set with .with() is lost when another option is added; the call then hangs on a stuck handler.
test('A-with-drops-earlier-options: h.with({ timeout }).with({ signal }) keeps the timeout; the call still times out (§3.2 handle.with)', async () => {
  const { k } = mk()
  const gate = deferred()
  await k.use(host.plugin({ name: 'stuck', version: '1.0.0', note: () => gate.promise }))
  const signal = new AbortController().signal
  const h = host.note.with({ timeout: 0 }).with({ signal })
  assert.deepEqual(h.options, { timeout: 0, signal })
  const outcome = await within(
    k.root.call(h, 'x').then(
      () => 'resolved',
      (e: KernelError) => `rejected:${e.code}`,
    ),
    2000,
  )
  gate.resolve()
  assert.equal(outcome, 'rejected:TIMEOUT')
})

// Named failure: a caller narrows a shared derived handle (`slow.with({ signal: mine })`) and the earlier option wins,
// so aborting its own signal does nothing while someone else's signal aborts its call.
test('A-with-earlier-wins: a later .with() option replaces the earlier one of the same name (§3.2 handle.with)', async () => {
  const { k } = mk()
  const gate = deferred()
  const started = deferred()
  await k.use(
    host.plugin({
      name: 'stuck',
      version: '1.0.0',
      note: () => {
        started.resolve()
        return gate.promise
      },
    }),
  )
  const first = new AbortController()
  const second = new AbortController()
  const h = host.note.with({ signal: first.signal }).with({ signal: second.signal })
  assert.equal(h.options?.signal, second.signal)
  assert.equal(host.note.with({ timeout: 1 }).with({ timeout: 2 }).options?.timeout, 2)
  let outcome = 'pending'
  const call = k.root.call(h, 'x').then(
    () => {
      outcome = 'resolved'
    },
    (e: KernelError) => {
      outcome = `rejected:${e.code}`
    },
  )
  await started.promise
  first.abort(new Error('the replaced signal'))
  await tick()
  assert.equal(outcome, 'pending')
  second.abort(new Error('the current signal'))
  await call
  assert.equal(outcome, 'rejected:ABORTED')
  gate.resolve()
})

test('LC-name-spaces-allowed, LC-name-hash-allowed, LC-name-empty-allowed: a plugin name with whitespace or #, or an empty one, is INVALID at use(); nothing is installed (§4.1 name)', async () => {
  const { k } = mk()
  for (const name of ['a b', 'a\tb', ' ', 'a#b', '#', ''])
    await assert.rejects(
      k.use(host.plugin({ name, version: '1.0.0' })),
      { code: 'INVALID', message: /a plugin needs a name \(no '#' or spaces\)/ },
      JSON.stringify(name),
    )
  assert.deepEqual(k.explain().plugins, [])
  assert.equal(defined((await k.use(host.plugin({ name: 'a-b.c', version: '1.0.0' })))[0]).state, 'active')
})

test('E-CONFLICT-publishes-host-member: a plugin publishing a host member id is CONFLICT at use(); nothing is installed (§3.2 naming, §9.2)', async () => {
  const { k } = mk()
  for (const id of ['note', 'room'])
    await assert.rejects(
      k.use(host.plugin({ name: 'hijack', version: '1.0.0', publishes: [hook.notify<[string]>(id)] })),
      { code: 'CONFLICT', message: new RegExp(`hijack publishes ${id}, which is a host member`) },
      id,
    )
  assert.deepEqual(k.explain().plugins, [])
})

test("SH-tap-entry-shape: a 'taps' entry that did not come from tap(hook, handler) is INVALID at use() (§4.2, §9.2 malformed tap)", async () => {
  const { k } = mk()
  const pub = hook.notify('lib/pub')
  await k.use(host.plugin({ name: 'lib', version: '1.0.0', publishes: [pub] }))
  const entries: unknown[] = [
    { type: 'nope', hook: pub, value: () => undefined },
    { type: 'tap', hook: { id: 'lib/pub' }, value: () => undefined },
    'lib/pub',
  ]
  for (const entry of entries)
    await assert.rejects(
      k.use(host.plugin({ name: 'p', version: '1.0.0', taps: () => [entry as any] })),
      { code: 'INVALID', message: /'taps' entries must come from tap\(hook, handler\)/ },
      JSON.stringify(entry),
    )
  assert.deepEqual(
    k.explain().plugins.map((p) => p.name),
    ['lib'],
  )
})

test("SH-order-invalid-accepted: a tap order other than 'pre' or 'post' is INVALID at use(), not read as normal (§4.1, §9.2 malformed order)", async () => {
  const { k } = mk()
  await assert.rejects(
    k.use(host.plugin({ name: 'p', version: '1.0.0', note: { order: 'middle', handler: () => undefined } as any })),
    { code: 'INVALID', message: /p: order must be 'pre' or 'post'/ },
  )
  assert.deepEqual(k.explain().plugins, [])
})

// Named failure: `cmd: { handler }` on a keyed hook registers a command literally named 'handler'.
test('SH-keyed-tap-object-accepted: a keyed hook tapped with { handler } is INVALID at use(), not read as a key record (§4.1, §4.2, §9.2 malformed tap)', async () => {
  const { k } = mk()
  await assert.rejects(k.use(host.plugin({ name: 'p', version: '1.0.0', cmd: { handler: () => 'x' } })), {
    code: 'INVALID',
    message: /p: cmd is keyed: tap it with \{ \[key\]: handler \}/,
  })
  assert.deepEqual(k.explain().plugins, [])
})

test('SH-scope-handler-not-fn: a scope handler that is not a function is INVALID at use() (§4.1, §9.2 non-function scope handler)', async () => {
  const { k } = mk()
  for (const value of [42, 'room', {}])
    await assert.rejects(
      k.use(host.plugin({ name: 'p', version: '1.0.0', room: value as any })),
      { code: 'INVALID', message: /p: scope handler 'room' must be a function/ },
      String(value),
    )
  assert.deepEqual(k.explain().plugins, [])
})

// Named failure: `deps: [room]` (a scope kind by mistake) leaves the plugin inactive forever with a made-up reason.
test('SH-deps-entry-kind: a deps or optional entry that is not a service, a plugin name or (optional only) a hook is INVALID at use() (§4.1 deps, optional)', async () => {
  const { k } = mk()
  for (const entry of [{}, { id: 'kv' }, room, 42]) {
    await assert.rejects(
      k.use(host.plugin({ name: 'p', version: '1.0.0', deps: [entry] as any })),
      { code: 'INVALID', message: /p: deps\/optional entries are services, plugin names, or \(optional only\) hooks/ },
      `deps ${JSON.stringify(entry)}`,
    )
    await assert.rejects(
      k.use(host.plugin({ name: 'p', version: '1.0.0', optional: [entry] as any })),
      { code: 'INVALID', message: /p: deps\/optional entries are services, plugin names, or \(optional only\) hooks/ },
      `optional ${JSON.stringify(entry)}`,
    )
  }
  assert.deepEqual(k.explain().plugins, [])
})

test("SH-publishes-entry-kind: a 'publishes' entry that is not a hook handle is INVALID at use() (§4.1 publishes)", async () => {
  const { k } = mk()
  for (const entry of ['lib/pub', service('lib/svc', { get: true }), room])
    await assert.rejects(
      k.use(host.plugin({ name: 'p', version: '1.0.0', publishes: [entry] as any })),
      { code: 'INVALID', message: /p: 'publishes' entries must be hook handles/ },
      JSON.stringify(entry),
    )
  assert.deepEqual(k.explain().plugins, [])
})

// A fragment is read when it is built, so its shape mistakes surface at activation: use() rejects with
// ACTIVATION_FAILED, the reported error's cause is the INVALID, and the plugin is failed.
async function failsToActivate(setup: () => unknown, why: RegExp, provides: readonly unknown[] = []) {
  const { k, errors } = mk()
  await assert.rejects(
    k.use(host.plugin({ name: 'p', version: '1.0.0', provides: provides as any, setup: setup as any })),
    { code: 'ACTIVATION_FAILED', message: why },
  )
  assert.equal(errors.length, 1)
  const error = defined(errors[0])
  assert.equal(error.code, 'ACTIVATION_FAILED')
  assert.ok(error.cause instanceof KernelError)
  assert.equal(error.cause.code, 'INVALID')
  assert.match(error.cause.message, why)
  assert.equal(defined(k.explain().plugins[0]).state, 'failed')
}

const kv = service<{ get(): number }>('kv', { get: true })

test('SH-binding-twice: a service bound twice in one scope is INVALID (§4.3 provides, §9.2 duplicated binding)', async () => {
  await failsToActivate(
    () => ({ provides: [provide(kv, { get: () => 1 }), provide(kv, { get: () => 2 })] }),
    /p: binds service kv twice in one scope/,
    [kv],
  )
  // The static form, on the plugin object, is refused by use() itself.
  const { k } = mk()
  await assert.rejects(
    k.use(
      host.plugin({
        name: 'p',
        version: '1.0.0',
        provides: [provide(kv, { get: () => 1 }), provide(kv, { get: () => 2 })],
      }),
    ),
    { code: 'INVALID', message: /p: binds service kv twice in one scope/ },
  )
  assert.deepEqual(k.explain().plugins, [])
})

test("SH-fragment-bare-token: a bare service token in a fragment's provides is INVALID; only the plugin object declares tokens (§4.1 provides, §4.3)", async () => {
  await failsToActivate(
    () => ({ provides: [kv, provide(kv, { get: () => 1 })] }),
    /p: a fragment's 'provides' entries must be provide\(token, impl\)/,
    [kv],
  )
})

test("SH-dispose-not-fn: a fragment 'dispose' that is not a function is INVALID (§4.3 dispose, §9.2)", async () => {
  await failsToActivate(() => ({ dispose: 42 }), /p: 'dispose' must be a function/)
})

test('SH-fragment-not-object: a setup() returning a non-object (not a fragment, not nothing) is INVALID (§4.3, §9.2)', async () => {
  await failsToActivate(() => 42, /p: a handler returned number; expected a fragment object/)
})

// Named failure: resource() from a hook handler opens a connection on every call, and the kernel closes it at once.
test('SH-resource-open-outside-build: resource() outside a build is INVALID, and neither open nor close runs (§4.4 resource, §4.6 misuse)', async () => {
  const { k } = mk()
  const log: string[] = []
  const tryResource = (ctx: SetupCtx, key: string) => {
    try {
      ctx.resource(
        key,
        () => {
          log.push(`open ${key}`)
          return 1
        },
        () => {
          log.push(`close ${key}`)
        },
      )
      log.push(`registered ${key}`)
    } catch (e) {
      log.push(`${(e as KernelError).code} ${key}: ${(e as KernelError).message}`)
    }
  }
  let setupCtx: SetupCtx | undefined
  await k.use(
    host.plugin({
      name: 'p',
      version: '1.0.0',
      setup(ctx) {
        setupCtx = ctx
      },
      run: (s: string, ctx) => {
        // @ts-expect-error a hook handler's ctx has no resource (T7); plain JavaScript or a cast still reaches the runtime check
        tryResource(ctx, 'in-call')
        return s
      },
    }),
  )
  assert.equal(await k.root.call(host.run, 'v'), 'v')
  tryResource(setupCtx!, 'after-setup')
  await tick()
  assert.deepEqual(log, [
    'INVALID in-call: p: resource() is only available while setup() or a scope handler runs',
    'INVALID after-setup: p: resource() is only available while setup() or a scope handler runs',
  ])
})

test('S-unknown-kind-accepted: open() of a scope kind the host did not declare is INVALID; nothing is attached (§3.6 open)', async () => {
  const { k } = mk()
  // Structurally the same type as the host's room kind, so only the runtime check can refuse it.
  const stray = scope<{ id: string }>('stray')
  await assert.rejects(k.root.open(stray, { id: 's' }), { code: 'INVALID', message: /unknown scope kind 'stray'/ })
  // A host hook's id is a host member, but not a scope kind.
  await assert.rejects(k.root.open(scope<{ id: string }>('note'), { id: 'n' }), {
    code: 'INVALID',
    message: /unknown scope kind 'note'/,
  })
  assert.deepEqual(k.explain().scopes.children, [])
  await k.root.open(room, { id: 'r' }, 'r')
  assert.deepEqual(
    k.explain().scopes.children.map((c) => c.path),
    ['root/room:r'],
  )
})

// Read once at use() (§4.1, feishu-cc's M3 unit U4): the fields a plugin object lists are checked where it enters.
// Named failure: `deps: 'html'` (a string by mistake) was read letter by letter, as the plugins h, t, m and l.
test('PS-list-fields (§4.1): deps, optional, before, after or publishes that is not an array is INVALID at use(); nothing is installed', async () => {
  const { k } = mk()
  for (const field of ['deps', 'optional', 'before', 'after', 'publishes'])
    for (const value of ['html', 42, {}])
      await assert.rejects(
        k.use({ name: 'p', version: '1.0.0', [field]: value }),
        { code: 'INVALID', message: new RegExp(`p: '${field}' must be an array`) },
        `${field}: ${JSON.stringify(value)}`,
      )
  assert.deepEqual(k.explain().plugins, [])
  assert.deepEqual(
    k.explain().rejected.map((r) => r.name),
    ['p'],
  )
})

test('PS-order-names (§4.1 before, after): a before or after entry that is not a plugin name is INVALID at use()', async () => {
  const { k } = mk()
  for (const field of ['before', 'after'])
    for (const value of [42, hook.notify('x'), {}])
      await assert.rejects(
        k.use({ name: 'p', version: '1.0.0', [field]: [value] }),
        { code: 'INVALID', message: new RegExp(`p: '${field}' entries are plugin names`) },
        `${field}: ${JSON.stringify(value)}`,
      )
  assert.deepEqual(k.explain().plugins, [])
})

// Named failure: `setup: { run() {} }` was ignored, and the plugin went active without its setup ever running.
test('PS-setup-not-fn (§4.1 setup): a setup that is not a function is INVALID at use(), not ignored', async () => {
  const { k } = mk()
  for (const value of [42, 'start', { run: 'start' }])
    await assert.rejects(
      k.use({ name: 'p', version: '1.0.0', setup: value } as never),
      { code: 'INVALID', message: /p: 'setup' must be a function/ },
      JSON.stringify(value),
    )
  assert.deepEqual(k.explain().plugins, [])
})

test('SH-tap-value-shape (§4.2, §9.2 malformed tap): a tap that is neither a function nor { handler } is INVALID at use(), on a host hook and on one key of a keyed hook', async () => {
  const { k } = mk()
  for (const value of [42, 'note', null, { order: 'pre' }, { handler: 'note' }])
    await assert.rejects(
      k.use({ name: 'p', version: '1.0.0', note: value } as never),
      { code: 'INVALID', message: /^p: tap on note must be a function or \{ handler, order\? \}$/ },
      JSON.stringify(value),
    )
  await assert.rejects(k.use({ name: 'p', version: '1.0.0', cmd: { go: 42 } } as never), {
    code: 'INVALID',
    message: /^p: tap on cmd#go must be a function or \{ handler, order\? \}$/,
  })
  await assert.rejects(
    k.use({ name: 'p', version: '1.0.0', cmd: { '': 42 } } as never),
    { code: 'INVALID', message: /^p: tap on cmd must be a function or \{ handler, order\? \}$/ },
    'an empty key is not shown',
  )
  assert.deepEqual(k.explain().plugins, [])
})

test("SH-taps-callback-result (§4.2): a 'taps' callback that returns no array, or throws, is INVALID at use() with the reason", async () => {
  const { k } = mk()
  await assert.rejects(k.use({ name: 'p', version: '1.0.0', taps: () => 'note' } as never), {
    code: 'INVALID',
    message: /^p: 'taps' must return an array of tap\(hook, handler\)$/,
  })
  await assert.rejects(
    k.use(
      host.plugin({
        name: 'p',
        version: '1.0.0',
        taps: () => {
          throw new Error('no taps today')
        },
      }),
    ),
    { code: 'INVALID', message: /^no taps today$/ },
  )
  const raise = (v: unknown): never => {
    throw v
  }
  await assert.rejects(k.use(host.plugin({ name: 'p', version: '1.0.0', taps: () => raise('a thrown string') })), {
    code: 'INVALID',
    message: /^a thrown string$/,
  })
  assert.deepEqual(k.explain().plugins, [])
  assert.deepEqual(
    k.explain().rejected.map((r) => r.name),
    ['p'],
  )
})

test('LC-name-not-object (§4.1 name): a plugin that is not an object is INVALID at use(), listed under its name as read', async () => {
  const { k } = mk()
  for (const p of [null, 'p', 42])
    await assert.rejects(
      k.use(p as never),
      { code: 'INVALID', message: /a plugin needs a name \(no '#' or spaces\)/ },
      JSON.stringify(p),
    )
  assert.deepEqual(
    k.explain().rejected.map((r) => r.name),
    ['undefined'],
  )
})

// An implementation that is not an object, typed as the contract, as only plain JavaScript would pass it.
function nothing(): { get(): string }
function nothing(): unknown {
  return null
}

test("SH-provides-shape (§4.1 provides, §9.2): a 'provides' that is not an array, or a binding whose implementation is not an object, is INVALID", async () => {
  const { k } = mk()
  const kv = service<{ get(): string }>('kv', { get: true })
  await assert.rejects(k.use({ name: 'p', version: '1.0.0', provides: kv } as never), {
    code: 'INVALID',
    message: /^p: 'provides' must be an array$/,
  })
  await assert.rejects(k.use({ name: 'p', version: '1.0.0', provides: [42] } as never), {
    code: 'INVALID',
    message: /^p: 'provides' entries must be service tokens or provide\(token, impl\)$/,
  })
  await assert.rejects(k.use(host.plugin({ name: 'p', version: '1.0.0', provides: [provide(kv, nothing())] })), {
    code: 'INVALID',
    message: /^p: binds service kv without method\(s\) get$/,
  })
  assert.deepEqual(k.explain().plugins, [])
})

test('SH-undefined-keys (§4.1, §4.3): a key whose value is undefined counts as absent, on the plugin object and in a fragment', async () => {
  const { k, errors } = mk()
  const statuses = await k.use([
    host.plugin({ name: 'a', version: '1', note: undefined, room: undefined, setup: undefined, taps: undefined }),
    {
      name: 'b',
      version: '1',
      deps: undefined,
      optional: undefined,
      before: undefined,
      after: undefined,
      publishes: undefined,
      provides: undefined,
    } as never,
    host.plugin({
      name: 'c',
      version: '1',
      setup: () => ({ note: undefined, dispose: undefined, provides: undefined, taps: undefined }),
    }),
  ])
  assert.deepEqual(
    statuses.map((s) => [s.name, s.state]),
    [
      ['a', 'active'],
      ['b', 'active'],
      ['c', 'active'],
    ],
  )
  assert.deepEqual(k.explain().taps, [])
  await k.root.open(room, { id: 'r' }, 'r')
  assert.deepEqual(errors, [])
})
