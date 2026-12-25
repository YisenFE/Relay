# L0 plugin kernel: specification

A domain-free, hot-reloadable plugin kernel for long-lived Node processes. Plugins are plain objects in
the style of Rollup plugins. Hosts and plugins declare hooks with the same primitives. A new version of a
plugin replaces the old one atomically while the process keeps serving.

- **Runtime:** Node 24 (v24.16.0 verified).
- **Language:** TypeScript with erasable syntax only (no enums, namespaces or parameter properties).
- **Dependencies:** none at runtime (npm's `semver` went in feishu-cc's M3, §18.5).
- **Package:** `@excitedjs/dreamux-kernel`; not a contract, plugins import the kit
  (`@excitedjs/dreamux-plugin-api`), which re-exports what authors use (§14.2).
- **Source:** `src/` (nine files: `api.ts`, `runtime.ts`, `records.ts`, `kinds.ts`, `explain.ts`, `spec.ts`, `state.ts`,
  `order.ts`, `index.ts`). Published as built
  JavaScript in `dist/` (`.js` and `.d.ts`).
- **Proof:** `test/`, run with `npm test -w @excitedjs/dreamux-kernel` (§16).

---

## Contents

1. [Concepts](#1-concepts)
2. [A tour in four plugins](#2-a-tour-in-four-plugins)
3. [API reference: host side](#3-api-reference-host-side)
4. [API reference: plugin side](#4-api-reference-plugin-side)
5. [Hook kinds](#5-hook-kinds)
6. [Scopes and fragments](#6-scopes-and-fragments)
7. [Order](#7-order)
8. [Hot reload: state machines and guarantees](#8-hot-reload-state-machines-and-guarantees)
9. [Error model](#9-error-model)
10. [Introspection: `explain()`](#10-introspection-explain)
11. [Reloading plugin code from disk (not in the package)](#11-reloading-plugin-code-from-disk-not-in-the-package)
12. [Borrowed ideas and avoided debts](#12-borrowed-ideas-and-avoided-debts)
13. [Changes from D1, made knowingly](#13-changes-from-d1-made-knowingly)
14. [Size and surface](#14-size-and-surface)
15. [Known limits and open questions](#15-known-limits-and-open-questions)
16. [Scenario-to-test map](#16-scenario-to-test-map)
17. [Review changes](#17-review-changes)
18. [feishu-cc M3: removals and fixes](#18-feishu-cc-m3-removals-and-fixes)

---

## 1. Concepts

| concept | what it is |
|---|---|
| **host** | The application that embeds the kernel. It declares its hooks and scope kinds once, with `defineHost`, and is the only caller of its own hooks. |
| **hook** | A typed handle, `hook.<kind>(id)`. It carries its id, its kind (how handlers combine), whether it is keyed, and its error policy. Host hooks and plugin-published hooks are the same kind of value. |
| **plugin** | A plain object: `name`, `version`, declarations, host hooks as keys, and an optional `setup()`. A new object with the same name replaces the old one (upgrade or reconfigure). |
| **tap** | One plugin's handler on one hook, in one scope. It can be written as a function, as `{ order, handler }`, or as a `{ key: handler }` record for keyed hooks. |
| **published hook** | A hook a plugin owns: it is listed in the plugin's `publishes`, only that plugin may call it, and anyone may tap it. |
| **service** | A typed contract, `service<T>(id, { method: true })`. One plugin provides it, and consumers call it through a facade that always reaches the live provider. |
| **scope** | A node in a tree the host opens and closes, for example build, room, session, message or request. Every call happens at a scope and sees the taps of that scope and all of its ancestors. |
| **fragment** | What one version of a plugin registered in one scope: taps, service bindings, resources and a `dispose`. It is built by `setup()` at the root, or by the plugin's scope handler elsewhere, and it is disposed as a unit. |
| **resource** | A keyed value owned by a fragment (`ctx.resource(key, open, close)`). The next version may adopt it on upgrade. |
| **generation** | One version (code plus config) of one plugin. A generation stages all of its fragments invisibly, goes live in one synchronous step, then retires in the background. |
| **ctx** | The last argument of every handler. It is bound to the scope and call where the handler runs. |

A plugin author needs about 11 concepts (§14.3). The host adds `defineHost`, `scope`,
`createKernel`, and the `Kernel` and `Scope` handles.

---

## 2. A tour in four plugins

The examples use the two toy hosts in `test/hosts/`. They are test fixtures and are not published.
Both are ordinary code built on the kernel; nothing in them is special-cased. The fixtures import the
kernel by package name. A real plugin imports what it uses from the plugin API kit, not from the kernel.

**A host contract** (`test/hosts/chat/host.ts`, abridged):

```ts
import { createKernel, defineHost, hook, scope } from '@excitedjs/dreamux-kernel'

export const room = scope<Room>('room')
export const session = scope<Session>('session', { parent: room })
export const message = scope<Msg>('message', { parent: session })

export const chat = defineHost({
  inbound: hook.notify<[msg: Msg]>('inbound'),
  command: hook.first<[args: string[], msg: Msg], string>('command', { keyed: true }),
  tools: hook.collect<[], Tool>('tools'),
  reply: hook.waterfall<string, [msg: Msg]>('reply'),
  room, session, message,
})
const kernel = createKernel(chat, { onError: (e) => log(e.toJSON()) })
```

**The bundler host's contract** (`test/hosts/bundler/host.ts`), which examples 1 and 2 tap:

```ts
export interface BuildInfo { entry: string; files: Readonly<Record<string, string>>; resolve(source: string, importer?: string): Promise<string | undefined> }
export const build = scope<BuildInfo>('build')   // one scope per build; `resolve` is a host operation (§3.8)

export const bundler = defineHost({
  resolveId: hook.first<[source: string, importer: string | undefined], string>('resolveId'),
  load: hook.first<[id: string], string>('load'),
  transform: hook.waterfall<string, [id: string]>('transform'),
  assets: hook.collect<[modules: readonly ModuleInfo[]], Asset>('assets'),
  done: hook.notify<[output: Output]>('done'),
  build,
})
```

**1. A Rollup-shaped plugin** (`test/author/minify.ts`). Host hooks are keys, and the tap object is
Rollup's `{ order, handler }`:

```ts
export const minify = (o: MinifyOptions = {}) =>
  bundler.plugin({
    name: 'minify',
    version: '1.0.0',
    before: ['banner'],
    transform: { order: 'post', handler: (code, id) => (id.endsWith('.json') ? null : minifyCode(code, o)) },
  })
```

**2. Publishing a hook, and tapping it from another package** (html-webpack-plugin style). The
contract lives in its own module, so a tapper imports the handle and never the implementation:

```ts
// html-api.ts: the public contract
export const beforeEmit = hook.waterfall<Page>('html/beforeEmit')

// html.ts: the owner
bundler.plugin({
  name: 'html', version: '1.0.0', publishes: [beforeEmit],
  async assets(modules, ctx) {
    const page = await ctx.call(beforeEmit, { html: '<html>…</html>', tags: [] })   // only the owner may call
    return { fileName: 'index.html', source: page.html }
  },
})

// inject-analytics.ts: a tapper, in another package
bundler.plugin({
  name: 'inject-analytics', version: '1.0.0',
  taps: (tap) => [tap(beforeEmit, (page) => ({ ...page, tags: [...page.tags, '<script src="/a.js"></script>'] }))],
})
```

`taps` is a callback. The kernel passes `tap` in, typed with this plugin's own `publishes`, `deps` and
`optional`, so a handler here is checked exactly like a host-hook key: `ctx.use` of a service the plugin
did not declare is a type error, not a production failure (§4.2).

**3. Per-scope registrations** (`test/author/weather.ts`). A scope handler returns a fragment that
lives exactly as long as that scope. `sections` is the digest plugin's published hook:

```ts
// digest-api.ts: export const sections = hook.collect<[user: string], string>('digest/sections')
chat.plugin({
  name: 'weather', version: '1.0.0',
  taps: (tap) => [tap(sections, (user) => `weather for ${user}: sunny`)],                       // everywhere
  room(r) { if (o.opsRooms.includes(r.id)) return { taps: (tap) => [tap(sections, () => `ops ${r.id}: 0 alerts`)] } },
})
```

**4. A resource that survives hot reload** (`test/author/feed.ts`). A new version adopts what it
returns unchanged, and the kernel closes what it declines once the old version has drained:

```ts
export const feed = (o: { url: string; version?: string }) => {
  let conn: FeedConnection
  return chat.plugin({
    name: 'feed', version: o.version ?? '1.0.0',
    setup(ctx) {
      conn = ctx.resource('conn', (prev: FeedConnection | undefined) => (prev?.url === o.url ? prev : new FeedConnection(o.url)), (c) => c.close())
    },
    room(r, ctx) {        // parents are built first, so `conn` is this version's connection
      ctx.resource('sub', (prev: Subscription | undefined) => (prev?.conn === conn ? prev : conn.subscribe(r.id)), (s) => s.cancel())
    },
    command: { feed: () => `feed via conn#${conn.id}` },
  })
}
await kernel.use(feed({ url: 'a', version: '2.0.0' }))   // upgrade: the connection and subscriptions are adopted
await kernel.use(feed({ url: 'b', version: '2.0.0' }))   // reconfigure: new connection; the old one is closed after its drain
```

---

## 3. API reference: host side

### 3.1 `defineHost(members)`

```ts
function defineHost<const M extends Members>(members: M): Host<M>
// Host<M> = M & { members: M; plugin(def): def }
```

`members` maps each id to a hook handle or a scope kind, and every key must equal its member's `id`.
Two kinds of member name are rejected with a `TypeError`:

- the plugin field names: `name`, `version`, `publishes`, `deps`, `optional`, `provides`,
  `before`, `after`, `taps`, `setup`, `dispose`;
- `members` and `plugin`.

`host.plugin(def)` is an identity function whose only job is typing: it types the plugin object's
keys, their handlers and every strict `ctx` against this host.

### 3.2 `hook.<kind>(id, options?)`

```ts
hook.notify<A extends unknown[]>(id, { keyed?, errors? })          // Hook<'notify', A, void>
hook.parallel<A extends unknown[]>(id, { keyed?, errors? })        // Hook<'parallel', A, void>
hook.waterfall<T, E extends unknown[] = []>(id, { keyed?, errors? })  // Hook<'waterfall', [T, ...E], T>
hook.first<A extends unknown[], R>(id, { keyed?, errors? })        // Hook<'first', A, R>
hook.collect<A extends unknown[], R>(id, { keyed?, errors? })      // Hook<'collect', A, R>
handle.with({ timeout?: number, signal?: AbortSignal })            // same hook, with per-call options;
                                                                 // chained .with() calls add up, a later one wins per option
```

- **Identity.** A hook's identity is its `id` string. Two module instances of one contract, for example
  in two plugin versions that the host loads from their own directories (§11), therefore name the same
  hook.
- **Naming.** Ids are one global namespace. Name a published hook `<package>/<hook>` (`html/beforeEmit`).
  A published id equal to a host member, or two plugins publishing one id, is `CONFLICT` at `use()`.
- **Keyed hooks.** With `keyed: true` the caller passes a key first (`call(command, 'help', args, msg)`),
  and taps are records such as `command: { help: fn }`. Only taps registered under that exact key run.
- **Error policy.** `errors: 'report' | 'throw'` overrides the kind's default policy (§5).
- **Options on a member.** A derived handle is a hook like any other, so a host may list one in `defineHost`:
  with `bounded: hook.first<[], R>('bounded').with({ timeout: 300 })`, every call of `host.bounded` (or of the
  constant) carries those options. A call's own `.with()` adds to them and wins per option, so
  `.with({ timeout: undefined })` lifts the bound for that call.
- **Timeout values.** `timeout` goes to Node's `setTimeout` as it is. Node takes a delay below 1 ms, `NaN`, or one
  above 2^31 − 1 ms (`Infinity` included) as 1 ms, so `0`, `-5`, `NaN`, `Infinity`, `2 ** 31` and `2 ** 40` all time
  out at once, while `2 ** 31 - 1` does not (measured, §18.17). A call that should never time out passes no
  `timeout`, not `Infinity`.

### 3.3 `scope<D>(id, { parent? })`

This declares a scope kind whose data has type `D`. With `parent` set, scopes of this kind may only be
opened under scopes of the parent kind (otherwise the open fails with `INVALID`). The host lists every
scope kind in `defineHost`.

### 3.4 `createKernel(host, options?)`

```ts
interface KernelOptions {
  onError?(error: KernelError): void  // isolated errors + background lifecycle errors; default console.error
                                      // (one that throws or rejects changes nothing; console.error gets what it threw, §18.14)
                                      // it runs on the options object it is a method of (§18.18)
  setupTimeoutMs?: number             // bound on setup() and each scope handler; default 10000
  drainTimeoutMs?: number             // how long retirement waits for in-flight calls; default 5000
  disposeTimeoutMs?: number           // bound on each dispose() and each resource close; default 5000
}
```

Values of the wrong type, which only plain JavaScript passes (the types refuse them):

- An `onError` that is `null` or `undefined` is no `onError`: reports go to `console.error` (OE3). Any other value that
  is not a function makes `createKernel` throw a `TypeError` (OE2; §18.18 item 3).
- A Symbol for `setupTimeoutMs` fails each `setup()`, and by the same code each scope handler, as its plugin's own
  `HANDLER` (phase `'setup'`, the `TypeError` from `setTimeout` as the cause): the handler still runs, its plugin is
  `failed` and counts the error, and `use()` rejects with `ACTIVATION_FAILED` blamed on that plugin. A plugin with no
  setup and no scope handler sets no bound, so it activates (TO-symbol; §18.18 item 2). What such a handler returns is
  not disposed: the kernel stopped waiting for it before it returned (measured once, not pinned by a test).

### 3.5 `Kernel`

| member | behavior |
|---|---|
| `root` | The root `Scope`. It always exists, and it is where `setup()` runs. |
| `use(plugin \| plugin[])` | Installs, upgrades or reconfigures plugins. The batch is validated first: if validation fails, nothing changes and the call rejects. A batch is one of two kinds, and one that mixes them is `INVALID` (§18.10): **upgrades**, every member a live plugin, which stage and commit together; or **installs**, every member a name that is not live: one that is not installed is installed, and one that is installed but not live (inactive, failed or disabled) takes the new object, becomes enabled again and has its failure cleared. Then every plugin is re-evaluated, and a member is activated once its `deps` are met. The call resolves at commit, not after the old version is disposed, to each member's `PluginStatus`, `{ name, version, state, reason? }`: a member that ended `inactive` says why. It rejects with `UPGRADE_FAILED` (a batch of upgrades rolled back; nothing changed) or `ACTIVATION_FAILED` (a member of a batch of installs failed its setup; the members ranked before it stay active, and those after it are still activated, except the ones that depend on it, which stay `inactive`; Q5-install-after-failure). |
| `enable(name)` | Re-enables a disabled plugin, clears a failure (so a plugin whose setup failed is tried again), re-evaluates it, and resolves to its `PluginStatus`. |
| `disable(name)` | Retires the live generation in the background. Dependents are never torn down; they degrade (§8.1). Its resources are closed after the drain, so a later `enable()` starts with `previous` undefined (§4.6). |
| `remove(name)` | Same as `disable`, and also forgets the record; the plugins left are ranked again, so an order the removed one imposed between others is gone. A `use()` after it installs the name afresh: the old version's resources are closed, not handed over, and its dependents degrade until then (§8.6). |
| `settled()` | Resolves once every background retirement (drain and dispose) has finished. Use it in tests and at shutdown. |
| `explain()` | JSON-clean introspection (§10). |

`use`, `enable`, `disable` and `remove` are **plugin lifecycle operations**. They run one at a time, in
FIFO order. One requested from inside another operation's handler (for example from a `setup()`) would
wait for itself, so it rejects with `REENTRANT`. The same request from an ordinary hook handler is fine,
including a plugin upgrading or disabling itself (K6, X3a).

"Inside" reaches as far as the operation's asynchronous context, which Node carries into whatever a handler
starts. While the operation runs, a timer or a promise that its `setup()` started is inside it, and so is a host's
process-level `uncaughtException` or `unhandledRejection` callback that a fault from one of them fires: a lifecycle
request from there gets `REENTRANT` too (feishu-cc's M4 prototype R4). A host that requests lifecycle operations from
such callbacks runs them in an `AsyncResource` it created outside any operation, as feishu-cc's fault boundary does.

A `use()` or `enable()` that may bring back a name that is not live first waits until that name's
previous generation has retired (G15), and only then takes its place in the queue. So a `dispose()`
that itself requests lifecycle work, such as installing a fallback, never waits behind the operation
that waits for that dispose (R7).

### 3.6 `Scope`

| member | behavior |
|---|---|
| `kind`, `name`, `path` | For example `room`, `room:r1`, `root/room:r1`. |
| `open(kind, data, name?)` | Opens a child scope, builds the fragment of every live plugin that has a handler for `kind` (and of any staging generation, §8.3), and resolves once the child is open. The name defaults to a sequence number. It rejects with `SCOPE_CLOSED` (the parent is closing), `INVALID` (unknown kind, wrong parent kind) or `CONFLICT` (the name is taken). It is **not** a lifecycle operation, so it never queues behind `use()`. |
| `call(hook, ...args)` | Calls a **host** hook at this scope (`NOT_OWNER` for a plugin hook). |
| `keys(hook)` | The keys a host call of this keyed hook reaches here, in call order. `INVALID` for an unkeyed hook. |
| `close()` | Stops new work in this subtree and detaches it, then resolves. New children, calls from the host, and calls through a context whose call has already finished get `SCOPE_CLOSED`. Retirement then runs in the background. In-flight calls at or below the scope are drained (bounded), and while they drain they may still make nested hook and service calls (§6). Then the scope signals are aborted, and fragments are disposed deepest first with reason `'close'`. `root.close()` shuts the kernel down: from then on every plugin is `disabled` with reason `kernel closed`, and no later operation changes that. A plugin whose first activation is still running ends the same way: its `use()` resolves with that status, and nothing is reported as failed (§18.12). Closing a scope that is already closing does nothing more. A child still opening closes with it: its `open()` rejects with `SCOPE_CLOSED`, and what it has built so far is disposed with the rest, deepest first; a fragment still being built is disposed once its build ends (§8.2), and `settled()` waits for it. |

### 3.7 `createModuleReloader(rootDir)` (not in the package)

Not in the package. The planning prototype had a module reloader, `createModuleReloader`. Implementation
ticket 02 removed it: nothing called it, and the host never references it. The L1 host loads each plugin
version from a directory of its own (one per installed version), and imports it by that real path. So every
version has fresh module URLs and needs no cache-busting. See §11.

### 3.8 Host capabilities and scope-bound operations

Plugins call only the hooks they publish (K2), and only plugins provide services. Two patterns cover
what a host wants to offer plugins beyond its hooks. Neither is a kernel mechanism.

**Host capabilities are a plugin the host installs.** Opening scopes, or requesting lifecycle
operations, is offered as a service by a plugin that the host creates with the kernel and names and
versions like itself. A plugin that drives the host (a connector, a listener, an admin command)
depends on it:

```ts
const scopes = service<{ open(id: string): Promise<void> }>('host/scopes', { open: true })
await kernel.use(chat.plugin({ name: 'chat-host', version: '1.0.0', provides: [provide(scopes, { open: async (id) => { await kernel.root.open(room, { id, title: id }, id) } })] }))
// a connector plugin: deps: [scopes, 'chat-host'] ... ctx.use(scopes).open('r1')
```

It is visible in `explain()`, a dependent requires it by name, and disabling it degrades
its dependents with a reason (M8). It is also replaceable, for example by a restricted variant.

**Scope-bound operations go in the scope's data.** Rollup's `this.resolve` re-enters the host's
pipeline for the current build. Here the host puts the operation in the data of the scope it opens
(typed by `scope<D>`) and makes the call itself. A handler reaches it through its scope handler's
`data`, or with `ctx.data(kind)` from a handler at an outer scope (N-F4):

```ts
// host: the operation calls the host hook for this build
const info: BuildInfo = { entry, files, resolve: (source, importer) => s.call(bundler.resolveId, source, importer) }
const s = await kernel.root.open(build, info)
// plugin: '@/x' re-enters resolution as './x'
resolveId: (source, importer, ctx) => (source.startsWith('@/') ? ctx.data(build)!.resolve(`./${source.slice(2)}`, importer) : null),
```

There is no `skipSelf`: a handler that re-enters guards its own recursion, for example by rewriting the
source so that it no longer matches. A plugin's non-fatal diagnostic (Rollup's `this.warn`) is the same
pattern: an operation the host offers. Letting plugins call host hooks directly would relax K2 (Q7).

---

## 4. API reference: plugin side

### 4.1 The plugin object

| field | meaning |
|---|---|
| `name`, `version` | Identity. A name is unique, contains no `#` and no whitespace, and must not be empty. A version is any non-empty string, shown as written and never compared; an empty or non-string one is `INVALID`. `use()` of an installed name is an upgrade whatever the version (§8.6). |
| `<hostHook>` | A tap on a host hook: a function, `{ order: 'pre' \| 'post', handler }`, or a `{ key: handler }` record for keyed hooks. |
| `<scopeKind>(data, ctx)` | A scope handler. It runs when a scope of that kind opens (and for a new version, in every open scope of that kind) and returns a fragment (§4.3) or nothing. |
| `setup(ctx)` | The root-scope handler. It runs on activation, and for the new version on an upgrade. It returns a fragment or nothing. One that is not a function is `INVALID`. |
| `publishes` | The hooks this plugin owns. Only the owner may call them. |
| `deps` | Required dependencies: service tokens, or plugin names. A plugin name is matched as written: `'@scope/name'` is a name, and there are no version ranges (§18.1). Activation waits for them (`inactive` with a reason). A dependency lost later (disabled or removed) only degrades the plugin. A hook here is `INVALID` at `use()`: tap it from `optional`, and require its publisher by plugin name. So is the plugin itself, by its name or by a service it provides, which it would wait for forever: to reach its own service through `ctx.use`, a plugin lists it in `optional` (§18.14). |
| `optional` | Services (`ctx.use` may return `undefined`), plugin names, or published hooks that are tapped without requiring a publisher. A hook here lets a tap on it go without a publisher, or with one that is not running; a plugin name orders this plugin after it (§7) and lets a tap on a hook it publishes go while it is not running. Neither excuses a running publisher that publishes the hook as another kind (§4.2). It never holds back activation. |
| `provides` | The services this plugin provides. A bare token declares one, and a fragment binds it with `provides: [provide(token, impl)]`. A binding here (`provide(token, impl)`) is the Rollup-style shorthand for binding it at the root. |
| `before`, `after` | Ordering edges by plugin name (§7); an entry that is not a string is `INVALID`. Names that are not installed are ignored. They are listed in `explain().plugins[].unresolved`, as are `optional` plugin names that are not installed, so a typo shows. |
| `taps` | `(tap) => [tap(handle, value)]`: taps on plugin-published hooks at the root (§4.2). A plain array is `INVALID`, and so is a host hook here; host hooks are tapped by key. |

`dispose` belongs on the fragment that `setup()` returns, where the resource it cleans up is created.
On the plugin object it is rejected with `INVALID`. Any other unknown key is rejected with `INVALID`
at `use()`, and the rejection is listed in `explain().rejected` (e.g. `unknown key 'comand'`). So is a
`deps`, `optional`, `before`, `after` or `publishes` that is not an array.
A key whose value is `undefined` counts as absent, here and in a fragment (§4.3), so
`note: enabled ? handler : undefined` needs no spread.

The kernel **reads the object once, when `use()` is called**, into a plugin spec of its own (§18.11): its
declarations, its taps and bindings, its `setup` and scope handlers, with the `taps` callback already
called. It never reads the object again, so mutating it afterwards changes nothing (X11d), and a later
build (a re-enable, a scope opened later) uses what was read.

### 4.2 Taps

```ts
transform: (code, id, ctx) => code.toUpperCase()                     // plain function
transform: { order: 'post', handler: (code) => `/* banner */\n${code}` } // Rollup's object hook
command: { hello: (args, msg, ctx) => `hi ${msg.user}` }             // keyed hook: one handler per key
taps: (tap) => [tap(beforeEmit, (page, ctx) => page)]                // a plugin-published hook (host hooks: by key only)
```

- **`taps` is a callback, and the only way to tap a published hook.** The kernel passes `tap` in, typed
  with this plugin's `publishes`, `deps` and `optional`, so `ctx` in these handlers is exactly as strict
  as in a host-hook key (T6). There is no `tap` to import and no array form: a plain array is `INVALID`,
  and the message shows the callback form (Q6a).
- **The callback runs once per `use()`.** The plugin object's callback runs when `use()` reads the
  object (§4.1), and every build of that version reuses its taps; a fragment's callback runs once per
  build. It returns taps and should do nothing else (Q6b).
- **Handler signature.** A handler receives the hook's arguments, then `ctx`. For keyed hooks the key
  is not passed.
- **Return value.** What a handler returns depends on the kind (§5). Handlers may be synchronous or
  asynchronous.
- **Taps are not requirements.** A tap on a published hook whose publisher is missing, is installed but
  not running (`inactive`, `failed` or `disabled`), or publishes the hook as another kind, or keyed the
  other way, leaves the tapper `degraded` with a reason; for a kind, the reason names both
  (`taps x/ev as keyed parallel, but x publishes it as parallel`). The tapper is never blocked or torn
  down. `optional` excuses only a publisher that is not there: listing the hook itself silences a
  missing publisher and one not running, listing the publisher by name only one not running (a missing
  one still degrades the tapper, since no installed plugin publishes the hook). Only an entry of that
  kind counts: a service whose id is the hook's excuses nothing. A running publisher of another kind is
  reported whatever `optional` lists, since that tap never runs: the code is wrong (feishu-cc's M5,
  §18.19).

### 4.3 Fragments: `setup()` and scope handlers

A fragment is what one version of a plugin registers in one scope. It is built by that version's
`setup()` at the root, or by its scope handler elsewhere. It may contain:

| fragment key | meaning |
|---|---|
| `<hostHook>` | A tap on a host hook, which lives as long as this scope. |
| `taps` | `(tap) => [tap(handle, value)]`: taps on published hooks, which live as long as this scope (§4.2). |
| `provides` | `[provide(token, impl)]`: a service binding, visible at this scope and below. |
| `dispose(reason)` | Plain cleanup when the fragment goes away. `reason` is `'close' \| 'disable' \| 'upgrade' \| 'rollback'`. |

At the root, the plugin object's own static keys (host-hook keys, `taps`, binding `provides`) and the
fragment returned by `setup()` together form one fragment. Anything that a next version might take over
belongs in `ctx.resource`, not in `dispose`.

**Parents first.** A scope handler runs only after the same version's fragments exist in every
ancestor scope. The handler can therefore rely on closure state that `setup()` set (X4h). If a
plugin's handler failed in some scope, that plugin is absent from the scope's whole subtree (X4i).

### 4.4 `ctx`

| member | in a hook handler (`Ctx`) | in `setup()` or a scope handler (`SetupCtx`) |
|---|---|---|
| `signal` | Aborted on call timeout, caller abort, scope close, or drain timeout. | Aborted on setup timeout, when this fragment is disposed (in the step that disposes it, before its `dispose()`: below), and when it is taken while it builds (a close, disable, upgrade or rollback; the reason is `ABORTED`, and a handler that gives up then fails nothing, §18.14). |
| `call(hook, ...args)` | Calls a hook this plugin publishes, at the same scope, as a child of the current call (timeouts and aborts propagate, X9g). | Same, at the scope being built (an owner may call its hook during its own setup, K3). |
| `use(service)` | A facade for a declared service (§4.5). Like `call`, a method call made after the current call was aborted is refused without running the provider (V2). | same |
| `data(kind)` | The data of the nearest enclosing scope of `kind`, or `undefined` if none encloses the call. `INVALID` for a kind the host did not declare. It is how a handler at an outer scope reads the data of the scope where the call happens (§3.8). | same |
| `keys(hook)` | The keys `ctx.call` of this hook reaches at this scope, in call order. `INVALID` for an unkeyed hook. | Same, so a new version's `setup()` lists its own keys, not its live predecessor's (W1). |
| `resource(key, open, close?)` | Not on the type, so a type error (T7). Called anyway (plain JavaScript, a cast): `INVALID`, only available while a fragment is being built. | §4.6. On a `SetupCtx` kept past its build, `INVALID` as well. |

**Two types.** `setup()` and scope handlers get a `SetupCtx`. Every hook handler (a host-hook key, a `taps`
handler, a hook key of a fragment) gets a `Ctx`, which is the same without `resource`. A `SetupCtx` is a `Ctx`, so
code written for any handler takes either; code that registers a resource asks for a `SetupCtx`, and a hook handler's
ctx is not one (T7). Only the types differ: at run time every handler gets the same kind of object, whose `resource`
refuses outside a build (§18.17).

**When a setup signal aborts.** The kernel disposes a fragment when its scope closes, when its plugin is disabled, for
the old generation once an upgrade commits, and for the new one when an upgrade rolls back (§8.2). The `signal` its
`setup()` or scope handler received then aborts in the same synchronous step that marks the fragment disposed
(`Runtime.release`), after which a call or a service call through that ctx is `STALE`: no code finds the ctx `STALE`
while its signal has not aborted. That is before the fragment's `dispose()` starts. A build that failed had its signal
aborted already, with its failure, and a build taken while it ran when it was taken (§8.2). So a plugin may hand outside
work to its generations through a list that each joins in `setup()` and leaves on its signal: no generation in the list
refuses the work as `STALE` (F-signal-aborted-after-dispose, F-signal-abort-deferred; feishu-cc's M5, §18.19).

`ctx` is a plain object; no Proxy is used anywhere. Its type is strict in every handler: host-key
handlers, `taps` handlers (through the `tap` the callback receives), `setup()` and scope handlers:

- `ctx.call` accepts only hooks in `publishes`;
- `ctx.use` accepts only services in `deps` or `optional`, and an optional service is typed
  `T | undefined`.

The same rules also hold at runtime (`NOT_OWNER`, `UNDECLARED`), for plain JavaScript and casts
(P6-runtime).

**Reading type errors.** The commonest mistakes name the missing declaration:

| tsc says | meaning |
|---|---|
| `... parameter of type 'NotInPublishes'` | `ctx.call` of a hook that is not in this plugin's `publishes`. Host hooks are called by the host only (§3.8). |
| `... parameter of type 'NotInDeps'` | `ctx.use` of a service that is not in `deps` or `optional`. |
| `... not assignable to type 'KeyedTaps<...>'` | A keyed hook is tapped with a record: `{ [key]: handler }`. |
| `Property '…' does not exist on type '{}'` on a resource | Annotate `previous`, or pass `<T>` (§4.6). |
| `Property 'resource' does not exist on type 'Ctx<…>'` | `ctx.resource` in a hook handler. Register the resource in `setup()` or the scope handler and keep the value in its closure (§4.6). |

**Naming a plugin's type.** `PluginOf<typeof host>` is the type of any plugin for that host, like
Rollup's `Plugin`: `function html(o): PluginOf<typeof bundler> { return bundler.plugin({ … }) }` (T4).
`PluginCtx<P, D, O>` and `PluginSetupCtx<P, D, O>` name the two contexts of a plugin with those `publishes`, `deps` and
`optional`, for a helper that takes one (T7).

### 4.5 Services

```ts
// kv-api.ts: the contract. The method map must name every method of T (checked by the type).
export interface KV { get(key: string): Promise<string | undefined>; set(key: string, value: string): Promise<void> }
export const kv = service<KV>('kv', { get: true, set: true })

// provider: declare the token, bind it in a fragment (or bind it statically: provides: [provide(kv, impl)])
chat.plugin({
  name: 'memory-kv', version: '1.0.0', provides: [kv],
  setup(ctx) {
    const data = ctx.resource('data', (prev: Map<string, string> | undefined) => prev ?? new Map())
    return { provides: [provide(kv, { get: async (k) => data.get(k), set: async (k, v) => { data.set(k, v) } })] }
  },
})

// consumer
chat.plugin({
  name: 'notes', version: '1.0.0', deps: [kv],
  command: { note: async ([key, ...text], _msg, ctx) => { await ctx.use(kv).set(key, text.join(' ')); return 'saved' } },
})
```

**The facade.** `ctx.use(token)` returns a frozen object with one forwarding function per declared
method. For a required service it is safe to capture, for example in `setup()`, for as long as the
capturing fragment's scope is open: once that scope closes, a call made outside any in-flight call gets
`SCOPE_CLOSED`, and once the fragment is disposed, `STALE`. Each method call:

1. resolves the nearest binding visible from the consumer's scope **at that moment**, so the call
   follows upgrades (X6a);
2. pins the provider's fragment until the call settles, even outside any hook call. The call is
   listed in `explain().inflight` as `kv.get` (X6b). A method call made from a call that was already
   aborted (timed out, cancelled, drained) throws that call's `TIMEOUT` or `ABORTED` at once, without
   running the provider, as a nested hook call does, so nothing it starts can pin the provider past the
   drain (V2);
3. reports provider failures as `KernelError`s with phase `'service'`, blamed on the provider (X9d).

**Failures.**

| code | when |
|---|---|
| `INACTIVE` | No visible provider. The message says why: none installed, provider state, or not bound at this scope. |
| `STALE` | The consumer's own fragment was disposed (X11c2). |
| `UNDECLARED` | The service is not in `deps` or `optional`. |
| `INVALID` (at activation) | A binding lacks a method of the contract (X13). The binding is checked against the provider's own token only. |
| `HANDLER` (at the call) | The implementation has no function for the method when the call reads it, and the call throws, wrapped and blamed on the provider like any provider failure and counted in its `errors` (§18.17). Three ways: a method deleted after `use()` checked it (X13-removed-after-binding); a consumer whose token for the same id names a method the provider's token does not, as when the two sides of a hot upgrade were built against different versions of the contract (X13-contract-skew); a getter on the implementation that throws when the call reads it, the thrown value as the cause (X13-getter-throws). |

**Optional services.** For an `optional` service, `ctx.use` returns `undefined` when no provider is
visible at the time of that `ctx.use` call. So call `ctx.use(optionalToken)` where you need it, never
once in `setup()`: a value captured while the provider was absent stays `undefined` after the provider
arrives.

### 4.6 Resources: `ctx.resource(key, open, close?)`

```ts
resource<T>(key: string, open: (previous: T | undefined) => T, close?: (value: T) => void | Promise<void>): T
resource<T>(key: string, open: (previous: T | undefined) => Promise<T>, close?: (value: T) => void | Promise<void>): Promise<T>
```

`ctx.resource` registers a keyed value held by the fragment being built. It is callable only while
`setup()` or a scope handler runs, and at most once per key per fragment. A synchronous `open` returns
the value; an asynchronous one returns a promise. TypeScript cannot infer `T` from an unannotated
`previous`, so annotate it (as every example does) or pass `<T>`.

**`previous`.** During an upgrade or reconfigure, `previous` is the live version's value for the same
key in the same scope. It is `undefined` on first activation and after a disable. In a scope opened
during the upgrade it depends on timing: when the open builds the new version itself, `previous` is
`undefined`; when the scope is open first (the new `setup()` is still running) and the swap then builds
the new version there, the live version has already built in that scope and its value is offered as in
any other scope. Both outcomes are safe: adoption is decided by identity, and a rollback releases only
the staged holder (implementation ticket 02, review).

**What the new version returns decides who holds `previous`.**

| returned value | effect |
|---|---|
| `previous` itself (`===`, not `undefined`) | Adopted. The value is now shared: every version that adopted it holds it, and it is closed only when the last of them is disposed, by that one's `close`. A rollback releases only the staged holder, so the live version keeps it (X14). An older version still draining keeps it open even after a newer version that adopted it is disabled, or declines it in turn (R1). |
| anything else | Declined. The live version stays its only holder, and closes it when it retires, **after** its in-flight calls drain. Old calls therefore never see a closed resource (X14b). |

**Closing.** When a fragment is disposed, its `dispose(reason)` runs first. It then releases its
resources in reverse registration order, and a value is closed when its last holder releases it. Each
step is bounded by `disposeTimeoutMs`, and failures are reported.

**Changing a resource's shape.** `previous` is typed as the new version's `T`, but it is whatever the
live version stored; the kernel cannot check that. When a new version changes the shape, type
`previous` as the union of the shapes it may be, and choose (N-F2):

- mutate `previous` in place and return it: adopted, so writes the old version makes while it drains
  are kept;
- return a migrated copy: declined, so the old version closes the original after its drain, and its
  drain-time writes are lost;
- use a new key: `previous` is `undefined`, a fresh start.

`unknown` would be the sound type, but it forces a cast or an `instanceof` in every handoff, and
`instanceof` is false across two module instances of one class, for example in two plugin versions that
the host loads from their own directories (§11). That would silently decline every such value.

**Misuse.**

| situation | result |
|---|---|
| outside a build | `INVALID`; in a hook handler also a type error, since its `Ctx` has no `resource` (§4.4) |
| a duplicate key | `INVALID` |
| after the build ended unbuilt: abandoned (e.g. a setup timeout) or taken while it ran (e.g. its scope closed) | `ABORTED`, and `open` is not called |
| an async value that arrives after abandonment | closed, and `ABORTED` (K5); but when the value is `previous`, it is not closed, because the live version still holds it (G4) |

Mutable state that must survive a reload goes in a resource **object**, such as the greeter's
`{ count }` (`test/hosts/chat/plugins/greeter.ts`: `ctx.resource('seen', (previous: { count: number } | undefined) => previous ?? { count: 0 })`).
Writes the old version makes while the new one is being built are then kept (X18).

### 4.7 Recipe: several instances that share a published hook

webpack's `HtmlWebpackPlugin` is instantiated once per page, and every instance shares one set of hooks.
Here a hook has one owner (K2) and a plugin name is unique. One owner plugin publishes the hook and
binds a per-build service that calls it; each page is an ordinary consumer with its own name. Build-scoped
and root tappers both run (the newcomer review's `multi-instance.test.ts`, in the planning prototype):

```ts
const htmlHooks = service<{ beforeEmit(page: Page): Promise<Page> }>('html/hooks', { beforeEmit: true })
const html = bundler.plugin({
  name: 'html', version: '1.0.0', publishes: [beforeEmit], provides: [htmlHooks],
  build: (_info, ctx) => ({ provides: [provide(htmlHooks, { beforeEmit: (page) => ctx.call(beforeEmit, page) })] }),
})
const htmlPage = (fileName: string) => bundler.plugin({
  name: `html-page:${fileName}`, version: '1.0.0', deps: [htmlHooks],
  async assets(_modules, ctx) { const page = await ctx.use(htmlHooks).beforeEmit({ html: fileName, tags: [] }); return { fileName, source: page.html } },
})
await kernel.use([html, htmlPage('a.html'), htmlPage('b.html')])
```

---

## 5. Hook kinds

| kind | how handlers run | handler returns | call returns | default error policy |
|---|---|---|---|---|
| `notify` | in order, one at a time | ignored | `void` | `report`: a failing tap is reported via `onError`, and the others still run |
| `parallel` | concurrently | ignored | `void` | `report` |
| `waterfall` | in order; each receives the previous value | the new value, or `null`/`undefined` to keep the value | the final value | `throw`: the first failure rejects the call |
| `first` | in order, until one returns a value that is not `null`/`undefined` | a value, or nothing | that value, or `undefined` | `throw` |
| `collect` | concurrently | a value, or `undefined` to contribute nothing | the values, in tap order | `report` |

The kind is fixed by the hook's owner, on the handle. Callers cannot change it.

**Policy override.** `hook.notify(id, { errors: 'throw' })` changes the policy.

**Policies across a published hook.** An owner calls its published hook from a handler of some outer
hook. A tapper's error rejects that inner call when the inner hook's policy is `throw`, which fails the
owner's handler. Whether that fails the host's call is then decided by the policy of the outer host
hook. For example, html calls `beforeEmit` (waterfall, `throw`) from its `assets` handler (collect,
`report`): a throwing `beforeEmit` tapper removes html's asset, the failure goes to `onError` blamed on
the tapper (`culprit`), and the build still resolves. The outermost host hook decides.

**Timeouts and aborts always reject.** `handle.with({ timeout, signal })` bounds one call. When the
call's signal aborts (timeout, caller signal, scope close, drain timeout), the call rejects with
`TIMEOUT` or `ABORTED` under either policy, blamed on the plugin that was running (X9e).

**Call snapshot.** A call takes a snapshot of its tap set when it starts, and never sees another tap
set (§8.3).

---

## 6. Scopes and fragments

- **The tree.** Scopes form a tree rooted at `kernel.root`, with paths such as
  `root/room:r1/session:ann/message:m3`. A call at a scope sees taps and service bindings of that scope
  and of every ancestor.
- **One fragment per (generation, scope).** A plugin version has a fragment at the root (its static
  keys plus `setup()`), and one fragment in each scope whose kind it has a handler for. It has none
  anywhere else.
- **Opening a scope** makes it a child of its parent at once, as `opening`, so that closing the parent
  closes it too. It builds the fragments of every live plugin with a handler for that kind, parents
  first, and the scope is `open` once one synchronous check finds nothing missing. Failures are
  handled per plugin:
  - one plugin failing its handler is **isolated**: the failure is reported, listed in
    `explain().scopes…failed`, and the plugin is absent from that subtree;
  - the other plugins are unaffected (K5).
- **Opening is not a lifecycle operation.** It never waits for `use()`/`enable()`/`disable()`. It only
  awaits the handlers at the scope being opened, each bounded by `setupTimeoutMs`. It never awaits a
  `setup()` or an ancestor-scope handler of another plugin's upgrade. The planning prototype measured
  opening during a 300 ms upgrade at 0–1 ms (its `bench/http-scale.ts`, which the package did not carry
  over); the X4h test pins the behavior. Handlers may open other scopes (K5).
- **Closing a scope** drains before it disposes, like a reload does:
  - new work is refused with `SCOPE_CLOSED`: new children, calls from the host, and calls through a
    context whose call has already finished (R6c);
  - in-flight calls at or below the scope keep their fragments until they finish or the drain times
    out (X2a). While they drain they may still make nested hook and service calls, as old code may
    after a reload (X3c). A nested call sees what is still live at its scope: the closing scopes'
    fragments are already detached, the ancestors' are not (R6a, R6b);
  - the scope's `AbortSignal` then aborts;
  - fragments are disposed deepest first, each exactly once, even when a disable or an upgrade runs
    concurrently (X12, X21).
- **`ctx.data(kind)`** reads the data of the nearest enclosing scope of a kind (`INVALID` for a kind the
  host did not declare). Scope data is the host's; plugins read it and do not own it. A host may put
  scope-bound operations in it (§3.8).

---

## 7. Order

Order is derived from declarations only. Registration time and activation time never affect it
(K4, X7). The declarations are:

- **Plugin rank.** A topological sort of edges, with ties broken by name, over the declarations of the
  installed plugins only. A batch that is still staging does not affect it: its prospective order is
  used only to order its own setups (R2). The edges are:
  - dependency before dependent: for plugin names, and for the provider of a service in `deps` or
    `optional`;
  - `after: ['x']` puts `x` first;
  - `before: ['y']` puts this plugin first.

  A cycle is rejected at `use()` with `CYCLE`, and the error names the plugins in the loop.
- **Tap order within one call.** Taps are sorted by:
  1. group (`pre`, normal, `post`);
  2. plugin rank;
  3. scope depth (outer first);
  4. declaration order. This is no sort key: taps that tie on the three keys come from one fragment,
     which keeps them in the order its handler returned them, and the sort is stable.

  A named `before`/`after` edge beats the pre/post group preference. Taps are emitted in key order,
  except that no tap runs before a tap it was declared to follow. This applies transitively and is
  deterministic (K4, X7b).
- **After every commit** the order is recomputed from the new declarations. It equals the order a fresh
  kernel derives from the same declarations (X7c).

---

## 8. Hot reload: state machines and guarantees

### 8.1 Plugin states (`explain().plugins[].state`, with `reason`)

```
            use(new)                                          all deps met; staging + commit OK
  ─────────────────────▶  inactive ──────────────────────────────────────────▶ active ◀──────▶ degraded
   static check fails:     (reason: which dep)                                    │  lost a dep after activation, or a
   rejected, nothing                ▲                                             │  tap on an absent/inactive/wrong-kind
   changes (explain().rejected)     │ setup throws / times out                    │  publisher: never torn down
                                    └──────────────── failed ◀────────────────────┘
                                                (ACTIVATION_FAILED)
  use(same name, any version) on a live plugin = upgrade: active → active on the new generation,
      or UPGRADE_FAILED with the old generation still active.
  disable() from any state → disabled;  enable() → re-evaluated;  remove() → forgotten;  root.close() → disabled.
```

**Evaluation.** After each operation the kernel activates, in rank order, every plugin that nothing keeps
from activating, until none is left, so dependents activate as soon as their dependencies do. A closed
kernel activates nothing. `use()` and `enable()` resolve to the resulting `PluginStatus` of the plugins
they name, so an `inactive` outcome reaches the caller with its reason (M2).

**Computed when read.** A plugin's state and reason are not stored: each read (`explain()`, a
`PluginStatus`, a reason that names another plugin's state) computes them from the plugin's record and
the others' (§18.12). Two consequences an observer can see:
- `degraded` follows the fragments built now. A plugin whose room fragment taps a hook that no plugin
  publishes is `degraded` while such a room is open, and `active` again once its fragments there are
  disposed.
- While an operation activates a plugin, or is about to, the plugin is `inactive` with the reason
  `activating`. Before, it showed what the previous evaluation left (a plugin enabled again still showed
  `disabled`).

**No cascades.** Disabling or upgrading a publisher or provider never re-runs or tears down a
dependent. Dependents degrade, keep their other taps and services, and resume when the dependency
returns (H3, X5, X5-opt).

### 8.2 Generations and fragments

```
 generation:  staging ──commit (one synchronous step)──▶ live ──upgrade / disable / close──▶ retiring ──▶ (disposed)
                 └── any staged fragment fails, or the kernel closes ──▶ discarded   (fragments released with 'rollback')

 fragment:    building ──▶ built ──(taken at commit, disable, close)──▶ retired ──drain, abort stragglers──▶ disposed
                 ├── handler throws / times out ──▶ abandoned ──▶ disposed ('rollback')
                 └── taken while it builds ──▶ cancelled (signal aborted) ──build ends, however──▶ retired
              A fragment is on the books of its scope and generation from the start of its build, so a close,
              a disable, an upgrade's commit or a rollback takes it even while it builds: it is cancelled, its
              signal aborts, and it is retired when its build ends, never seen by a call. However a cancelled
              build ends, it is no failure of the plugin (§18.14).

 scope:       opening (already its parent's child) ──built──▶ open ──close()──▶ closing
                 └── its parent closes ──▶ closing   (its open() rejects with SCOPE_CLOSED)
```

These are the only moves (`src/state.ts`); any other is a bug in the kernel and throws as one, instead of
being skipped.

- **Visibility.** Calls see **live** generations only. A staging generation's own code (its
  `setup()`, or a call it makes) also sees its own fragments, instead of its live predecessor's (K3).
  That includes the static taps of the root fragment its `setup()` is still building, such as an
  owner's default handler on its own hook (R5). `ctx.keys` walks the same taps as `ctx.call`, so the
  two agree (W1).
- **Retirement** runs in the background, detached from the operation that started it:
  1. wait for the calls that hold the old fragments, bounded by `drainTimeoutMs`;
  2. abort the calls that are still running, whose `ctx.signal` aborts and whose call rejects with
     `ABORTED`;
  3. dispose the fragments deepest first, each step bounded by `disposeTimeoutMs`; a fragment still being
     built is disposed once its build ends: its signal aborted when it was taken, and a handler that ignores
     that runs until `setupTimeoutMs` at most, reported as `TIMEOUT` if it gets there (§18.14).

### 8.3 The swap (upgrade, reconfigure, first activation)

1. **Validate** the batch against the prospective installed set, and compute the prospective order. The
   order only sorts the batch's setups; the live rank is untouched until the commit (R2). On failure,
   reject and change nothing. A batch that reaches the swap upgrades live plugins only (§3.5), so the
   prospective set is exactly the set the commit ranks.
2. **Stage.** Create a staging generation per plugin. Build its fragment in every open scope that
   needs one, parents first, then rescan until a pass builds nothing. Scopes opened meanwhile build the
   staging generation themselves once its fragments above them exist. Otherwise the rescan picks them
   up once they are open. The commit waits only for the open scopes: a build of the batch that an
   opening scope has begun and that is still running at the commit goes on as the live version's (G10,
   §18.15).
3. **Check.** If any fragment failed (thrown, timed out, or in a scope opened during staging before the
   commit), or the
   kernel closed, discard every staged fragment with `'rollback'`, deepest first, including one that a
   scope opened during staging is still building (its build is waited for, bounded by `setupTimeoutMs`).
   `use()` then rejects with `UPGRADE_FAILED`, reported once, and the live generation is untouched (H6,
   X4j).
4. **Commit.** This step is synchronous and has no `await` after the last check. The old generation
   becomes `retiring` and its fragments are taken. The new generation becomes `live`, and the rank is
   recomputed from the now-committed declarations. Adopted resources need no transfer: both versions
   hold them until each is disposed (§4.6). `use()` then re-evaluates every plugin (§3.5) and resolves.
   The rank cannot fail: the installed declarations change only by a whole batch that step 1 checked, or
   by `remove()`, and an order without a cycle keeps none when a plugin leaves it.
5. **Retire** the old fragments in the background (§8.2).

### 8.4 Guarantees

| # | guarantee | tests |
|---|---|---|
| G1 | **Atomic per call, and per batch of upgrades.** A call snapshots its tap set at start. A call started before a commit sees only old taps, and one started after sees only new taps. The upgrades of live plugins in one `use([a, b])` commit in one step. A batch of installs (fresh or re-enabled plugins) activates one at a time, in rank order, so a call may see such a batch partly installed (R8). A batch cannot mix the two (§3.5). | H2, X1, X3c, R8, MB-refused |
| G2 | **In-flight calls finish on old code and old resources**, including a value that a newer version adopted and then dropped (R1). A call that outlives `drainTimeoutMs` is aborted, then the old version is disposed. | H2, H2b, X1, X15, R1a, R1b |
| G3 | **A failed upgrade changes nothing.** The old version keeps serving with its resources intact, the returned promise rejects, and the failure is reported once. A batch that would also install or rewrite a plugin that is not live is refused before it starts (R3, §18.10). | H6, X10f, X14, X4j, R3a, R3b |
| G4 | **Resources.** Adoption is decided by identity. An adopted value is held by every version that adopted it and closed by the last one, after that one's drain. Rollback never closes an adopted value. A declined value is closed after the old version's drain. | H5, H8, X14, X14b, X18, P3, R1a, R1b, R11b, R11d |
| G5 | **Services follow the live provider** on every method call, including through facades captured earlier and calls outside any hook. Each call pins its provider. | H4, X6a–c |
| G6 | **Dependents never restart**, whether a publisher or provider is upgraded, disabled or re-enabled. | H3, X5, X5-opt |
| G7 | **No self-deadlock.** Lifecycle operations resolve at commit, and retirement is detached. A handler may upgrade or disable its own plugin, or close its own scope, and it finishes on intact old resources, making nested calls as it needs (R6). A `dispose()` may request lifecycle work, even after an `await`, without stalling the queue (R7). A lifecycle request from inside another lifecycle operation's handler fails loudly with `REENTRANT`: a handler that the operation itself runs (a `setup()`, or a scope handler that its staging builds in an open scope), and, while the operation runs, whatever carries on that handler's asynchronous context: a timer or promise it started, and a host's process-level `uncaughtException` or `unhandledRejection` callback that a fault from one of them fires (§3.5). A handler that a scope's `open()` runs, when the host calls `open()` outside any lifecycle operation, is the host's, even when it builds the version being staged: a lifecycle operation it requests queues behind that one, which does not wait for it (§8.3), and runs after it (§18.15). An `open()` called inside a lifecycle operation, such as from a `setup()`, runs its handlers within that operation, so a lifecycle request from one of them fails with `REENTRANT`, as one from the `setup()` itself does. One wait remains, bounded: a rollback waits for the builds of the discarded version that it took (§8.3 step 3), so such a handler that awaits the operation it requested, instead of giving up when its signal aborts, holds the rollback until `setupTimeoutMs`, and the operation runs after it. | K6, X3a, X3b, R6a, R6b, R7, IR1-upgrade-handler-awaits-use, IR1-activation-handler-awaits-disable, IR-setup-open-handler-reentrant, IR-rollback-holds-for-awaiting-handler |
| G8 | **Opens are never blocked by plugin lifecycle.** An open awaits only handlers at the scope being opened, never a `setup()` or an ancestor handler of an upgrade in progress. | X4d, X4f, X4g, X4h |
| G9 | **Plugin code the kernel awaits outside a hook call is bounded:** setup and scope handlers (`setupTimeoutMs`), dispose and close (`disposeTimeoutMs`), drain (`drainTimeoutMs`). The drain holds, because a call that is already aborted runs no plugin code through a nested hook or service call. | X4a, X4c, X4e, X4e2, V2 |
| G10 | **A scope opened or closed during staging** is served by at most one version afterwards, never by both: the old one if the upgrade rolls back, the new one if it commits. The commit waits only for the scopes that are open. A scope still opening is part of the upgrade only until the commit: its failure to build the new version before the commit rolls the upgrade back, and a build still running at the commit, or begun after it, is the live version's, so a failure there is isolated (§6), as in a scope opened after the commit: the upgrade has resolved, and that scope is left without the plugin (§18.15). A closing scope is skipped, not failed. | X2b, X2c, X4h, X21, FX5-commit-leaves-opening-builds, FX5-commit-before-build-begins, IR2-commit-not-deferred-by-opens |
| G11 | **Each fragment is disposed exactly once**, deepest first, including stacked upgrades while calls pin v1 and v2. | X12, X19, X21, X24 |
| G12 | **Parents first.** A version's scope handler never runs without that version's fragments above it. | X4h, X4i, X4k, P3 |
| G13 | **Deterministic order**, from the installed declarations only (never from a batch still staging), recomputed at every commit. | K4, X7, X7b, X7c, R2a, R2b |
| G14 | **Nothing retained.** Retired generations, finished calls and closed scopes are unreachable. | X8, X8b, X8c |
| G15 | **Re-activation waits for its own retirement, by name.** Enabling a plugin again, or `remove()` then `use()` of the same name, waits until the previous generation has released what it held, such as a port or a lock. The wait happens before the operation queues (§3.5). | X16, R4, R7, V2 |

**Ownership (correctness graft C8, in part).** Ownership is checked against the frozen declarations
of the *installed* plugins, and it is a check on who calls, not on generation state:

- an owner may call its hook during its own `setup()`, while it is still staging (K3), including a
  hook whose ownership moves to it within the same batch: a staging version's code resolves owners from
  the batch's prospective declarations, and everyone else from the committed ones (R9);
- an owner's in-flight code may still call its hook while it is retiring (X3c);
- a context whose fragment was disposed is `STALE` (X11c2);
- once ownership has moved to another plugin, the former owner gets `NOT_OWNER` (X11c).

### 8.5 What happens to …

| thing | on upgrade / reconfigure | on disable | on scope close |
|---|---|---|---|
| taps | Swapped at commit. Calls in flight keep the old ones. | Gone at once for new calls. In-flight calls finish. | Gone for this subtree. |
| published hooks | The handle is unchanged, and tappers are untouched. A staging owner calling its hook sees its own new taps. | Tappers become `degraded` (their taps stay dormant). Callers get `UNKNOWN_HOOK` if the plugin is removed. | – |
| services | Facades reach the new binding from the next method call. Calls in flight finish on the old binding. | Method calls get `INACTIVE` with the reason. Consumers stay active or degraded. | Bindings made in that scope disappear. |
| resources | Adopted (held by both versions until each is disposed), or declined and then closed after the drain. | Released after the drain (`'disable'`), and closed unless an older, still-draining version also holds them. A later `enable()` starts with `previous` undefined. | Released after the drain (`'close'`). |
| in-flight calls | Drain, then abort. | Drain, then abort. | Drain (nested calls allowed), then abort; the scope signal aborts. |
| a failed step | `UPGRADE_FAILED`; the old version is untouched. | – | Per-plugin handler failures on open are isolated. |

### 8.6 Install versus upgrade

- A `use()` of an installed name replaces it, whatever the version: on a live plugin it is an upgrade
  (staged, committed in one step, resources offered as `previous`, §8.3), and on one that is not live
  it takes the new object (§3.5). Versions are not compared; the lower-version refusal went in
  feishu-cc's M3 (§18.3). An equal version is a reload (the development loop).
- The kernel does not tell a new version of a plugin from another plugin reusing its name. Keeping names
  unique is the host's job, and for now nothing does it: there is no host code yet. feishu-cc's host, built
  in its M4, is to check that a plugin's name equals the name of the directory it is loaded from; loading
  from a directory of that name does not by itself make the object's `name` match (§18.3).
- To replace a plugin without handing its resources over, `remove(name)` it first (K8, R4). The new
  `use()` waits for the old generation's retirement (G15, R4). The old version's resources are closed,
  not handed off, and its dependents degrade between the two calls.

---

## 9. Error model

### 9.1 `KernelError`

Every error the kernel raises or attributes is a `KernelError`. That holds for arguments of the declared types. A
value typed `string` that is not one, and whose `String()` throws, is checked in one place, the key of a keyed call
(§9.3); elsewhere what it throws escapes as it is (§15.1, item 19).

```ts
class KernelError extends Error {
  code: ErrorCode; plugin?: string; hook?: string; scope?: string; phase: Phase
  culprit: Frame      // the innermost frame that names a plugin: who actually failed
  cause?: unknown     // the error this one wraps (a KernelError or the original throw)
  toJSON(): object
}
type Phase = 'call' | 'service' | 'setup' | 'dispose' | 'upgrade' | 'validate' | 'lifecycle'
```

Phase `'setup'` covers scope handlers as well, and so does the message: `p failed in setup @ root/room:r1` is `p`'s
`room` handler in that room, and only `@ root` is `setup()` itself. The scope path says which (feishu-cc's M4
prototype Q7; the message stays, §18.17).

**Wrapped, never mutated.** Each frame an error crosses (tap → nested call → outer tap) adds a new
`KernelError` whose `cause` is the previous one. Therefore:

- original stacks survive;
- a shared rejected promise awaited by two taps yields two reports, each with only its own frame
  (X9f);
- `culprit` points at the innermost plugin (X9b, B4).

A frame passes the error through unchanged when it is the same frame.

**One copy of the kernel.** `e instanceof KernelError` is the class's own check: it holds for errors
built by the same copy of the kernel. The registry-symbol brand that made it hold across two copies in one
process (L0-3) went in feishu-cc's M3 (§18.4); feishu-cc loads one copy. Inside the kernel, `isKernelError()`
asks the same without reading the value, so that it never throws: a value is a KernelError when this copy's class
constructed it, and a Proxy of one is not (§18.15).

**Blame is counted.** Each plugin's `errors` count and `lastError` appear in `explain()`.

### 9.2 Codes

| code | raised when |
|---|---|
| `HANDLER` | Plugin code threw or rejected in a handler, `setup`, a scope handler, `dispose` or a service method. This is the wrapping frame. |
| `TIMEOUT` | A call exceeded `handle.with({ timeout })`, a setup or scope handler exceeded `setupTimeoutMs`, or a dispose or close exceeded `disposeTimeoutMs` (reported, then abandoned). |
| `ABORTED` | A call was aborted: by the caller's signal, a scope close, or the drain timeout of a retirement. Also a resource that arrives after its build was abandoned, or was taken while it ran. |
| `NOT_OWNER` | A plugin called a hook it does not publish, a plugin called a host hook, or the host called a plugin hook. |
| `UNKNOWN_HOOK` | A call to a hook that no installed plugin publishes. |
| `UNDECLARED` | `ctx.use` of a service that is not in `deps` or `optional`. |
| `INACTIVE` | A service method call with no visible live provider. (A plugin that is installed but not active is not an error: `use()`/`enable()` resolve to its status and reason, and `explain()` shows it.) |
| `STALE` | A call or service use through the `ctx` of a disposed fragment. |
| `INVALID` | A shape mistake: a plugin name that is empty or holds `#` or whitespace, an unknown plugin or fragment key, a `deps`, `optional`, `before`, `after` or `publishes` that is not an array, an entry of one of them (or of `provides`) of the wrong kind, a hook in `deps`, a `setup` that is not a function, a malformed tap or `order`, `taps` that is not a callback (a plain array), a host hook listed in `taps` (host hooks are tapped by key), a service binding that was not declared, is duplicated or lacks a method, an unknown scope kind or wrong parent kind, a non-function scope handler, `dispose` on the plugin object, an empty or non-string version, a batch that upgrades live plugins and also names one that is not live (§3.5), `resource()` misuse, a keyed call whose key `String()` throws on (§9.3), `keys()` of an unkeyed hook, or `ctx.data()` of a scope kind the host did not declare. |
| `CONFLICT` | A hook with two publishers, a service with two providers, a plugin that publishes a host member, a duplicate name in one batch, or a scope name that is already open. |
| `CYCLE` | An ordering cycle. The message names the loop. |
| `SCOPE_CLOSED` | An open under a closing scope; a new call on a closed scope (from the host, or through a context whose call has finished); or `use()`/`enable()` after `root.close()` (at once, without waiting for retirements, R12). |
| `UPGRADE_FAILED` | An upgrade rolled back. The `cause` is the first staging failure. |
| `ACTIVATION_FAILED` | A first activation failed, and the plugin is `failed`. |
| `REENTRANT` | A lifecycle operation was requested from inside another lifecycle operation's handler. |
| `UNKNOWN_PLUGIN` | `enable`, `disable` or `remove` of a name that is not installed. |

### 9.3 Where errors go

| error | where it goes |
|---|---|
| a synchronous mistake (validation, ownership, closed scope, a keyed call whose key `String()` throws on) | thrown or rejected to the caller |
| a handler error under the `throw` policy | rejects the call |
| a handler error under the `report` policy | goes to `onError`, and the call continues |
| a scope-handler failure during an open | isolated: reported to `onError` and listed on the scope |
| a background failure (dispose, close) | reported to `onError` |
| an upgrade failure | rejects `use()` and is reported to `onError` once |

Nothing fails silently:

- a plugin whose dependencies are unmet is `inactive` with the reason, in `explain()` and in the status
  that `use()`/`enable()` resolve to (X10b, M2);
- a tap on a hook nobody publishes is `degraded` with the reason (X10a);
- rejected plugins are listed (§10);
- a `setup()` that never settles fails within `setupTimeoutMs` (X4c);
- whatever a plugin throws, or aborts a call with, is reported like any error, also a value that nothing can show (a
  revoked Proxy, a trap or a getter that throws): the message shows it as `String()` does, else as
  `Object.prototype.toString` does, else as `[unprintable value]`, and only an error the `KernelError` class
  constructed counts as one (§18.15, IR4).

---

## 10. Introspection: `explain()`

`explain()` returns plain JSON with no functions, class instances or cycles
(`JSON.parse(JSON.stringify(x))` deep-equals `x`; I1, X20). It is safe to call at any time, including
during a reload.

```ts
interface Explain {
  plugins: { name; version; state; reason?; rank; deps: string[]; publishes: string[]; provides: string[];
             errors: number; lastError?; inflight: number; unresolved?: string[] }[]
  hooks:   { id; owner: string /* '#host' or plugin */; ownerState?; kind; keyed; errors; keys: string[] }[]
  taps:    { hook; plugin; order: 'pre' | 'normal' | 'post'; scope: string; key? }[]
  services:{ token; provider?; providerState?; consumers: string[]; boundAt: string[] }[]
  scopes:  ScopeJSON   // { kind, name, path, fragments: string[], resources: string[] /* 'plugin:key' */,
                       //   failed: { plugin, reason }[], inflight: number, children: ScopeJSON[] }
  inflight:{ id; hook /* or 'service.method' */; scope; ms; plugins: string[] }[]
  retiring:{ plugin; version; scope; reason; heldBy: number }[]
  rejected:{ name; reason }[]
}
```

The following is a real excerpt: the chat host with `memory-kv`, `notes` and `greeter`, and one room
with one session open.

```json
{
  "plugins": [
    { "name": "greeter", "version": "1.0.0", "state": "active", "rank": 0, "deps": [], "publishes": [], "provides": [],
      "errors": 0, "inflight": 0 },
    { "name": "memory-kv", "version": "1.0.0", "state": "active", "rank": 1, "deps": [], "publishes": [], "provides": ["kv"],
      "errors": 0, "inflight": 0 },
    { "name": "notes", "version": "1.0.0", "state": "active", "rank": 2, "deps": ["service:kv"], "publishes": [], "provides": [],
      "errors": 0, "inflight": 0 }
  ],
  "hooks": [
    { "id": "command", "owner": "#host", "kind": "first", "keyed": true, "errors": "throw", "keys": ["hello", "note", "recall"] }
  ],
  "taps": [
    { "hook": "command", "plugin": "greeter", "order": "normal", "scope": "root/room:r1", "key": "hello" },
    { "hook": "inbound", "plugin": "greeter", "order": "normal", "scope": "root/room:r1" }
  ],
  "services": [ { "token": "kv", "provider": "memory-kv", "providerState": "active", "consumers": ["notes"], "boundAt": ["root"] } ],
  "scopes": { "kind": "root", "name": "root", "path": "root", "fragments": ["memory-kv", "notes"], "resources": ["memory-kv:data"],
              "failed": [], "inflight": 0,
              "children": [ { "kind": "room", "name": "room:r1", "path": "root/room:r1", "fragments": ["greeter"],
                              "resources": ["greeter:seen"], "failed": [], "inflight": 0, "children": ["…session:ann…"] } ] },
  "inflight": [], "retiring": [], "rejected": []
}
```

What the fields cover:

- **`plugins[].unresolved`** lists plugin names from `before`, `after` and `optional` that
  are not installed (M6).
- **`scopes`** lists only fragments that register something. A `setup()` that returns nothing is
  bookkeeping, not an entry.
- **`taps`** is sorted by hook id, then by the keys of a call (§7): group, plugin rank, scope depth.
  Taps that tie on all four are listed in scope tree order (a scope before its children, siblings in
  the order their `open()` began), and the taps of one fragment in declaration order. One plugin with the
  keys `x, y` in one room and `z` in a room opened later is listed `x, y, z`.
- **`hooks[].keys`** lists the keys of a keyed hook once each, over every scope, in the order a call
  would run their taps (§7); ties are broken the same way.
- **In-flight and retiring work.** `inflight` shows every running call, including service calls, and
  which plugins' fragments it holds. `retiring` shows old fragments waiting for their drain, and how
  many calls hold each one; a fragment leaves it once disposed, while the rest of its retirement may
  still be disposing.

---

## 11. Reloading plugin code from disk (not in the package)

Not in the package. Loading code is the host's job, and the kernel never imports code. The L1 host loads
each plugin version from a directory of its own (one per installed version), and imports it by that real
path. So every version has fresh module URLs and needs no cache-busting. The planning prototype's
`createModuleReloader` (`kernel/module-reload.ts`) had no caller, and the host never references it, so
implementation ticket 02 removed it (§3.7). A same-name, same-version `use()` is still a reload (§8.6).

The prototype's measurements for this section (`bench/reload-memory.ts`, `bench/http-scale.ts`) are history; they
stay in the planning prototype. The kernel's own retention is still measured: X8, X8b and X8c run
`test/bench/bench-leak.ts` and `test/bench/bench-nested-timeout.ts` (G14, §16).

---

## 12. Borrowed ideas and avoided debts

### 12.1 Borrowed

| idea | from | here |
|---|---|---|
| plain-object plugin, hook-named keys | Rollup | the plugin object is the root fragment; host hooks are its keys |
| object hook `{ order, handler }`, `pre`/`post` | Rollup | the same shape, on every hook, including published ones |
| errors stamped with plugin and hook | Rollup | stamped *and* wrapped: a cause chain plus `culprit`, never overwritten |
| in-flight ledger (`unfulfilledActions`) | Rollup | `explain().inflight` and `retiring`; the ledger also drives retirement |
| kind on the hook object; tap-only face; `withOptions`; HookMap | tapable | `hook.<kind>`; handles without `call`; `handle.with({ timeout, signal })`; `{ keyed: true }` |
| reversible effects, nested fibers, rollback of a failed apply | cordis | fragments per (generation, scope), disposed as a unit; staging with `'rollback'` |
| `resource(key, open(previous), close)` with kernel-tracked adoption | D2 (cordis-style effects, made explicit) | `ctx.resource`: identity decides adoption; an adopted value is held by every version that adopted it, and the last one closes it |
| contracts as id plus method list, facades without Proxy | D2 / D3 (VS Code and Backstage style) | `service<T>(id, { m: true })`, a frozen facade per `ctx.use` |
| unique names, deps, before/after with a topo sort | hapi (`@hapi/topo`) | `deps: ['html']` by plugin name (ranges were removed, §18.1); `before`/`after`, cycle errors naming the loop |
| bounded plugin loading | avvio (`timeout`) | `setupTimeoutMs` on `setup()` and every scope handler |
| token-typed `expose` | Rsbuild | string-id tokens, so identity survives a second module instance of a contract (§3.2) |
| returned disposers | hookable | generalized: nothing registers imperatively, so the fragment is the disposer |
| unknown ordering names reported | D3 | `explain().plugins[].unresolved` |

### 12.2 Avoided

| debt | how this kernel avoids it |
|---|---|
| code generation and truncated stacks | plain loops; stacks are asserted (K11, B4) |
| frozen ordering quirks | order is recomputed from declarations at every commit |
| the callback triple | one registration form; handlers may be sync or async |
| closed hook sets | plugins publish hooks with the host's primitives |
| semantics chosen at the call site | the kind is on the handle |
| per-build lifetimes | one long-lived kernel with dynamic scopes |
| the outermost error overwriting the innermost | errors are wrapped, never mutated |
| void-only hooks | 5 typed kinds |
| anonymous taps | every tap has a plugin and a scope, visible in `explain()` |
| silent PENDING | `inactive` with a reason, in `explain()` and in the status `use()`/`enable()` resolve to; setups are bounded |
| Proxy `ctx` or Proxy services | plain objects and frozen facades |
| reactive cascading restarts | dependents degrade and never restart |
| activation-order ordering | rank comes from declarations only |
| silent no-ops on unknown names | unknown keys, plugins and hooks are errors; `keys()` of an unkeyed hook and `ctx.data()` of an undeclared kind are `INVALID`; soft plugin-name references that are not installed are listed as `unresolved` |
| stale captured service handles | facades resolve on every call |
| a global lock on the inbound path | scope opens are not lifecycle operations |
| disposing under in-flight calls | retirement always drains first |
| per-call `AbortSignal.any` retention | one `AbortController` per call, as measured by the judges' probes |

---

## 13. Changes from D1, made knowingly

Each change names what was changed, why D1's reason for it no longer holds, and the test that pins
the new behavior.

1. **`handoff()`, `ctx.previous` and the D1 resource protocol were removed.** They were replaced by
   `ctx.resource`. `dispose(reason)` stays, as plain cleanup. D1 could not express "declined", so a
   reconfigure and every reload from disk leaked the old resource, and a failed upgrade closed the
   resource that the live version still used (X14, `author.md` §5). Using the old protocol now fails
   loudly (`P3-naive`).
2. **`service<T>(id)` now needs a method map.** `service<T>(id, { get: true, … })`. D1 rejected
   facades because they seemed to need a Proxy. A declared method list makes them plain frozen objects
   (X6a–c).
3. **Scope open and close are no longer lifecycle operations.** D1 serialized them for simplicity, and
   the cost was every inbound open waiting behind upgrades (~290 ms). `REENTRANT` now covers only plugin
   lifecycle requests made from inside another lifecycle operation's handler. Nested scope opens are
   allowed (K5).
4. **Named `before`/`after` edges beat the `pre`/`post` group.** In D1 the group always came first, so
   a contradicting edge was silently dropped (X7b). An edge names two specific plugins, so it is the
   more specific statement.
5. **A same-name `use()` with a lower version is refused** (X10c). D1 silently swapped in any object
   that reused a name. An equal version still counts as a reload. (Reverted in feishu-cc's M3: any
   same-name `use()` is a replacement again. Keeping names unique is left to the host, which does not
   exist yet, so for now nothing checks it, §18.3.)
6. **Declarations are snapshotted at `use()`.** D1 read the live, mutable plugin object, which
   allowed an ownership hijack (X11d). (Since feishu-cc's M3 the object is read into a plugin spec
   instead, §18.11.)
7. **A host-hook tap with the wrong kind is `INVALID` at `use()`.** D1 skipped host hooks in the kind
   check (X10d).
8. **Aborted and timed-out calls reject under the `report` policy** (X9e). D1 reported and continued.
9. **Setup and scope handlers are bounded** (`setupTimeoutMs`, X4c/X4e). D1 left them unbounded.
10. **Parents first is now a gate, not a recursion** (X4h, X4i). D1 also built parents first, but by
    recursing into ancestors inside `ensure()`, which made an open wait on an upgrade's root `setup()`.
    Now an open builds a generation only when its ancestor fragments already exist. A staging generation
    whose ancestors are still building is left to its swap, and a live one whose ancestor handler failed
    stays absent from that subtree.
11. **Staging visibility.** A staging generation's own calls see its own taps (K3). In D1, `tapsFor`
    read committed fragments only, so a new version calling its own hook during `setup()` saw the old
    version's taps.
12. **`explain()` gained fields:** `plugins[].unresolved` and `scopes[].resources`.

---

## 14. Size and surface

### 14.1 Lines

**Raw** lines are the non-blank, non-comment lines of the source as written. Until feishu-cc's M4 the source was
dense (many lines exceeded 160 characters), so the count flattered the kernel; since then oxfmt formats it (§18.18).
The size test (`test/mechanisms.test.ts`, "K11 no
code generation; K12 kernel is domain-free; size report") prints it for `src/`. The prototype also counted
**normalized** lines, as the TypeScript printer emits them; that count stops at the import (1608, measured with
TypeScript 5.9 before the review fixes of `PROVENANCE.md`). TypeScript 7, which feishu-cc builds with, exports only
`version` from its main entry, so the test lost its printer there (`PROVENANCE.md`). TypeScript 7.0.2 does have one in
its unstable API, `typescript/unstable/sync`, as `Project.emitter.printNode`, run by a `tsgo` process it spawns
(measured 2026-12-12, feishu-cc's ticket 56). The count is not taken up again: that printer keeps comments and is not
5.9's, so its count would not compare with 1608. Since M4, oxfmt does what the normalization was for (§18.18): the
raw count of the formatted source is the one that compares.

| file | raw at the end of feishu-cc's M2 (the import plus its review fixes) | raw in feishu-cc's M3 (§18) | raw now, formatted (feishu-cc's M4, §18.18) |
|---|---:|---:|---:|
| `runtime.ts` | 860 | 810 | 1240 |
| `records.ts` | – | – | 76 |
| `kinds.ts` | – | – | 28 |
| `explain.ts` | – | – | 187 |
| `spec.ts` | – | 241 | 298 |
| `state.ts` | – | 59 | 65 |
| `api.ts` | 199 | 199 | 308 |
| `order.ts` | 63 | 54 | 95 |
| `index.ts` | 8 | 8 | 50 |
| **total** | **1130** | **1371** | **2347** |

The first two columns count the dense style the kernel was imported with (`spec.ts`, §18.11, and `state.ts`, §18.12,
were written one statement to a line, as the repository's own code is), so they are no measure of growth, and the
step to the last column is the format: the same source counted 1538 raw lines just before oxfmt formatted it. From
the last column on, counts compare. The fixes of §18.14 added 65 (runtime.ts 41, spec.ts 13, state.ts 11); §18.15
took 10 out of runtime.ts, and its last fix added 14 (spec.ts 9, api.ts 5). Since: explain.ts 1 (§18.18, `keysOf`),
api.ts −1 (§18.16, the optional keys declared `| undefined`).

- The package keeps no size cap. The planning prototype's K13 test asserted fewer than 1700 normalized
  lines. With about 100 lines of headroom, that cap lets a new 20-line mechanism through and stops only
  a legitimate fix, whose author then raises the number. What keeps a mechanism out of the kernel is a
  ticket that names a failure.
- At the import (feishu-cc's M2, before its review fixes) the package was 52 normalized lines (48 raw)
  smaller than the prototype's last count, 1657 (1165 raw): `module-reload.ts` (51 normalized, 47 raw)
  was removed, and `index.ts` lost one line with its export (§17.7). The review fix that makes a hook in
  `deps` `INVALID` then added 3 normalized lines (1 raw). The table above has the counts since.
- The prototype's history: before the review the kernel was 1609 normalized, 1134 raw (the spec then
  reported only the raw count). The review's fixes cost +38 normalized lines, net of what they removed
  (§17). The Fable review's fixes then removed 11 (1647 → 1636), mostly the hand-written range matcher
  that `semver` replaced (§17.4). The `taps` callback added 4 (1636 → 1640, §17.5). The contract
  changes added 17 (1640 → 1657, §17.6).
- For comparison, the wheels are conventionally formatted: Umi's registry alone is about 1.2k lines, and
  lite-tapable plus an Umi-like registry about 1.9k, without lifecycle, scopes, hot reload, services,
  ownership or attribution.

### 14.2 Exports

`package.json` `exports` has only `.`. The kernel is not a contract: plugins never import it. They
import the plugin API kit (`@excitedjs/dreamux-plugin-api`), which re-exports what authors use. So what
the kernel exports is constrained only by the kit.

| kind | count | names |
|---|---:|---|
| values | 7 | `hook` (5 factories), `service`, `provide`, `scope`, `defineHost`, `KernelError`, `createKernel`. With the factories counted separately, that is 11 callable entry points. `tap` is not exported: a plugin receives it as the argument of its `taps` callback (§17.5). |
| types | 40 | Most are inference helpers an author never writes. |

The exported names total **47**. The types an author may write by name are few: `PluginOf` (a
plugin's type), `Hook` and `Service` (contract handles), `Ctx` and `SetupCtx` (a hook handler's context, and that of
`setup()` and scope handlers, §4.4), `KernelError`,
and on the host side `Kernel`, `Scope`, `KernelOptions` and `PluginStatus`. `NotInPublishes`,
`NotInDeps` and `KeyedTaps` exist so that type errors name the missing declaration (§4.4).

### 14.3 What a plugin author learns: about 11 concepts

1. The **plugin object**: `name`, `version`, and host hooks as keys (Rollup); `host.plugin()` types it,
   `PluginOf<typeof host>` names it.
2. The **hook kinds** (5), what a handler returns for each, and the per-kind error policy (the outermost
   host hook's policy decides, §5).
3. **Taps**: a function, `{ order, handler }`, or a key record for keyed hooks.
4. **Published hooks**: `hook.<kind>(id)`, `publishes`, `taps: (tap) => [tap(handle, fn)]` (typed as
   strictly as a host-hook key), owner-only `ctx.call`.
5. **Services**: `service<T>(id, { method: true })`, `provides` (a token, or `provide(token, impl)` as
   shorthand), and `ctx.use`, whose facade always reaches the live provider (optional: per call).
6. **Scopes and fragments**: `setup()` and scope handlers return fragments (host-hook keys, `taps`,
   `provides`, `dispose`), built parents first.
7. **Resources**: `ctx.resource(key, open(previous), close)`. Returning `previous` adopts it; anything
   else declines it; a changed shape is migrated (§4.6).
8. **Dependencies and order**: `deps`, `optional`, `before`, `after`.
9. **`ctx`**: `signal`, `call`, `use`, `data`, `keys`, and in `setup()` and scope handlers `resource` (two types, §4.4).
10. **Lifecycle**: states with a reason; reload is `use(newObject)` with the same name;
    reconfigure is `use(factory(config))`.
11. **`STALE`**: a callback that captured an old version's `ctx` (a timer, a socket listener) fails
    loudly after that version is disposed; stop it in `dispose` or a resource `close`.

The newcomer review counted 13 against the claimed 10. Its "decode `never`" item is gone (§4.4). Policy
composition is folded into item 2. The loose `tap()` context, once a caveat of item 4, is gone (§17.5); the
callback replaced the array rather than joining it, so there is still one way to write a tap and the
count stays at 11. Items 7, 10 and 11
are paid for by hot reload. Rollup's author surface is about 4 concepts for a single-build tool.

In numbers:

| part | count | members |
|---|---:|---|
| author functions | 5 | `host.plugin`, `tap` (the `taps` callback's argument, not an import), `service`, `provide`, `hook.*` |
| plugin fields | 10 | `dispose` is reserved but rejected on the plugin object |
| fragment fields | 4 | host-hook keys, `taps`, `provides`, `dispose` |
| tap-object fields | 2 | `order`, `handler` |
| `ctx` members | 6 | `plugin` and `scope` were removed: no scenario used them (§17) |
| handle methods | 1 | `with` |

The host side adds `defineHost`, `scope`, `createKernel`, the 7 `Kernel` members, the 4 `Scope`
methods and the 4 `KernelOptions`.

---

## 15. Known limits and open questions

### 15.1 Known limits

1. **(Resolved by issue 18.)** A published-hook tap's `ctx` used to be loose. `taps` is now a callback
   whose `tap` carries the plugin's strict `ctx` (§4.2, §17.5). The item is kept so that later items
   keep their numbers.
2. **Structurally identical published hooks are interchangeable at the type level** (P5). Ids are not
   literal types, because an explicit type argument blocks id inference. The runtime `NOT_OWNER` check
   catches this (K2).
3. **(Not in the package.)** The planning prototype's module reload retained code per generation (§11).
   The kernel no longer loads code, so code retention now belongs to the host: it loads each installed
   version from its own directory, and each loaded version stays resident until the daemon restarts
   (Q4). The item is kept so that later items keep their numbers.
4. **The plugin namespace is flat.** The 11 plugin field names cannot be host member names, and a scope
   kind and a hook cannot share a name. `defineHost` rejects both loudly (see Q1).
5. **An `enable()` of a plugin requested from inside one of that plugin's own retiring calls** waits
   for the drain timeout. That call holds the old generation, so the call is then aborted and the
   enable completes. This was verified by a probe; the defensible pattern is to request it from
   outside the call.
6. **Atomicity is per call and per batch of upgrades, not per host operation.** A host pipeline that
   makes several calls (for example, per message: `inbound` → `command` → `reply`) can see v1 in one
   call and v2 in the next (see Q2). A batch that installs several fresh plugins activates them one at a
   time (G1, R8), and a batch cannot mix upgrades with installs (§3.5).
7. **In-flight means inside a hook or service call.** Timers and fire-and-forget promises started by a
   handler are not tracked. The fragment's `dispose` or a resource `close` must stop them.
8. **Hook calls are unbounded unless the caller passes a timeout** (`handle.with({ timeout })`). The
   kernel cannot choose a timeout for plugin logic.
9. **An upgrade must build in every scope that needs it, including one where the live version's
   handler failed and was isolated.** A new version that succeeds there heals the scope: its fragment
   appears after the commit. A new version that fails there fails the whole upgrade with
   `UPGRADE_FAILED` naming the scope. A persistent per-scope failure therefore blocks upgrades of that
   plugin until the scope closes. This fails loudly, and staging is all or nothing by design. The
   failure entry in `explain()` is cleared at commit, not before, so a rollback keeps it (X4k).
10. **The staging rescan could, in theory, keep finding new scopes** under unbounded, continuous opens
   of scopes the upgrading plugin has handlers for. The planning prototype did not observe it at 1000
   concurrent opens.
11. **Not built, because no scenario needed it:** the following were left out.
    - hooks with an onion or "around" shape (`await next()`);
    - pattern keys for keyed hooks;
    - Rollup's `filter`;
    - scope kinds declared by plugins;
    - synchronous hook variants;
    - a per-generation tap cache (each call scans the scope chain).
12. **`explain()` costs O(plugins × scopes).** It is meant for inspection, not for hot paths.
13. **Resource typing.** `previous` is typed as the new version's `T` (§4.6, migration recipe), and `T`
    is not inferred from an unannotated `previous` (annotate it).
14. **An optional service is `undefined` at the time of `ctx.use`** when absent; captured once, it
    stays `undefined` (§4.5).
15. **A fragment that binds a service not listed in the plugin's `provides`** fails at activation with an
    exact message, not at compile time. Typing it would need one more generic on the plugin type.
16. **(Not in the package.)** The planning prototype required plugins under a reload root to be ES
    modules (§11). The kernel no longer loads code: how plugin code is loaded, and what stays resident,
    is the host's job (each installed version stays resident until restart). The item is kept so that
    later items keep their numbers.
17. **The G15 wait sits outside the queue**, so an operation that must wait for a retirement takes its
    place in the queue after that wait, behind operations requested meanwhile. A retirement that
    begins after that wait (for example a `disable` queued just before) is still awaited inside the
    queue; only a dispose that awaits lifecycle work in exactly that interleaving can then stall the
    queue, bounded by `disposeTimeoutMs`.
18. **(Resolved in feishu-cc's M3, §18.10.)** A batch that upgraded a live plugin and also gave a plugin
    that was not live a new object could fail after its commit, with a cycle among the old and new
    declarations. Such a batch is now refused before anything runs. The item is kept so that later items
    keep their numbers.
19. **A value typed `string` whose `String()` throws** is a `KernelError` only as the key of a keyed call (§9.3).
    Elsewhere the kernel turns such a value into a string without a guard, and what it throws escapes as it is: the
    name given to `open()` (its promise rejects with the raw error), the name given to `enable()`, `disable()` or
    `remove()`, and the kind given to `ctx.data()` (each throws or rejects with it). A resource key of that shape is
    accepted, and every later `explain()` throws. Measured with a `toString` that throws (feishu-cc ticket 20); only
    plain JavaScript or a cast passes such a value. The keyed call is guarded because a host passes outside input to
    it (feishu-cc's decision ticket 01).

### 15.2 Open questions for the operator

- **Q1 (author graft A6, not taken; sharpened by the review).** Keep the flat Rollup namespace, with 13 (11 since feishu-cc's M3, §18.2 and §18.6)
  reserved field names that fail loudly at `defineHost`? Two costs are not in the original framing:
  - A separate `scopes` field for scope handlers (`scopes: { room(r, ctx) { … } }`) frees every
    scope-versus-hook collision for one reserved word. It does not free the plugin fields (13 then, 11 now).
  - Evolvability: any future top-level plugin field (Rollup's `filter`, `meta`) breaks a host that
    already uses that name for a hook. Until this is decided, the rule is that no top-level plugin field
    is added without a host-compatibility note.

  **Package (implementation ticket 02):** kept flat. A collision fails loudly at `defineHost`, and the
  rule stays: no top-level plugin field is added without a host-compatibility note. A `scopes` field
  fixes no failure that has happened.
- **Q2.** Should a host be able to pin one generation set for a multi-call operation, such as one
  message's pipeline? Today atomicity is per call.

  **Package (implementation ticket 02):** no pinning; atomicity is per call. The L1 design decided that
  no call spans an agent turn: a turn's state lives in the host's ledger, and the host is not
  hot-reloaded. A mid-turn upgrade of a runtime or channel plugin interrupted nothing.
- **Q3.** Are the defaults right: `setupTimeoutMs` 10 s, `drainTimeoutMs` 5 s, `disposeTimeoutMs` 5 s,
  and no default call timeout?

  **Package (implementation ticket 02):** the defaults are unchanged (setup 10 s, drain 5 s, dispose
  5 s, no default call timeout). `drainTimeoutMs` is one global option, not per plugin. L1 models a long
  agent turn as a scope, not a call, so a turn is never a drained call. Changing a default is a behavior
  change and needs its own ticket: the host's tests are written on these defaults.
- **Q4.** Is the code retained by module reload acceptable with a restart policy, or should some
  plugins run in workers behind a serializable contract?

  **Package (implementation ticket 02):** moot for the kernel. With the reloader removed, the kernel
  never imports code. The host loads each version from its own directory, and each loaded version stays
  resident until the daemon restarts; that was accepted.
- **Q5 (sharpened by the review; decided 2026-09-27; moot since feishu-cc's M3, §18.3: a lower version is an ordinary staged upgrade).** Rolling back to an older release (a lower version, or `git checkout`
  of the older plugin file and a disk reload) is refused with `CONFLICT`. The only path today,
  `remove()` then `use()`, closes the plugin's resources instead of handing them off, and degrades its
  dependents in between. Options: keep it; add `use(p, { replace: true })`, an ordinary staged swap
  that offers `previous` and commits atomically; or drop the version check, so any same-name `use()`
  is a swap (then a different plugin reusing a name replaces the installed one silently).
  Issue 11 decided it under the operator's standing ruling 「都由你来决定,但是要保证不过渡设计」: keep it,
  and L0 is unchanged. L1 rolls back with `remove()` then `use()`, hands no resource over, and puts the
  running version back if the target fails; the cost is that the plugin is offline for a few seconds
  (`l1-skeleton/design/11-plugin-packages.md`, decision 3.1). The L1 prototype does this in its config
  driver, through `host/installed.ts`.
- **Q6 (decided 2026-09-27).** Published hooks are tapped only through a callback,
  `taps: (tap) => [tap(h, fn)]`, so a tap handler's `ctx` is as strict as a host-hook handler's (K3,
  "the same typing as host hooks"). The array form was removed, so there is still one way to write it,
  and the `tap` import is gone. The operator's ruling: 「按照你的推荐来就行」 (session log §19; issue 18). The evidence
  that reopened it: on the loose path, a tap that used a service it had not declared passed `tsc` and
  CI, and failed only on first use in production (architecture review 0927, item 4). See §17.5.
- **Q7 (new).** Plugins cannot call host hooks (K2), so a Rollup-style resolver plugin needs the host to
  offer a scope-bound operation (§3.8), and there is no `skipSelf`. Should L0 instead allow a host to
  mark a hook as re-entrant by plugins, with a kernel `skipSelf`? That relaxes K2.

  **Package (implementation ticket 02):** plugins still cannot call host hooks (K2 is unchanged). A
  Rollup-style resolver uses a scope-bound operation that the host puts in the scope data (§3.8, test
  N-F4). There is no `skipSelf`.
- **Q8 (decided; confirm).** Two decisions taken under K14 that change what authors see:
  - Host capabilities (opening scopes, lifecycle operations) are offered by a plugin the host installs
    (§3.8), not by a kernel-level "host provides a service" mechanism. The minimalism review proposed
    the mechanism; it was not built, because the plugin form is already versioned, introspectable and
    replaceable, and needs no special owner in service lookup, validation and `explain()`.
  - `ctx.plugin` and `ctx.scope` were removed: no test, host or example used them. A newcomer probe
    printed `ctx.scope.path` for debugging; errors already carry the scope path. Restoring them is two
    lines if a scenario appears.

---

## 16. Scenario-to-test map

Run from the repository root:

```
npm test -w @excitedjs/dreamux-kernel
```

It runs `node --conditions=dreamux-source --test 'test/**/*.test.ts'`, so the tests import the kernel
by package name and run against `src/`. Result: 384 tests (feishu-cc's M5 ticket 15). All pass except 1 that runs as `todo`
(known, by design; `test/known-by-design.test.ts`). The type tests use the workspace's TypeScript:
they resolve `typescript/package.json` with `createRequire(...)` and run the `bin/tsc` beside it; there
is no `npm ci` inside the package. The repository's `npm run typecheck` includes the package's `src/`
and `test/`.

| file | tests |
|---|---|
| `test/bundler.test.ts` | B1 host hooks (virtual module, uppercase, banner `post`) · B2 published `html/beforeEmit` and non-owner rejection · B3 ordering permutations and cycle · B4 attribution, nested culprit, async stacks |
| `test/chat.test.ts` | C1 room/message scoped taps · C2 keyed `command` · C3 per-session `tools` collect · C4 `kv` service gating · C5 `card/render` and link-button |
| `test/reload.test.ts` | H1 disable/enable · H2 in-flight across an upgrade · H2b drain-timeout abort · H3 reloading a hook owner · H4 reloading a service provider · H5 resource handoff and hung dispose · H6 rollback · H8 reconfigure |
| `test/introspection.test.ts` | I1 · `explain()` details the host reads (§18.7): `services[].boundAt`, fragments in rank order, `inflight[].ms`, `taps` by hook, group, rank and depth and then in scope tree order (the taps and keys of one plugin in two sibling scopes), fragments that only bind, hold or dispose |
| `test/types.test.ts` with `test/types/*.ts` | T1 kinds (7 directives) · T2 owner-only call (6) · T3 typed services with method lists (4) · T4 `PluginOf` (2) · T5 type errors name the missing declaration · T6 strict `taps` callback on the plugin object and in setup/scope fragments, array form refused (7) · T7 `SetupCtx` in setup and scope handlers, `Ctx` without `resource` in every hook handler (4) · P1–P11 the judge's type probes (11) · P6-runtime |
| `test/mechanisms.test.ts` | K7 policies, timeout and abort · K8 static and dynamic mistakes, unresolved names, same-name replacement · Q6a a plain array in `taps` is refused · K3 published keyed hook, staging sees its own taps · K2 structural twin at runtime · K5 scope isolation, nested opens, resource rules · K6 REENTRANT, self-reload, detached retirement · K4 order across reload, before/after beats groups · K11/K12 no codegen, domain-free grep, and a size report (no cap, §14.1) · Q6b the plugin object's `taps` callback runs once per `use()` |
| `test/x-hot-reload.test.ts` | X1 X2a–c X3a–c X6a–c X14 X14b X15 X16 X17 |
| `test/x-dispose-liveness.test.ts` | X4a–g X4e2 X4h (open during a slow upgrade, parents first) X4i (parents first on failure) X4j (staging failure during an open is reported once) X4k (an upgrade heals a failed scope at commit; a rollback keeps the entry) |
| `test/x-errors.test.ts` | X9a–g · E-toJSON-no-culprit `KernelError.toJSON` (§9.1) · a thrown string is wrapped and kept as the cause |
| `test/x-failloud-owner.test.ts` | X10a, X10b, X10d–g (X10c went with the lower-version refusal, §18.3) X11a–e X11c2 X12 X13 |
| `test/u9-surface.test.ts` | §18.17: KK1–KK3 a keyed call whose key `String()` throws on, from the host and from a plugin, is `INVALID` and not reported, and the keys and first arguments that still pass · X13-removed-after-binding a method deleted after `use()` is the provider's `HANDLER` · Q5-install-after-failure the members after a failed install still activate |
| `test/x-order-cascade.test.ts` | X5 X5-opt X7 X7b |
| `test/x-leak.test.ts` | X8 X8b X8c (runs `test/bench/bench-leak.ts` and `test/bench/bench-nested-timeout.ts`) |
| `test/x-extra.test.ts` | X18 X19 X20 X21 X24 X7c |
| `test/author.test.ts` | P1 minify · P2 digest and weather · P3 feed (upgrade, reconfigure, disable) · the P3-naive probe · facade-follows-reload probe · message-scope probe |
| `test/rv-hot-reload.test.ts` | Review: R1a–b stacked adoption · R2a–b rank during staging · R3a–b a failing upgrade batched with a member that is not live is refused · R4 remove + use (and control) · R5 setup sees its own root taps · R6a–c drained calls at a closing scope · R7 no lock inversion · R8 narrowed G1 · R9 ownership moving in a batch · R12 `use()` after `root.close()` rejects at once |
| `test/rv-controls.test.ts` | Review: R11a–d races that survived · R11e churn memory (runs `test/bench/churn-leak.ts`) |
| `test/rv-surface.test.ts` | Review: M1 one way to tap a host hook · M2 `use()` statuses · M5 no silent answers · M6 unresolved names · M8 host-capability plugin · N-F2 resource shape migration · N-F4 scope-bound host operation and `ctx.data` · N-F11 `config` is an unknown key; options live in the factory's closure |
| `test/rv-fable.test.ts` | Fable review: V2 no service call from an aborted call, so retirement, `settled()` and `enable()` finish · W1 `ctx.keys` in `setup()` agrees with `ctx.call` · V3 a version is any non-empty string; an empty or non-string one is `INVALID` |
| `test/known-by-design.test.ts` | R8a from the planning review, kept as `todo`: a batch commits only its upgrades together (G1, §17.2). R8b went with mixed batches (§18.10); R10a–b were not ported, they tested the removed reloader |
| `test/tarball.test.ts` | The packed kernel installs into an empty project and runs a minimal host from `dist/`; a TypeScript host type-checks against the installed declarations |
| `test/review-fixes.test.ts` | Defects the package review found: a hook in `deps` is `INVALID` (§4.1) |
| `test/state.test.ts` | The moves of `src/state.ts`: every pair of scope, fragment and generation states, legal or a thrown kernel bug, the precedence of a plugin's status facts, and which facts are not asked |
| `test/review-fixes-4.test.ts` | The incremental review after the closing review's fixes (§18.15): IR1 a handler run by an `open()` during an upgrade or first activation that awaits a lifecycle operation holds nothing · IR2 opens that keep coming do not defer a commit · IR3 nor does a build a close took · a handler run by an `open()` that a `setup()` calls is the operation's, so its lifecycle request is `REENTRANT` · a rollback waits for a handler that awaits a lifecycle operation, bounded · IR4 any thrown value, also one that nothing can show (a revoked Proxy, a trap or a getter that throws), fails a setup like any other, closes what it opened, aborts a call as `ABORTED`, and rejects or throws nothing unhandled |
| `test/review-fixes-3.test.ts` | The closing review of the second batch (§18.14): FX1 a plugin that requires itself is `INVALID`, statuses of a deep chain stay fast · FX2 a setup's own `SCOPE_CLOSED` fails it once · FX3 an `onError` that throws or rejects changes nothing · FX4 a build taken by a disable, a close, a rollback or a commit is aborted and fails nothing, a taken build timing out is reported once · FX5 the commit leaves the batch's builds in opening scopes to their `open()` (G10, §18.15) · FX6 no double close after an asynchronous adoption, a stale scope failure healed · FX7 `use()` never throws, statuses during staging, `root.close()` detaches |
| `test/review-fixes-2.test.ts` | The fixes feishu-cc applied at the import (`PROVENANCE.md`): RF1 a loop with a dependent is `CYCLE` naming the loop · RF2a–d `settled()` and re-activation wait for a fragment built after its plugin or scope went away · RF3 an error from a late `dispose` reaches `onError` |
| `test/defaults.test.ts` | §3.4 and Q3 on fake timers: setup 10 s, drain 5 s, dispose 5 s, no call timeout, `console.error` by default; an option of 0 is honoured, not replaced by the default |
| `test/validation.test.ts` | Malformed input fails loudly: reserved and mismatched host members, plugin names and plugins that are not objects, publishing a host member, tap and fragment shapes, tap values, `taps` callbacks that return no array or throw, `deps`/`publishes` entry kinds, list fields that are not arrays, `before`/`after` entries, `setup`, `provides` and bindings, `resource()` outside a build, an undeclared scope kind, chained `.with()` |
| `test/order-and-blame.test.ts` | §7 rank edges (services, optional, before/after), scoped plugin names in `deps`, what `optional` excuses on a tap of a published hook: the hook listed lets its publisher be missing or not running, the publisher named lets it be not running, neither hides a running publisher of another kind or keying, and only an entry of that kind counts (§4.2, §18.19), a cycle with a chain of dependents downstream named exactly, a loop of three and a loop the cycle walk enters from outside it named exactly, culprit and error counts, side-effect activation failures reach `onError` |
| `test/lifecycle.test.ts` | §3.5 operations one at a time in order, REENTRANT only while the outer operation runs, G15 wait inside the queue, `use()`/`enable()` of failed, inactive or disabled names, `settled()`, `explain().rejected` cleared, disposal after aborted calls settle, a batch upgrade's setups in dependency order whatever the batch order, a `use()` queued when the root closes, a batch that mixes upgrades with installs refused (MB-refused, MB-refused-hook-move) and the two kinds accepted (MB-accepted), a plugin `inactive` (`activating`) while it activates, `degraded` while a fragment taps an unpublished hook |
| `test/scopes-staging.test.ts` | Opens and closes racing an upgrade (G3, G10, G11), scope signals, service bindings in scopes and in a batch (G5), R9, a failed batch that moved a hook, `explain().scopes[].inflight`, `root.close()` during a first activation, every plugin `disabled` (`kernel closed`) after it whatever follows, a setup failing after it not reported, a room closed during staging never built, a scope closed twice, a scope closed while a child of it opens (its child's fragments first, `settled()` waiting) |
| `test/fragments-calls.test.ts` | Late and invalid fragments disposed with `rollback`, fragment signals, a setup signal aborted in the step that disposes its fragment and before its `dispose()`, so a list of generations that each leaves on its signal never hands work to a `STALE` one (§4.4, §18.19), dispose then resources in reverse, `undefined` never adopted, a late `previous` not closed, `null` in waterfall and collect, no tap after abort, optional services and frozen facades, finished calls at a closed scope, timers and listeners released (G14), a timed-out setup that settles with nothing, `UNDECLARED` beside a declared service, a late resource whose close fails, a tap object without `order`, a setup that rejects after its timeout reported under `'setup'`, or not at all when it rejects with its signal's reason |
| `test/bounded.test.ts` with `test/spin-scenarios.ts` | For the catalog mutants that make the kernel loop for good on settled promises (feishu-cc ticket 22): five scenarios copied from other files, each run in a worker thread and bounded by the main one, so such a mutant fails an assertion instead of the catalog's time limit |
| `test/on-error-this.test.ts` | §18.18: OE1 an `onError` written as a method of the options runs on them, not on the kernel's runtime object |
| `test/m4-review.test.ts` | feishu-cc's M4 review (ticket 56): X13-contract-skew a consumer's token naming a method the provider's token lacks is the provider's `HANDLER` at the call · X13-getter-throws so is a getter on the implementation that throws when the call reads it (§4.5, §18.17) · OE2 an `onError` that is not a function, `null` or `undefined` makes `createKernel` throw · OE3 a `null` one is the default · TO-symbol a Symbol for `setupTimeoutMs` fails each setup as its plugin's `HANDLER` (§3.4, §18.18) |
| `test/failed-not-retried.test.ts` | For the catalog mutant `LC-failed-retried` (feishu-cc ticket 45): a plugin whose setup failed stays `failed` through its own `use()` and a later evaluation; its setup fails only once, so a kernel that retried it would stop and fail the test at once |

The K12 grep runs over `src/`. It matches `dreamux|team|agent|channel|feishu|codex|room|session|bundl|chunk`
as substrings (case-insensitive), and `turn` everywhere except inside `return` (`(?<!re)turn`), so
`turnId` or `onTurnStart` would be hits. It finds nothing.

---

## 17. Review changes

This section is the planning prototype's history, kept as it was written. Its paths (`final/`,
`kernel/`, `hosts/`, `bench/`, `reviews/`, `fable-review/`, `l1-skeleton/` and the probe directories)
are in the planning prototype, and its test counts are the prototype's. §17.7 records the move into
the package. It still describes what feishu-cc's M3 removed: version ranges, `conflicts`, the
lower-version refusal, the `KernelError` brand, the `semver` dependency and `config` (§18), and the
test file `test/rv-contract.test.ts`, which went with them.

Three reviews examined the final kernel: a hot-reload and concurrency breaker
(`reviews/hot-reload-breaker.md`, R-ids), a newcomer plugin author working from this spec only
(`reviews/newcomer-author.md`, F-ids, written N-F here), and an architecture critic on genericity and
minimalism (`reviews/minimalism-critic.md`, F-ids, written M-F here; its probes are M1–M8). Every finding
was reproduced before it was acted on. The reviewers' failing tests were ported into `test/rv-*.test.ts`
with their assertions unchanged, except where the chosen fix is to fail loudly instead (R10a/b, M1, M2, M5,
M6: inverted to assert the fix) and R8 (a spec narrowing, pinned by a new test).

### 17.1 Applied

| finding | change | tests |
|---|---|---|
| R1 (blocker) an adopted resource was closed under an older version's in-flight call | Liveness moved from the fragment to the value. An adopted value is shared by every fragment that adopted it and closed by the last one released. This removed the `adopted`/`handedOff` flags and the ownership transfer at commit. | R1a, R1b, R11b, R11d, X14, X14b |
| R2 calls saw the uncommitted order of a staging batch | `rank()` reads the installed declarations only. `validate()` returns the prospective order, used only to sort the batch's setups. | R2a, R2b |
| R3 a failed batch upgrade left new or re-enabled members half-applied | `use()` writes the other members' records only after the upgrades commit. | R3a, R3b |
| R4 `remove()` then `use()` did not wait for the old generation | Retirements are tracked by plugin name (`draining`), not on the record that `remove()` deletes. | R4 |
| R7 the G15 wait inside the queue stalled the whole queue (for `disposeTimeoutMs`, with a spurious TIMEOUT) behind a dispose that requests lifecycle work | `use()`/`enable()` wait for the retirements of names that are not live before taking their place in the queue. The inner wait stays for a retirement that begins after that (§15.1 item 17). | R7, X16 |
| R7 follow-up (found while fixing it): the pre-queue wait would hold a `use()` made after `root.close()` for the drain and dispose timeouts | `use()`/`enable()` after `root.close()` reject with `SCOPE_CLOSED` before any wait. | R12 |
| R5 an upgrade's `setup()` saw neither its own root taps nor its predecessor's | A running `setup()` also sees the static taps of the fragment it is building. | R5, K3 |
| R6 a drained call at a closing scope could call services but not hooks | A closed scope refuses only new work: the host's calls and calls through a context whose call has finished. Calls still draining may nest, for hooks and services alike. | R6a, R6b, R6c |
| R8 G1 overclaimed batch atomicity | Spec narrowed: the upgrades of a batch commit together; other members activate one at a time (G1, §3.5). | R8 |
| R9 ownership moving within one batch was refused to the new owner's `setup()` | Ownership is resolved per viewer: a staging version's code sees the batch's prospective owners, everyone else the committed ones. | R9, X11c |
| R10a/b CommonJS under a reload root was silently stale | The reloader's load hook refuses CommonJS under a root (a loud error naming the file). Third-party code under `node_modules` is outside the reload graph, so CommonJS dependencies still load and keep one instance. | R10a, R10b, R10g |
| R10f nested roots re-instantiated a module outside the inner root | The query carries the issuing root's id, and only that root applies. | R10f |
| M-F2 the LOC headline and gate depended on formatting | The gate counts TypeScript-printer lines; both counts are reported (§14.1). | K13 |
| M-F3 `use()` resolved while a plugin ended inactive, reporting nothing | `use()` and `enable()` resolve to each named plugin's `PluginStatus`, with the reason. | M2, C4 |
| M-F4 a host hook could also be tapped through `taps` (loosely typed) | `INVALID`: host hooks are tapped by key. The now-dead host-kind check in `addTaps` was deleted. | M1, X10d |
| M-F5 the spec said the loose `tap()` ctx was a TypeScript limit | Text corrected (§4.4, §15.1 item 1); adopting the strict callback form is Q6. | – |
| M-F6 `ctx.plugin` and `ctx.scope` had no scenario | Removed. `ctx.data` stays, with a named scenario: a root-level handler reading the build's data and its `resolve` operation. | N-F4 |
| M-F7 silent answers for programmer errors | `keys()` of an unkeyed hook and `ctx.data()` of an undeclared kind are `INVALID`. `unresolved` also lists `conflicts` and `optional` plugin names. | M5, M6 |
| M-F8 Q1 overstated the cost of a fix | Q1 now states the `scopes`-field option and the evolvability cost, plus an interim rule. | – |
| M-F10 surface inflation | The static `provide()` binding is documented as shorthand (§4.1). The export count is reported with the few types an author writes (§14.2). | – |
| M-F11 the K12 regex missed `turnId`, `onTurnStart`, `turns` | `(?<!re)turn`; the one comment that said "turns" says "becomes". | K12 |
| M-F1 host capabilities only via a bridge plugin (partly) | Documented as the pattern, with a named, versioned host-capability plugin (§3.8). The kernel mechanism was not built (see 17.2 and Q8). | M8 |
| N-F1 common type mistakes read "parameter of type never" | `ctx.call`/`ctx.use` constraints include `NotInPublishes`/`NotInDeps`, so tsc names the missing declaration; keyed taps are typed as `KeyedTaps`. A "reading type errors" table is in §4.4. | T5, T2, P-judge |
| N-F2 a state-shape change crashed at runtime | §4.6 "Changing a resource's shape": the union type and the three choices. | N-F2 |
| N-F4 plugins cannot drive the host pipeline, and the spec did not say so | §3.8 states it and gives the scope-bound operation pattern; the toy bundler host now offers `resolve` in its build data. Relaxing K2 is Q7. | N-F4 |
| N-F5 the multi-instance pattern was undocumented | §4.7 recipe. | – |
| N-F6 policy composition across a published hook was undocumented | §5 "Policies across a published hook". The strict `tap()` ctx is Q6. | – |
| N-F7 an optional service captured in `setup()` stays undefined | §4.5 says to call `ctx.use` per call for optional services. | – |
| N-F8 `ctx.resource` needs an annotation; its signature is overloaded | §4.6 shows both overloads and says to annotate `previous` (`NoInfer` was tried and does not help). | – |
| N-F9 keyed-hook errors and `args_2` in hovers | The handler's last parameter is named `ctx`; keyed taps are `KeyedTaps`. | T5 |
| N-F11 non-JSON `config` was accepted and broke I1 | `config` must be plain JSON (`INVALID` otherwise); display-only is documented. | N-F11 |
| N-F12 no nameable plugin type | `PluginOf<typeof host>`. | T4 |
| N-F13 spec gaps | The bundler host contract (§2), `sections` defined, the greeter's resource shown, handles for `open`/`data`, id naming (§3.2), `tap(hostHook)` now rejected, `disable()` closes resources (§3.5). | – |
| N-F14 the concept count was optimistic | §14.3 recounted: about 11. | – |

### 17.2 Rejected, with the reason

| finding | why not |
|---|---|
| M-F1 host-provided services (`createKernel(host, { provides })`) | No failure scenario reaches the plugin form: it is named and versioned like the host, visible in `explain()`, replaceable, and dependents may require a range of it. The mechanism would add a special owner to service lookup, activation gating, conflict validation and `explain()`. Asked as Q8. |
| M-F9 merge fragment `dispose(reason)` into resource `close` | Both stay, each with a named scenario. `dispose` is zero-ceremony cleanup for things with nothing to hand off (a listener, a timer). `reason` lets cleanup tell a plugin being switched off from an upgrade or a scope end, for example installing a fallback only on `'disable'` (the R7 scenario). It also makes the disposal path observable, and the reload tests pin §8.2 through it. |
| N-F2 type `previous` as `unknown` | Sound, but it forces a cast or an `instanceof` in every handoff, and `instanceof` is false across a module reload, so reloaded values would be silently declined. The recipe (§4.6) covers shape changes. |
| N-F3 `use(p, { replace: true })` for rollbacks | A user-visible API choice between three options, each with a cost (Q5). The review's facts are recorded in Q5 and §8.6. |
| N-F7 a facade for optional services | It would falsify the `T \| undefined` type and turn availability checks into exceptions. Documented instead. |
| N-F10 type a fragment's `provides` against the plugin's tokens | It needs a fifth generic on the plugin type for a mistake that already fails at activation with an exact message (§15.1 item 15). |
| M-F10 move `Hook.options` off the public type | Cosmetic: it is read-only and only `with()` sets it. |
| M-F5 / N-F6 adopt `taps: (tap) => [...]` now | A trade-off between two of the operator's stated preferences (Rollup's plain objects and K3's typing parity). Asked as Q6. (Later adopted, with the array form removed: §17.5.) |
| R8 commit fresh installs together with upgrades | Installs activate as their dependencies become live, and a dependent's `setup()` may use a dependency's service, so installs cannot all stage together without staging generations seeing each other. The claim was narrowed instead. |

### 17.3 Mechanism changes, in net

- **Removed:** `Res.adopted`, `Res.handedOff` and the ownership transfer at commit; `Rec.retiring`; the
  host-kind check in `addTaps`; `ctx.plugin`, `ctx.scope`; the rank side effect in `use()`.
- **Added:** a holder count on each resource value (`Cell`); `draining` by name; the pre-queue wait in
  `exclusive()`; a per-viewer owner lookup; the building fragment's own taps in `tapsFor`; the in-flight
  check for calls on a closing scope; `PluginStatus`; four `INVALID` checks (`keys()` of an unkeyed hook,
  `ctx.data()` of an undeclared kind, a host hook in `taps`, non-JSON `config`); the reloader's load
  hook and root-id decoding; the author types
  `PluginOf`, `KeyedTaps`, `NotInPublishes`, `NotInDeps`.
- **Size:** +38 normalized lines (1609 → 1647); +22 raw (1134 → 1156).

### 17.4 Fable review fixes (issue 09)

(Version ranges, and with them `satisfies`, went in feishu-cc's M3, §18.1; the `semver` dependency went too, §18.5.)

The Fable review and its verification (`fable-review/verification.md`) found three defects. Each was
first pinned by a test that failed, in `test/rv-fable.test.ts`: V2 and V3 are the verification's probes
`v2-service-abort-retire-hang.ts` and `v3-versions.ts`, and W1 is the deepening walk's candidate 1
(`probes/visibility-walks.ts`). No mechanism was added.

| finding | change | tests |
|---|---|---|
| V1/V2 the drain was unbounded: a handler whose call had already been aborted could start a service call. Its signal was already aborted and never fired again, so a slow provider pinned the old fragment, `settled()` never resolved and `enable()` waited forever (G2, G9, G15) | The service path runs the hook path's pre-invocation check: a method call under an aborted call throws that call's `TIMEOUT` or `ABORTED` and runs no provider code. The duplicated `STALE` and `SCOPE_CLOSED` checks of the two paths were not merged: their messages differ, and issue 08 takes the deepening walk's candidate 2 (one frame for both paths) only as far as this fix needs. | V2 |
| W1 inside one `setup()`, `ctx.keys` answered for the live predecessor (and `[]` on first activation) while `ctx.call` reached the new version's own taps (§8.2) | `keys()` receives the caller and walks the same taps as the call (`tapsFor`, which passes the caller to `visible()`). `Scope.keys` and `explain()` keep the host's view. A side effect: a tap made against another kind of the hook, which no call runs, is no longer listed. `ctx.use` of a service that the fragment still being built binds statically is still `undefined` in its own `setup()` (the walk's third probe line); the issue did not include it. | W1 |
| V3 (and the benchmark verdict's p1) versions were not npm semver: `^0.2.0` accepted 0.3.0, `^0.0.3` accepted 0.0.4, prereleases compared equal to their release, `1.x`, `1` and `>=1 <2` were refused, and a range the kernel could not read was reported as a version mismatch | `order.ts` delegates to npm's `semver` package (the first runtime dependency; @types/semver for the types): `compare` for the downgrade check, `satisfies` with npm's defaults for `deps` ranges. A partial version is coerced (`'1'` is 1.0.0), so existing plugins keep working, and one `semver` cannot read is `INVALID`. A range `semver` cannot read is `INVALID` at `use()`, with "unsupported version range" in the message. Consequences: `use(p@1.0.0-rc.1)` over `p@1.0.0` is now a `CONFLICT` (a downgrade), and a dependent of a 0.x plugin degrades when that plugin takes a breaking minor bump (since §17.6, that upgrade is refused while the dependent runs). | V3 |

The tests had a hard-coded macOS path to `tsc` (`test/types.test.ts`, `test/mechanisms.test.ts`),
so on Linux 7 tests failed before any change. They now use this package's own TypeScript
(`node_modules/.bin/tsc` and `require('typescript')`). The counts: 142/149 before that, 149/149 after
it, 152/152 with the three new tests. The reviewer suite (`reviews/hot-reload-tests/`) has the same
result before and after: 22 of 26 pass, and the 4 that fail (R8a, R8b, R10a, R10b) are the ones §17.1
answers with a narrowed claim or a loud error.

- **Removed:** the hand-written version parser and range matcher in `order.ts`; the separate scope
  walk in `keys()`.
- **Added:** one pre-invocation abort check in the service path; the caller argument of `keys()`; two
  `INVALID` checks (a version, a dependency range); the `semver` dependency.
- **Size:** −11 normalized lines (1647 → 1636); −8 raw (1156 → 1148).

### 17.5 Typed taps on published hooks (issue 18)

Q6 had kept the plain array, `taps: [tap(h, fn)]`, whose free `tap()` could not see the plugin's
declarations, so a handler there got the loose `Ctx`. The architecture review of 2026-09-27 (item 4)
showed the failure: a tap that used a service it had not declared passed `tsc` and CI, and failed on
first use in production. Plugin-published hooks are also the path a plugin-first host uses most. The
operator ruled 「按照你的推荐来就行」 for the recommendation: the callback form only.

| change | detail | tests |
|---|---|---|
| `taps` is only a callback, `(tap) => TapSpec[]`, on the plugin object and on fragments | `api.ts`: the type `TapFn<C>`, and both `taps` fields take `(tap: TapFn<C>) => readonly TapSpec[]`, so `tap` carries the plugin's strict `ctx`. `runtime.ts` (`absorb()`): a non-function `taps` is `INVALID` with "'taps' is a callback: taps: (tap) => [tap(hook, handler)]"; the callback is called with the kernel's `tap` and its result is checked as before. | T6, Q6a |
| no free `tap` | Removed from `index.ts`. It stays inside `api.ts` only as the value the kernel passes to callbacks. | T2, P11 (moved inside a callback) |
| the callback may run more than once | It is not cached: validation calls it (the result is discarded) and so does each build. Measured: twice per `use()`, once per re-enable; a fragment's callback once per build. Hence §4.2's rule that it must be pure. Caching per generation was not needed for any test and would add state. (Since feishu-cc's M3 the plugin object's callback runs once per `use()`, §18.11.) | Q6b |

Written test-first. On the kernel before the change, `test/types/t6-strict-taps.ts` failed with its 7
`@ts-expect-error` directives unused (TS2578: the undeclared `ctx.use` and the unowned `ctx.call` in a
plugin-level tap, a `setup()` fragment's tap and a scope fragment's tap, and the array form), and Q6a/Q6b
failed at runtime; after it, all pass.

Migration, syntax only (`taps: [tap(` → `taps: (tap) => [tap(`, and `tap` dropped from imports): 37 sites
in `final/` (hosts, `test/author`, tests, type probes, bench; the ticket's 36 plus `rv-fable`; one is M1's
test title), plus the free `tap(...)` calls of T2 and P11, which moved into a callback; 2 in the
architecture review's probes (`p4-loose-ctx.ts`, `p4b-expect.ts`) and 4 in the reviewer suite
(`reviews/hot-reload-tests/`, which imported `tap` and would otherwise not load). Where a plugin object was
built through an untyped helper (`P(name, extra)` in K8 and K3), the callback moved into the literal
(`{ ...P(name), taps }`) so that it is contextually typed. P6-runtime keeps its runtime assertions; its
two mistakes are now also marked `@ts-expect-error`. `fable-review/probes/`, `design-panel-p1-p6/`,
`reviews/newcomer/` and `reviews/minimalism-probes/` are historical evidence and still show the array form.

Counts: 152/152 before, 155/155 after (T6, Q6a, Q6b). `tsc -p tsconfig.json` is clean. The reviewer suite
is unchanged: 22 of 26, the same 4 failing (R8a, R8b, R10a, R10b).

- **Removed:** the array form of `taps`; `tap` from the public exports (48 → 47 names).
- **Added:** the `TapFn<C>` type (inside `api.ts`; not a public export, so the 39 exported types are
  unchanged); one `INVALID` check (a `taps` that is not a function); a `taps` callback in T4, so a plugin
  that taps a published hook is shown to still fit `PluginOf<typeof host>`.
- **Size:** +4 normalized lines (1636 → 1640); +3 raw (1148 → 1151).

### 17.6 Contract stability (issues 15 and 19)

(L0-1 and L0-2 went with version ranges in feishu-cc's M3, §18.1, and L0-3 with the cross-copy brand, §18.4.)

Issue 15 decided the public contract rules; its rows 7 and 13 needed three kernel changes, which issue 19
made. Failure that drove L0-1: feishu is hot-upgraded to 3.0 while relay declares `feishu@^2`. Before
this change relay was only marked `degraded`, and its tap on a feishu hook kept being called, now with
3.x payloads. L0-2: a range in `optional` was parsed and syntax-checked, then never compared. L0-3: relay
installed with its own copy of the kernel package tests `e instanceof KernelError` on an error the host's
copy threw; the test was always false.

| id | change | tests |
|---|---|---|
| L0-1 | `validate()` (so `use()` and `enable()`): one more check over the prospective set. D ranges over the plugins running before the operation plus the batch members (new objects); every string entry of D's `deps` and `optional` with a range must match the version of that plugin if it is enabled afterwards. Otherwise `CONFLICT`, nothing changes, and the message is `P@v would break D (D needs P@range)` (§8.6). | L0-1a–e |
| L0-2 | `unmet()`: an `optional` plugin name with a range, whose plugin is installed and enabled at a version outside it, is unmet: the plugin stays `inactive` with "needs lib@^1 (optional), found 2.0.0". Absent or disabled is ignored, as before. | L0-2 |
| L0-3 | `KernelError` gets a non-enumerable registry-symbol brand, set in the constructor, and `static [Symbol.hasInstance]` checks it. The symbol is not exported (§14.2 unchanged). `toJSON()`, `Object.keys()` and the class's type are unchanged; no type-level brand was added, since a `unique symbol` in the type would make two copies' `KernelError` types incompatible. | L0-3 |

Written test-first, in `test/rv-contract.test.ts`. L0-1a was first written to assert the defect and
passed on the old kernel. Inverted to assert the fix, it failed with that behaviour in the diff:
`upgrade: 'resolved'`, `feishu: '3.0.0'`, `relay: 'degraded: needs feishu@^2, found 3.0.0'`, and a
second received payload of `{ blocks: ['hi'] }`. L0-1b, L0-1e, L0-2 (`'active'`) and L0-3 (`false !== true`
on the cross-copy `instanceof`) also failed on the old kernel. L0-1c and L0-1d passed on it: they pin
what the fix must still allow (a batch that moves both sides; disabling the dependent first).

Consequences, intended:

- A range in `optional` holds back the publisher's upgrades, like an npm optional peer dependency. To
  avoid that, write no range.
- The check does not look at order of arrival. Used one by one, a dependent that arrives first is
  `inactive` ("missing plugin"), and it stays `inactive` with the version reason when a mismatching
  version arrives later. A dependent used in the same batch as a mismatching plugin, or while that
  plugin is enabled, is refused.
- One existing assertion changed: V3 (`rv-fable.test.ts`). A breaking 0.x bump of `lib` or `tiny`
  under the running `app` is now refused (it degraded `app` before), and `r1`/`r2` are used before `pre`
  rather than after it, so that the prerelease reasons are still observed as `inactive`. Its `rejected`
  list gains `lib` and `tiny`.

Counts: 155/155 before, 162/162 after (7 new tests). `tsc -p tsconfig.json` is clean. The reviewer
suite is unchanged: 22 of 26, the same 4 failing (R8a, R8b, R10a, R10b). The architecture review's
probes (`architecture-review-0927/probes/`, p1–p7c) print the same output, with millisecond figures
masked. The L1 prototype (`l1-skeleton/`) passed 41/41 against this change without edits; after ticket 19's L1 part it passes 43/43.

- **Removed:** nothing.
- **Added:** one range check in `validate()`; one loop over `optional` in `unmet()`; the `KernelError`
  brand and its `Symbol.hasInstance`.
- **Size:** +17 normalized lines (1640 → 1657); +14 raw (1151 → 1165).

### 17.7 Moving into the package (implementation ticket 02)

- Behavior is unchanged, with one exception the package review found (below): the design and the
  guarantees are as §1–§10 describe.
- The source moved from the prototype's `kernel/` to `src/`. The toy hosts moved to `test/hosts/`, and
  the benches that tests run moved to `test/bench/`; they are test fixtures and are not published. The
  package publishes built JavaScript in `dist/`. `bench/http-scale.ts` was not carried over: no test
  runs it, and a test pins its finding, X4h.
- `createModuleReloader`, `ModuleReloader`, `module-reload.ts` and `bench/reload-memory.ts` were removed,
  with the tests H7 and R10a–g. Nothing called the reloader, and the host never references it: the L1
  host loads each plugin version from its own directory by its real path (§3.7, §11). Exports went from
  47 to 45 names, and the size from 1657 to 1605 normalized lines (§14).
- The K13 size cap was dropped. With about 100 lines of headroom it lets a new 20-line mechanism through
  and stops only a legitimate fix. A ticket that names a failure keeps mechanisms out (§14.1).
- R8a and R8b from the review suite run as `todo` in `test/known-by-design.test.ts`, so the choice stays
  visible. R10a and R10b were dropped with the reloader.
- The downstream example plugin of §8.6 and §17.6 is now named `relay`, as in `test/rv-contract.test.ts`. (Both
  went in feishu-cc's M3: the example with version ranges, §18.1, and the test with the `KernelError` brand, §18.4.)
- Q1–Q4 and Q7 are answered in §15.2, with no change in behavior.
- The tests import the kernel by package name, `@excitedjs/dreamux-kernel`, resolved to `src/` through the
  `dreamux-source` condition. `test/tarball.test.ts` checks the packed `dist/`.
- The package review: an agent that did not write or move the code read only this spec and `src/`, and
  wrote mutants for every guarantee, error code and review fix (`mutations.mjs`). The first run killed 231
  of 330. The survivors were closed with tests (`test/defaults.test.ts` and the five files after it in
  §16); the ones that change nothing observable, or nothing the spec fixes, are listed with a reason in
  `survivors.json`. Final run: 330 mutants, 320 killed; the 10 survivors are all listed.
- One defect, fixed test first: a published hook listed in `deps` passed validation, and the plugin then
  stayed `inactive` for good with a false reason ("missing provider for service …"). It is now
  `INVALID` at `use()` (§4.1), as the validator's own message already said. It was loud nowhere before, so
  nothing that worked can break; no plugin in the host or the fake plugin sets lists a hook in `deps`.
- Spec sentences corrected to match the code: `previous` in a scope opened during an upgrade (§4.6), a late
  value that is `previous` is not closed (§4.6 misuse table), `enable()` clears a failure (§3.5), chained
  `.with()` options (§3.2).

---

## 18. feishu-cc M3: removals and fixes

From M2 on, this kernel is maintained in feishu-cc (`PROVENANCE.md`). Its milestone M3 removes what
feishu-cc cannot use, closes the test gaps of the UB review and deletes the dead code it found
(feishu-cc's `docs/research/kernel-ub-review.md`, §3, §2.6 and §2.5). feishu-cc's plugins live in one
package, at one version, with one copy of the kernel per process; the operator chose the removals on
2026-12-05. Each removal is one commit; §17 above is the prototype's history and is left as written,
with a pointer here.

### 18.1 Version ranges in `deps` and `optional`

- **Removed:** `parseDep`, `satisfies` and `isRange` (`order.ts`); the range syntax check and the L0-1
  range check in `validate()`; the range comparisons in `unmet()` (`deps` and L0-2's `optional`). A
  plugin name in `deps` or `optional` is now matched as written.
- **Why:** every feishu-cc plugin ships in the same package at the same version, so a range is always met.
- **What an author sees:** `deps: ['html@^1']` now names a plugin called `html@^1`, which stays missing
  (`inactive: missing plugin html@^1`). Write `deps: ['html']`.
- **Tests:** deleted L0-1a–e and L0-2 (`rv-contract`), L0-2-optional-live-only and V3-includePrerelease
  (`order-and-blame`); changed the scoped-name test (`order-and-blame`, now without a range), V3
  (`rv-fable`, versions only), K8 dynamic (`mechanisms`, without the `pinned` plugin), M6 and M8
  (`rv-surface`), X10b (`x-failloud-owner`) and T3 (`types/t3-services.ts`), whose dependencies no longer
  carry a range.
- **Catalog:** 16 mutants on the removed code deleted; `O-dep-edge-reversed`, `U-dep-not-live` and
  `M6-optional-not-unresolved` rewritten to the new text.

### 18.2 `conflicts`

- **Removed:** the `conflicts` plugin field (type, reserved name, the check in `validate()`, and its names
  in `explain().plugins[].unresolved`). `conflicts` is now an unknown key, `INVALID` at `use()`, and a host
  may name a member `conflicts`.
- **Also removed, as dead code:** `validate()`'s `enabling` argument and its set of enabled plugins, and
  the `validate()` call in `enable()`. With ranges (§18.1) and `conflicts` gone, nothing `validate()` checks
  depends on which plugins are enabled, and the installed set it re-checked at `enable()` was already
  checked by each `use()` that built it, so that call could no longer refuse anything. That held except
  in one state: a mixed batch could leave a cycle in the installed set (the old §15.1 item 18), and there
  the removed call would have refused `enable()`, where without it a failed `enable()` left the plugin
  enabled for the next operation to activate (the review of §18.1 to §18.8, its finding 2). Mixed batches
  are refused since §18.10, so that state cannot be reached and the reason stands.
- **Why:** feishu-cc needs no plugin to exclude another. Its two sources for a listening group must be able
  to run together and fall back on each other, which is what a published `first` hook gives.
- **Tests:** deleted LC-conflicts-disabled-counts (`order-and-blame`); changed K8 static (`mechanisms`: a
  `conflicts` field is now an unknown key), M6 (`rv-surface`: the unresolved name comes from `after`) and the
  reserved field names (`validation`).
- **Catalog:** deleted `E-CONFLICT-conflicts-ignored`, `LC-conflicts-disabled-counts`,
  `M6-conflicts-not-unresolved`, and `L0-1-enable-unchecked` (the deleted `enable()` check).

### 18.3 Refusing a lower version

- **Removed:** `compareVersions` (`order.ts`) and the `CONFLICT` for a `use()` whose version is lower than
  the installed one (`validate()`). A same-name `use()` is now a replacement whatever the version; rolling
  back is an ordinary staged upgrade that offers resources as `previous` (Q5 is moot).
- **Why:** the refusal guarded against a third-party plugin reusing a name. feishu-cc has no third-party
  plugins, and its host (built in feishu-cc's M4) will check that a plugin's name equals its directory's
  name, so a name cannot be reused by accident. Until then nothing checks it.
- **Tests:** deleted X10c (`x-failloud-owner`: an unrelated plugin reusing a name was refused); changed
  K8 (`mechanisms`: a lower version now replaces, `rejected` stays empty) and V3 (`rv-fable`: no prerelease
  comparison is left). R4's comments no longer call `remove()` then `use()` the downgrade path.
- **Catalog:** deleted `O-compare-reversed`, `V3-compare-ignores-prerelease`, `X10c-downgrade-allowed`,
  `X10c-equal-version-refused`.

### 18.4 `KernelError` across two copies of the kernel

- **Removed:** the registry-symbol brand (`Symbol.for('l0-kernel/KernelError')`), the
  `static [Symbol.hasInstance]` that checked it, and the constructor line that set it (`api.ts`).
  `instanceof KernelError` is the class's own check again. `toJSON()` stays: it is how a host logs an error.
- **Why:** it only matters when one process loads two copies of the kernel (a plugin bringing its own);
  feishu-cc loads one.
- **Tests:** deleted L0-3 (`rv-contract`, which then held no test and was deleted) and L0-3-brand-key-renamed
  (`defaults`). L0-3 was the only test of `toJSON()`, so its serialization assertion moved to a new test,
  E-toJSON-no-culprit (`x-errors`), on an error the kernel raises.
- **Catalog:** deleted `L0-3-local-symbol`, `L0-3-brand-key-renamed`, `L0-3-hasInstance-by-prototype`.
- **Measured code:** the six unmeasured sites of `[Symbol.hasInstance]` (a method crapper cannot score)
  are gone with it.

### 18.5 The `semver` dependency

- **Removed:** `readVersion` and the `semver` import (`order.ts`), and `semver` and `@types/semver` from
  `package.json`. The kernel has no runtime dependency. With ranges (§18.1) and the lower-version refusal
  (§18.3) gone, `semver` only validated the version string; a version is now any non-empty string, shown in
  `explain()` and `PluginStatus` as written.
- **Why:** nothing in the kernel compares versions any more, and a dependency is a cost: an install, a
  supply-chain entry and a packaging failure mode (a dependency hoisted by the workspace but missing from the
  tarball).
- **What an author sees:** `version: 'dev'` is accepted; `version: ''` is `INVALID`
  ("plugin p needs a version: a non-empty string").
- **Tests:** V3 (`rv-fable`) now pins that a free-form version is accepted as written and an empty or
  non-string one is `INVALID`. The tarball test no longer names semver as a failure mode.
- **Catalog:** deleted `V3-no-coerce`, `V3-coerce-drops-prerelease`, `V3-unreadable-version-accepted` and
  `P-semver-devDependency`; `V3-version-unchecked` rewritten (an empty version accepted).

### 18.6 The `config` field

- **Removed:** the `config` plugin field (type, reserved name), its plain-JSON check in `validate()` (and
  `isJSON`), and `explain().plugins[].config`. `config` is now an unknown key, `INVALID` at `use()`.
- **Why:** it was display-only: handlers already read their options from the factory's closure, and
  reconfiguring is still `use(factory(newOptions))`. Configuration belongs to the host, which can show it
  itself (feishu-cc's `/feishu status`).
- **Tests:** deleted NF11-NaN-config (`validation`); N-F11 (`rv-surface`) now pins that `config` is an
  unknown key and that an option kept in the closure works; removed `config` from 13 fixtures and tests
  (`author/feed.ts`, `author/weather.ts`, `author/minify.ts`, the chat host's `greeter` and `memory-kv`, the
  bundler host's `banner`, `virtual-module` and `inject-analytics`, X14b, R1's `feed`, T4, and the
  assertions on `explain().plugins[].config` in I1 and H8, which keeps asserting the reconfigured behaviour);
  the reserved field list in `validation` drops it.
- **Catalog:** deleted `NF11-config-unchecked`, `NF11-class-instance-config`, `NF11-NaN-config`,
  `X-config-hidden`; `A-reserved-dispose-dropped` rewritten to the new field list.

### 18.7 Test gaps closed

The UB review's mutator run left 21 survivors it classified as real test gaps (its §2.6). They were entered
in `quality/mutation-baseline.json` with `class: "gap"`; each left the baseline when its test killed it, and
the class went with the last of them. Each now has a test that passes on the code and fails on that mutant.
The same tests also killed one survivor labelled `dead`, the `seq` key of `byKey`, which §18.9 later
removed with the order it produced.
This was confirmed one by one: each of the 21 baseline entries was written into a copy of the source, taken
from the baseline's own file, function, line and position, and the new tests were run against it.

| code | gaps | what the test pins | file |
|---|---:|---|---|
| `computeOrder` | 1 | a loop with a chain of two dependents downstream, which takes two rounds of pruning, is `CYCLE` naming the loop | `order-and-blame` |
| `Runtime.build` | 1 | a setup that times out and then settles with nothing reports the timeout and nothing else | `fragments-calls` |
| `Runtime.close` | 1 | a plugin whose first activation runs while the root closes ends `disabled`, and its `use()` resolves with that state; since §18.12 also with the reason `kernel closed`, and nothing reported | `scopes-staging` |
| `Runtime` constructor | 3 | `setupTimeoutMs`, `drainTimeoutMs` and `disposeTimeoutMs` of 0 are honoured | `defaults` |
| `Runtime.explain` | 12 | `services[].boundAt`; fragments in rank order; `inflight[].ms`; `taps` sorted by hook, group, rank and depth, with ties in scope tree order (§18.9); fragments that only bind a service, only hold a resource or only have `dispose()` are shown | `introspection` |
| `Runtime.facade` | 1 | `UNDECLARED` also when the plugin declared another service | `fragments-calls` |
| `Runtime.swap` | 1 | a room closed while an upgrade stages elsewhere never runs the new version's handler | `scopes-staging` |
| `Runtime.use` | 1 | a batch upgrade listed against the dependency order still runs the dependency's setup first | `lifecycle` |

One of the 12 was first pinned as built: the last key of the `explain().taps` sort was a tap's index
within its fragment (`seq`), which interleaved the taps of two fragments of one plugin at the same depth
(keys `x, y` in one room and `z` in a sibling room were listed `x, z, y`; the review's §2.11 lists it as a
quirk). That key is gone and the test asserts the contract, tree order (§18.9).

Branches the review found unreached (its §2.6, last item) are now run by a test each. Measured from the
branch data of the coverage report, the uncovered branches of `src/` went from 18 to 15, and the one
function no test called is called:

- a `use()` queued when the root closes is `SCOPE_CLOSED` (`lifecycle`);
- closing a scope that is already closing disposes its fragments once (`scopes-staging`). Removing the
  guard changed nothing a test could see, since a second close found nothing left to retire; since §18.12
  the second close would make the illegal move closing → closing, and the test fails;
- a resource that arrives after its build was abandoned is closed, and a close that throws is reported
  under phase `'dispose'` (`fragments-calls`; the callback was the exemption in
  `quality/coverage-baseline.json`, which is gone);
- a thrown string is wrapped with its text in the message and kept as the cause (`x-errors`);
- a tap object without `order` is in the normal group (`fragments-calls`; only `tsc` caught this before).

Found while writing them, and fixed by the state model (§18.12):

- after `root.close()`, the reason `kernel closed` was lost by every plugin, not only by one whose first
  activation was running: `evaluate()` ran on after the close, and any later evaluation (a `disable()`,
  which a closed kernel still takes) rewrote every record. The abandoned activation was also reported to
  `onError` as `ACTIVATION_FAILED`;
- when a timed-out setup later rejected, that rejection was reported to `onError` under phase `'dispose'`.

### 18.8 Dead code and dead fields

- **Removed:**
  - `Gen.n` and `Rec.gens`, a generation counter that was written and never read;
  - the `attached = false` that `close()` wrote on every closing scope (not in the review's §2.5: its
    classification of the mutation survivors calls the write dead). `attached` is read in one place,
    when a build starts. A build starts either from a swap, which skips a closing scope in the same tick,
    or from `open()`, for the scope it is opening: that scope is not attached yet, and `close()` cannot
    reach it before it is;
  - the optional chain and the empty fallback in `soft()`. It runs only for a live plugin, so it now takes
    the live generation and reads that generation's declarations and fragments.
- **Removed earlier:** two more items of the review's §2.5, `satisfies()`'s `?? version` and
  `validate()`'s `next.get(p)?.`, went with version ranges (§18.1).
- **Catalog:** no mutant added or deleted. `G6-cascade-teardown`, `X10a-soft-problems-ignored`,
  `H3-lost-dep-not-degraded` and the replacement of `R3-install-before-upgrade` follow the new text.
- **Not removed, though the UB review calls them dead or unreached** (its §2.5; for `ensure()`, its
  check of the build path):
  - the cycle branch of `rank()`. It was not dead: a batch that upgraded a live plugin and re-declared
    one that was not live reached it, and what followed was a defect (the old §15.1, item 18). The kernel
    now refuses such batches, and the branch went with the defect (§18.10);
  - the `seq` key of `byKey` (`order.ts`). It was not dead either: it decided the order of
    `explain().hooks[].keys` across sibling scopes. It was removed later, with the order it produced
    (§18.9);
  - the guards of `take()`, `release()` and `visible()` for a fragment in the wrong state. No test takes
    them (branch data). They became the preconditions of the state model's moves, which throw instead of
    returning, and `visible()`'s went, since every fragment on the books was built (§18.12). It came back as
    a real check when fragments went on the books while they build (§18.13);
  - the early returns of `ensure()` and the optional chain of `holdBuilds()`. Both went when fragments
    went on the books while they build (§18.13), `holdBuilds()` entirely and `ensure()`'s with the map of
    builds in progress they read. `ensure()` has a guard again, for a scope that began closing or a
    generation that ended while one `open()` built another plugin's fragment; a test reaches each half;
  - the "provider has no method" check of a service call. Deleting it changes an error code (`INVALID`
    becomes `HANDLER`), so it is a contract change of its own. feishu-cc's ticket 20 deleted it: the check at
    activation stays, and a method removed afterwards fails as the provider's `HANDLER` (§18.17), as does a method
    the consumer's token names and the provider's does not (X13-contract-skew, feishu-cc's ticket 56).
- **Branches:** 14 branches of `src/` are uncovered after this unit (15 before it); 9 of them are the
  ones kept above.
- **Two labels in `quality/mutation-baseline.json` are wrong**, and a rewrite of the baseline keeps a
  label as it finds it. Both entries say class `dead`:
  - `Runtime.rank`, `0 -> 1`: the cycle branch, which is reachable (above);
  - `Runtime.use`, `0 -> 1`: the initial `rank: 0` of a new record, which the review classed
    `equivalent` (the next ranking overwrites it before anything reads it). Its line also held
    `gens: 0`, class `dead`; when that went, the rewrite paired the one survivor left with the first
    of the two old entries.

### 18.9 The order of `explain()`'s taps

The independent review of §18.1 to §18.8 (2026-12-07, its finding 3) measured that the `seq` key, a tap's
index within its fragment, had one observable effect: the interleaving of §18.7, which the UB review had
listed as a quirk. The contract is now tree order (§10), and the key is gone.

- **Before:** `byKey` (`order.ts`) and the sort of `explain().taps` ended in `seq`. One plugin with the keys
  `x, y` in one room and `z` in a sibling room was listed `x, z, y`, in `taps` and in `hooks[].keys`.
- **After:** both sorts end at scope depth. Ties keep the order the taps were collected in: scope tree
  order, and declaration order within a fragment. The same plugin is listed `x, y, z`. The order of a call
  is unchanged: its taps that tie on group, rank and depth come from one fragment (§7).
- **Code:** `order.ts` loses the key and `Ordered.seq`; `runtime.ts` loses the key in `explain()` and the
  field in `addTaps()`.
- **Tests:** the test that pinned the interleaving is renamed and asserts `x, y, z` (`introspection`). No
  other test changed.
- **Catalog:** `O-rank-before-group`, `O-depth-inner-first` and `O-no-rank` follow the new text.
  `O-seq-reversed` is replaced by `O-declaration-reversed`, which keeps a fragment's taps in reverse
  order: there is no key left to reverse.

### 18.10 Refusing a batch that mixes upgrades with installs

The independent review of §18.1 to §18.8 (2026-12-07, its finding 1) asked for this before the state
model's rework, which had been planned for the last unit of M3. A batch that upgraded a live plugin and
gave a plugin that was not live a new object was validated against its final declarations, but its
commit ranked the upgrades against the old declarations of the other members, which `use()` wrote only
afterwards. A cycle in that intermediate set threw `CYCLE` after the switch: `use()` reported a rollback
that had not happened, the old version's fragments were on no book, and every later ranking failed. The
same batch could also move a published hook from the member that was not live to the live one, and the
new version's `setup()` then got `NOT_OWNER` calling it.

- **Now:** `validate()` refuses a batch that names a live plugin and also a name that is not live
  (installed but disabled, inactive or failed, or not installed): `INVALID`, before anything runs,
  naming the first member that is not live, and listed in `explain().rejected`. The test is on
  liveness, not on "upgrade versus install", because the defect came from members that were installed
  but not live. A batch is therefore all upgrades or all installs, and a host makes one call of each.
- **What followed from it:** the installed declarations change only by a whole batch that `validate()`
  checked (`use()` writes the members of a batch of installs, the commit those of a batch of upgrades)
  or by `remove()`, so they never hold a cycle. `rank()` lost its cycle branch, and `computeOrder()`
  returns `{ order, cycle? }`, so that `rank()` reads the order without a branch. `use()` is an
  either/or: a batch of upgrades is swapped, a batch of installs is written, and every plugin is
  evaluated after both. The old §15.1 item 18 is resolved, and §18.2's reason stands.
- **Tests:** R3a and R3b (`rv-hot-reload`) assert the refusal and that nothing changed. R8b
  (`known-by-design`, an expected failure about the same batch's half commit) is deleted, with its entry
  in `quality/gate.json`'s `test.uncounted`. New in `lifecycle`: MB-refused, for a member that is
  disabled, inactive or failed (its old edge to the live plugin by `after` or by `deps`) or not
  installed, checks that nothing changed and that the same members in two calls work, and that the
  adopted resource stays open; MB-refused-hook-move; MB-accepted, for a batch of installs (not installed
  and disabled) and one of upgrades (active and degraded).
- **Catalog:** `R3-install-before-upgrade` (a batch's new members written before its upgrades commit)
  is deleted: a batch of upgrades has no other members, so nothing can observe the order. `E-CYCLE-not-
  validated`, `O-cycle-names-leftover` and the three `LC-reuse-*` follow the new text.

### 18.11 A plugin object read once, into a plugin spec

The UB review's §2.2 (unit U4 of feishu-cc's M3): the kernel kept the plugin object it was given (a frozen
shallow copy, `type Def = AnyPlugin & Record<string, any>`) and read it everywhere, so every reader carried its
own fallbacks (`?? []`, `typeof d === 'string'`, `as any`), `validate()` built a fake fragment to reuse the
fragment reader, and the `taps` callback ran at validation and again at every root build.

- **Now:** `src/spec.ts` reads a plugin object once, when `use()` is called, into a `PluginSpec`: name and
  version; `deps` and `optional` as references (`{ kind: 'plugin' | 'service' | 'hook', id }`, in declaration
  order, so the reasons that list them keep their order); `before`, `after`, `publishes`; the ids of the
  services it provides; the registrations of the plugin object itself (its taps, with the `taps` callback
  already called, and its bindings); `setup`; and its scope handlers by kind. The result is the spec or a
  refusal (name, code, message), which `validate()` reports in batch order inside the queue, so
  `REENTRANT` and a closed kernel still come first. The same module reads a fragment a handler returns.
  The runtime, `computeOrder()` and `explain()` read only specs; the snapshot function, `declaredServices`,
  `absorb()` and `addTaps()` are gone, and `validate()` keeps the checks of the batch as a whole (a name
  twice, a mixed batch, two publishers or providers, a cycle).
- **Messages:** unchanged, word for word. Which of two mistakes in one batch is reported first can differ:
  a member's own mistakes are now found before the batch's (a name twice in the batch), and its
  `publishes` before another member's shape. The spec never ordered them.
- **New refusals at `use()`** (input that TypeScript already rejects; it used to be misread): a `deps`,
  `optional`, `before`, `after` or `publishes` that is not an array (`deps: 'html'` was read letter by
  letter as plugin names); a `before` or `after` entry that is not a string; a `setup` that is not a
  function (it was ignored, and the plugin went active without it).
- **What an author sees otherwise:** the `taps` callback of a plugin object runs once per `use()`, not at
  validation and again at each build (§4.2). Nothing else.
- **Tests:** Q6b now asserts once per `use()` (`mechanisms`). New in `validation`: PS-list-fields,
  PS-order-names, PS-setup-not-fn (the new refusals, failing before the change), and SH-tap-value-shape,
  SH-taps-callback-result, LC-name-not-object and SH-provides-shape, which pin paths no test took before
  (a malformed tap value, a `taps` callback that returns no array or throws, a plugin that is not an
  object, a `provides` that is not an array, a binding whose implementation is not an object).
- **Catalog:** the mutants of the plugin and fragment readers follow the code into `src/spec.ts` (a new
  helper, `sp`), and those of `computeOrder()`, `unmet()`, `soft()`, `facade()`, `use()` and `explain()`
  follow the new text. `SH-static-check-skipped` (the validation-time reading skipped, so a shape mistake
  surfaced at activation instead) and `X11d-no-snapshot` (the kernel reading the live object) are deleted:
  there is one reading, at `use()`, and no reference to the object survives it. `X11d-arrays-not-copied`
  now keeps the author's own `publishes` array in the spec. Three are new, one per new refusal:
  `PS-list-fields-unchecked`, `PS-order-names-unchecked`, `PS-setup-not-fn-ignored`.

### 18.12 The state model

The UB review's §2.3 (unit U5 of feishu-cc's M3): the states of scopes, fragments, generations and plugins
were written from many places (`Object.assign` on a generation in four functions, a plugin's state by
`evaluate()` and by `close()`), two booleans of a scope could say "closed and attached", and retirement
was kept in three books.

- **Now:** `src/state.ts` holds the moves each may make and a plugin's status, as pure functions:
  - a scope is `opening`, `open` or `closing`, one field instead of `closing` and `attached`;
  - a fragment moves building → built or abandoned, built → retired, retired or abandoned → disposed;
  - a generation's `phase` is staging, live, retiring or discarded, and only the two ended phases carry the
    reason they ended; one `endGeneration()` ends a generation for an upgrade, a disable, the kernel's
    close or a rollback;
  - a plugin's status is computed from facts (the kernel closed, enabled, live, why its last activation
    failed, unmet requirements, problems of its taps) whenever it is read (§8.1).

  Every other move throws `kernel bug: …`. The guards that returned quietly on a fragment in the wrong
  state became these preconditions (the suite never reached them, measured by making them throw).
  Retirement is one book of retirements (fragments draining then disposed, or builds still running for an
  ended generation); `settled()`, `explain().retiring` and the wait before a plugin is activated again read
  it. `evaluate()` only activates: in rank order, the first plugin that nothing keeps from activating,
  until there is none, and nothing once the kernel has closed.
- **What an observer sees change:**
  1. After `root.close()` every plugin stays `disabled` with the reason `kernel closed`. A plugin whose
     first activation was running ends the same way, its `use()` resolves with that status, and neither
     `onError` nor `lastError` hears of it. A setup that fails after the close is not reported either (its
     scope is closing). (It still counted in `errors` and `lastError` until §18.14: the close takes the
     build, and a taken build fails nothing.)
  2. While a plugin activates, or is about to, it is `inactive` with the reason `activating` (§8.1).
  3. `degraded` follows the fragments built now (§8.1), and a reason that names another plugin's state
     names its state now, not as of the last evaluation.
  4. A setup that rejects after its timeout is reported under phase `'setup'`, not `'dispose'`; one that
     rejects with the timeout its signal was aborted with is not reported a second time.
- **Kept on purpose:** a new record's `rank: 0`. The next ranking overwrites it before anything reads it
  (the mutation baseline labels it equivalent), and removing it would make every reader of the rank
  handle a missing one.
- **Review finding 2 of the first M3 batch** (`enable()` and `disable()` change the record, then evaluate,
  and evaluation could throw): evaluation does not throw, so there is no failure that could leave a changed
  record behind, and `enable()` needs no check before it changes the record. This held only after the
  closing review of the second batch (§18.14), which found three ways it failed; the grounds, path by path:
  - the rank cannot fail: the installed declarations have no cycle (§18.10), and `computeOrder()` is total;
  - a status is computed without recursion, and a plugin that requires itself is refused at `use()`
    (before: the stack overflowed);
  - a failed activation is recorded on its plugin; only the kernel's own state, never an error's code,
    makes an activation end quietly (before: a setup that threw `SCOPE_CLOSED` was retried forever);
  - every call of `onError` is guarded: what it throws or rejects with goes to `console.error` (before: it
    rejected the operation, cut a rollback short and left unhandled rejections);
  - the waits never reject: a retirement disposes each fragment with every step's failure reported, and the
    wait for a build in progress ends however the build ends.
  The tests are FX1-*, FX2-forged-scope-closed and FX3-onerror-throws (`test/review-fixes-3.test.ts`).
- **Tests:** `test/state.test.ts` tries every pair of states of each machine (the only way to reach the
  throws) and the precedence of a plugin's facts. New behaviour tests, each failing before the change:
  SM-closed-stays-closed, SM-close-then-setup-fails and the rewritten `UB-gap Runtime.close`
  (`scopes-staging`), SM-activating and SM-degraded-follows-fragments (`lifecycle`), SM-late-setup-failure
  and SM-late-setup-honours-abort (`fragments-calls`). The close-twice test now fails if `close()` loses its
  guard.

### 18.13 Fragments on the books while they build

The UB review's §2.1 (unit U6 of feishu-cc's M3), its most important finding: a fragment went on the books
of its scope and generation (`Node.frags`, `Gen.frags`) only when its handler had returned, through
`attach()`. Until then it was a promise in `Gen.pending`, which the operations that end a generation or close
a scope could not see. The fixes before M3 patched around that premise: `attach()` checked whether the
fragment should still be kept, and `holdBuilds()`, called from four places, made `settled()` wait for builds
in progress. One case stayed open: a scope closed while a child of it was opening. The child was not yet its
parent's child (`Node.opening` held only its name), so `close()` did not find it; `settled()` resolved before
the child's fragments were disposed, and they were disposed after their parent's.

- **Now:**
  - an opening scope is its parent's child from the start of `open()`, in the state `opening`; `close()`
    walks it with the rest of the subtree and moves it to `closing` (a new legal move), and its `open()`
    then rejects with `SCOPE_CLOSED`. `Node.opening` is gone; a name is taken by an opening child as by an
    open one;
  - a fragment goes on the books when its build starts. Whatever ends a generation or closes a scope takes
    it, built or not. One taken while it builds keeps building, unaborted (§18.14 aborts it now), and becomes
    retired as soon as it is built; its retirement waits for that, then disposes it (deepest first, as always). One whose
    build fails leaves the books in the same step, and its build disposes it with `'rollback'`, as before;
  - a rollback (`discard()`) disposes the failed version's fragments the same way, so it also waits for a
    fragment that a scope opened during staging is still building. `use()` rejects with `UPGRADE_FAILED`
    once the failed version is gone entirely, child before parent;
  - `Gen.pending`, `holdBuilds()`, `attach()` and the closing branch of `open()` are gone. No build is
    shared: `open()` and `swap()` ask for a fragment only where the generation has none, checked in the
    same synchronous step (a probe that threw on finding one never fired across the suite), and
    `swap()` skips opening scopes, which their `open()` builds. A fragment's `ready` is what its
    `ensure()` and its retirement wait on; `visible()` and the parents-first check skip a fragment
    still being built;
  - the books hold only fragments being built or built: `take()` moves any other through the table, so
    one left there (say, after a failed build) throws as a kernel bug instead of sitting unnoticed;
  - `ensure()` alone decides not to build in a scope that began closing. `swap()` checked it too; that
    copy went when the closing run's mutant of it survived: a scope that begins closing leaves the tree
    in the same step, and a closing root ends the swap at the end of the pass, so the copy only saved
    `ensure()` calls that build nothing.
- **What an observer sees change:**
  1. A scope closed while a child of it opens: the child's fragments are disposed before the scope's own,
     and `settled()` waits for them (before: after, and `settled()` did not wait).
  2. An upgrade that fails while a scope opened during its staging still builds the new version there:
     `use()` rejects once that build ends and its fragment is disposed (before: at once, and the fragment
     was disposed later, after its parent). The wait is bounded by `setupTimeoutMs`.
  3. A host no longer needs to wait for a child scope's `open()` before closing its parent.
  4. Siblings are listed in the order their `open()` began, not the order they finished: in
     `explain().scopes` and in the scope-tree tiebreak of `explain().taps` and of the keys in `explain().hooks[].keys` (§10). The two differ
     only for opens that overlap.
- **Not done here:** the review suggested aborting a build when its fragment is taken. A taken build ran to its
  end instead (bounded by `setupTimeoutMs`): an abort would turn a disable or a close during an open into a
  failed setup, which `open()` reports, and the timeout already bounds the wait. §18.14 does it, with the rule
  that answers that concern: a taken build fails nothing, however it ends.
- **Tests:** U6-close-while-child-opens (`scopes-staging`) fails before the change, the log showing the
  parent disposed first and `settled()` resolving before the child's dispose; F-attach-discarded now asserts
  the rollback's order and that `use()` rejects after it. Three more pin `ensure()`'s guards, none of which
  any test reached (branch data): U6-open-skips-closing-scope and U6-open-skips-ended-generation (an
  `open()` that builds several plugins, and the scope closes or the next plugin is disabled meanwhile; each
  fails with its half of the guard removed) and F-failed-generation-keeps-building (a scope opened after a
  staging version failed elsewhere does not run that version's handler). U6-sibling-order pins the
  fourth change above (the same steps list `room:b`, `room:a` before the change: measured). The six
  regression tests of `review-fixes-2.test.ts` (RF1, RF2a–d, RF3) and U2's tests of closes racing an
  activation or an upgrade (`UB-gap Runtime.close`, `UB-gap Runtime.swap`) pass unchanged.
- **Catalog:** the mutants of `attach()` and `holdBuilds()` follow the mechanism that replaced them: a
  close that skips an opening child (`G10-attach-into-closing`), a generation that leaves its building
  fragments on the books (`G11-attach-retiring`), a fragment taken while built that stays built
  (`F-attach-discarded`). `F-attach-reason` is deleted: a late fragment no longer has a reason of its own,
  it is disposed with its retirement's, which `F-dispose-reason-fixed` covers. `G11-built-twice`, which
  removed the reuse in `ensure()` (dead, above), now removes `swap()`'s check for a fragment already built.
  New:
  `U6-retirement-skips-builds`, `U6-abandoned-on-books`, `U6-closing-scope-error-surfaces`,
  `U6-ensure-builds-in-closing-scope`, `U6-ensure-builds-for-ended-generation`. Four mutants left
  `survivors.json` because tests kill them now: `G11-built-twice` and
  `F-failed-generation-keeps-building` (the tests above), `E-SCOPE_CLOSED-open-builds-first` (its reason,
  "only the order of two refusals changes", no longer holds: `open()` checks a closing parent once, at
  the start, so without that check a scope opens under a closed one) and `F-setup-signal-reason` (killed
  since U5 by SM-late-setup-honours-abort, which needs the setup signal to abort with the timeout).
- **Size:** the build is four functions now, `build()` (on the books), `run()` (the state moves),
  `runHandler()` (which handler, called how) and `receive()` (its result, bounded by the timeout), each
  under CRAP 10; one function held it all at CRAP 15.

### 18.14 The closing review of the second batch

The closing review of feishu-cc's M3 second batch (units A1, A2 and U4–U6) found one defect that blocked the
merge and several smaller ones. This section records each fix, what an observer sees change, and the tests that
fail without it (each was run on the code before its fix).

- **A plugin that requires itself** (the review's finding 1). Since U5 a plugin's status was computed by
  recursing through the statuses of what it waits for, and `computeOrder()` drops an edge from a plugin to
  itself, so a plugin with itself in `deps` (by name, or by a service it provides) overflowed the stack: in
  `use()`, then in `explain()` and in almost every operation until it was removed. Without a cycle the
  recursion was exponential (layers of two plugins, each requiring both below, doubled the time with every
  layer).
  - **Now:** a reason that names the state of a plugin that is not live reads that plugin's record alone
    (`idle()`): what a plugin waits for decides its reason, never its state, so no status is computed from
    another. `pluginStatus()` asks for the requirements and the taps' problems lazily, only when a closed
    kernel, a disable or (for a plugin that is not live) a failure has not decided the status already.
    And `use()` refuses, with `INVALID`, a plugin whose `deps` names itself or a service it provides (§4.1):
    such a requirement can never be met, so before U5 the plugin waited forever. No use of it is lost: to
    call its own service through `ctx.use`, a plugin lists it in `optional` (the facade is `undefined` while
    its own setup is building the binding, and reaches it afterwards; measured).
  - **What an observer sees change:** such a plugin is refused at `use()` (before U5: accepted, and
    `inactive` for good with a reason naming itself), and an upgrade to such a version is refused while the
    old version keeps serving.
  - **Tests** (`test/review-fixes-3.test.ts`): FX1-self-dep-name, FX1-self-dep-service, FX1-self-dep-upgrade
    (each overflowed the stack, or let the upgrade through, before), FX1-layered-deps (40 layers, each layer's
    `use()` and `explain()` bounded by a second; before, layer 20 took 1142 ms), and ST-plugin-status-lazy
    (`test/state.test.ts`). Catalog: FX1-status-recurses.
- **A setup that throws `SCOPE_CLOSED`** (finding 2). `activate()` took a `SCOPE_CLOSED` rejection for the
  kernel closing and returned without recording a failure, so a setup that threw one of its own was run again
  by the same evaluation, forever. It now asks the kernel (`closing(root)`), not the error. Test:
  FX2-forged-scope-closed (the setup ran 4 times before, its forged error limited to the first 3 runs);
  catalog: FX2-closed-by-error-code.
- **An `onError` that throws** (the review's §2a; not a regression, the import behaved the same). An error it
  threw rejected the operation that reported it (`use()` with that error instead of `ACTIVATION_FAILED`),
  stopped a rollback before its later members were discarded, and escaped background work as an unhandled
  rejection, which ends a Node process by default. Now every call of `onError` goes through one guard:
  what it throws, or what a promise it returns rejects with, is printed with `console.error`
  (`onError threw while it reported: <message>`, then the thrown value), and the kernel goes on as if
  `onError` had returned. Printing is the choice because nothing else would ever see that error, and
  `console.error` is what the default `onError` does anyway. Test: FX3-onerror-throws, for an `onError`
  that throws and one that rejects (a failed activation, a report-policy hook error, a failed scope
  handler, a batch rollback whose disposes throw, a retirement, a close): no unhandled rejection, every
  operation settles as without the throw.
- **Smaller findings.**
  - `use()` of a plugin whose name `String()` cannot convert, or whose `name` getter throws, threw
    synchronously (finding 3; U4 moved the read before the queue, and the name was read outside
    `readPlugin()`'s guard). `readPlugin()` now reads everything inside it: such a `use()` returns a
    promise rejected with `INVALID`, and `explain().rejected` lists the name as far as it can be printed
    (`[object Object]`, or `undefined` when the getter threw). Test: FX7-use-never-throws.
  - The mutation baseline labelled `publisherOf()`'s default `prospective = false` equivalent, which U5 made
    untrue: `explain()` computes statuses during an upgrade's staging, and the mutant showed a tapper
    `degraded` before the commit (finding 4). Test: FX7-staging-status, which the mutant fails (measured).
  - `root.close()` left the closed scopes listed under the root in `explain().scopes`, and reachable from it,
    for good, and a child still opening listed until its handler ended (finding 5, second item; the import
    did the first too). `close()` detaches a scope from its parent; the root, which stays, now drops its
    children instead. Test: FX7-root-close-detaches; catalog: FX7-root-close-keeps-children.
  - Text that no longer matched the code (finding 6): the file list at the top of this spec, the field
    `explain().taps` in §18.13, and the comment on `TapSpec` (`src/api.ts`), which still said the `taps`
    callback runs at validation and again at each build.
  - The gate's mutator command started its watchdog and then the tests with `&&`, so a watchdog that failed
    to start ended the command non-zero without running a test, and mutator would count the mutant killed
    (finding 8). It is `;` now: a failed start costs only that run's cleanup. Test (`scripts/test/e2e.test.ts`):
    "mutator's test command runs the tests and ends with their status even when the watchdog does not
    start", which failed before with status 1 for a passing test file.
- **A build taken while it runs is aborted** (the review's §2b and §3 design item 1, and finding 5's first
  item). U6 let a taken build run to its end, so a handler that would have stopped on its signal kept the
  operation that took it waiting (an upgrade's `UPGRADE_FAILED` arrived up to `setupTimeoutMs` late, and so did
  the next lifecycle operation), and whether a build had been taken was inferred from whether it was still on
  its generation's books.
  - **Now:** taking a fragment that is building moves it to a state of its own, `cancelled` (building →
    cancelled → retired, `src/state.ts`), and aborts its signal with an `ABORTED` error that names the reason
    it was taken. The abort is queued to run once the synchronous step that took the fragment has finished (a
    commit, a close), so an abort listener that calls into the kernel never sees that step half done. A
    cancelled build is no failure of the plugin, however it ends: it is not reported, it does not count in
    `errors` or `lastError`, it fails no upgrade, and its `open()` goes on (or rejects with `SCOPE_CLOSED` if
    its scope closed). Whatever it registered is disposed by the retirement that took it, with that
    retirement's reason; `ctx.resource` in it is refused with `ABORTED`, and a value it opens asynchronously
    meanwhile is closed at once unless it is the live version's value (adopting nothing). The one thing still
    reported is a build that ignored its abort until `setupTimeoutMs`: one `TIMEOUT`, phase `'setup'`,
    counted in no `errors` (as any setup timeout); what it does after that is not reported either.
  - **What an observer sees change:**
    1. A handler that stops when its signal aborts stops as soon as a disable, a close, an upgrade's commit
       or a rollback takes its fragment; an upgrade that fails while a scope opened during its staging still
       builds the new version rejects as soon as that handler gives up (before: when its build ended).
    2. A handler that, on that abort, throws an error of its own (as most libraries do) is not reported and
       does not count against the plugin. Nor does any failure of a taken build: a first activation's setup
       that fails after `root.close()` no longer counts in `errors` and `lastError` (§18.12, change 1), and a
       child scope's handler that throws after its parent began closing no longer counts in `errors`.
    3. A child scope's handler that ignores its abort and times out after its parent began closing is
       reported as `TIMEOUT` (before: nothing reported it, though the kernel waited the full timeout).
    4. A staging version that adopts a value asynchronously in a scope that closes meanwhile no longer
       adopts the value its predecessor has closed by then, nor closes it a second time (the review's
       finding 7, first item).
  - **Tests** (`test/review-fixes-3.test.ts`), each failing on the code before (measured on a worktree at the
    previous commit): FX4-taken-on-disable, FX4-taken-on-close and FX4-taken-on-rollback, each with a handler
    that ignores its signal (unchanged: it ends after 100 ms and is disposed with the retirement's reason),
    one that rejects with the signal's reason and one that throws its own error on abort (both: nothing to
    dispose, nothing reported, no error counted); FX4-taken-at-commit (an abort listener of the old version's
    build sees the new version committed; with the abort inside the step it saw `p@1 inactive`);
    FX4-taken-times-out, after a disable and after a close of the parent; FX4-taken-resource;
    FX6-adopt-after-close (before: the value closed twice). SM-close-then-setup-fails now asserts no
    error counted. Catalog: the mutants of `run()`, `take()` and `dispose()` follow the new code
    (G10-closing-scope-fails-upgrade, G11-attach-retiring, F-attach-discarded, F-setup-signal-reason,
    F-abandon-reason, ST-fragment-disposed-twice, SM-late-setup-as-dispose, U6-retirement-skips-builds,
    U6-abandoned-on-books; U6-closing-scope-error-surfaces now reports a taken build's failure), and new:
    FX4-take-no-abort, FX4-abort-inside-step, FX4-taken-timeout-silent, FX4-taken-late-failure-reported,
    FX4-taken-resource-invalid.
  - **Simpler code it allowed:** `ensure()` resolves with its build (a build in a scope that closed is
    cancelled, so its rejection handler's closing check went), the staging failure needs no closing check
    for the same reason, and `dispose()` neither catches a build's rejection nor checks the state (a taken
    build always ends retired). The failure path of a build is a function of its own, `abandon()`.
- **G10 at the commit** (the review's finding 7, second item; the import behaved the same). Withdrawn after the
  merge: §18.15 says why, and what holds instead. An upgrade could
  commit while a scope opened during its staging was still building the new version: `swap()` builds only in
  open scopes, and leaves an opening scope to its `open()`. If that build then failed, the upgrade had already
  reported success and retired the old version everywhere, so the scope was served by no version, while the
  same failure a moment earlier rolled the whole upgrade back.
  - **Then:** each pass of the swap also waited for the batch's builds still running, which since U6 are on the
    generation's books from their start; the first that fails ends the wait, and the batch rolls back as for
    a failure anywhere else. Only after a pass that built and waited for nothing does the synchronous commit
    follow.
  - **What still holds, measured:** an opening scope whose `open()` had not begun the new version at the
    commit (it was still building another plugin, or the old version, there) builds the new version
    afterwards as the live version, and a failure there is isolated (§6), as in a scope opened just after the
    commit. G10 (§8.4) now says so. Making the commit wait for whole opens as well would close that gap, but
    an upgrade would then wait for other plugins' handlers in those scopes: tried, it made
    G3-open-failure-ignored stall until an unrelated plugin's handler timed out, so it was not kept (listed
    for later in feishu-cc's M3 notes).
  - **What an observer sees change:** such an upgrade rejects with `UPGRADE_FAILED` and leaves the scope with
    the old version, instead of resolving and leaving the scope without the plugin; it also resolves later,
    once that build ends (bounded by `setupTimeoutMs`).
  - **Tests:** FX5-commit-waits-for-builds (the review's probe `p3b-commit-opening` as a test; before, the
    upgrade resolved) and FX5-commit-before-build-begins, which pins the boundary above. Catalog:
    FX5-commit-skips-opening-builds. With the fix withdrawn (§18.15), the first test became
    FX5-commit-leaves-opening-builds and the catalog mutant went.
- **The review's remaining items, each judged** (finding 7, items 1 and 3; §3 design items 2 and 3):
  - A value adopted asynchronously closed twice (finding 7, item 1): fixed by the abort above, since a
    cancelled build adopts nothing (FX6-adopt-after-close).
  - A stale failure entry (finding 7, item 3): an old version failed in a scope still opening, an upgrade
    committed meanwhile, and the new version then built there, yet `explain().scopes[].failed` still listed
    the old failure beside the new fragment. A commit cleared the entries only where the new version had
    already built. Now a live version's successful build also clears its plugin's entry there (`run()`).
    Test: FX6-failure-entry-healed (before: the entry stayed); catalog: FX6-failure-entry-kept.
  - `root.close()` dropped what ending the live generations returned, relying on a comment's claim that
    their fragments were all in the closed subtree. They are, but the returned fragments now go to the same
    retirement, so no disposal rests on the claim. No behaviour changes, so no test.
  - `disable()` and `remove()` ended by evaluating, which only `remove()` needed, for the rank (§18.13's
    catalog finding, M8-remove-reranks): taking a plugin away lets no other activate, because a service has
    one provider and a requirement is met only by a live plugin. `disable()` now evaluates nothing, and
    `remove()` only ranks the plugins left. M8-disable-no-reevaluate now removes that ranking. G6-cascade-teardown (a dependent that loses a dependency is torn down) moved from `evaluate()`
    into `disable()`: where it was, it no longer ran after a disable, and the full check found it surviving.
  - Not done, as planned for later units of M3: the boolean parameter of `disable(name, forget)` and the split
    of `Runtime` (§3 design items 4 and 5).

### 18.15 After the merge: the incremental review of §18.14

An incremental review of §18.14's fixes found three regressions in one of them, G10 at the commit, and one older
defect of U5's. All four were fixed when the second batch merged into feishu-cc, the last one again after a review of
that merge (below); the tests are in `test/review-fixes-4.test.ts`, and each failed on the code before its fix.

- **The commit no longer waits for builds in opening scopes** (§18.14's "G10 at the commit" is withdrawn). That fix
  made each pass of the swap wait for every build of the batch running in a scope still opening. The review measured
  three ways it went wrong:
  1. A handler run by such an `open()` that awaits a lifecycle operation waited for the upgrade, which waited for
     it, until `setupTimeoutMs`: the upgrade rolled back, and a first activation failed and left its plugin
     `failed`. Such a handler, run by an `open()` the host calls outside any lifecycle operation, is the host's, not
     the operation's, so `REENTRANT` does not apply (G7); an `open()` called from a `setup()` is the operation's, and
     there it does (IR-setup-open-handler-reentrant). Before the fix
     the same handler's operation simply ran after the commit.
  2. Scopes opening one after another deferred the commit for as long as they kept coming: each pass waited for the
     builds the last one had begun. One build is bounded by `setupTimeoutMs`; a chain of them is not.
  3. A build taken by a close while the swap waited for it was still waited for, until its handler ended.

  Each could be patched: run a staged version's handlers in the operation's context, so that the operation in (1)
  fails with `REENTRANT` instead of running after the commit; wait only for the builds running when the swap first
  waits; wait for a build to leave the books rather than for it to end. After all three the guarantee would still
  stop at the same place: a scope that begins the new version after that first wait, or after the commit, builds it
  as the live version, and a failure there is isolated. Three mechanisms bought a smaller window for one timing, and
  turned (1) from an operation that succeeds into one refused. So the fix was withdrawn instead, and G10 says what
  holds: the commit waits only for the scopes that are open, and a scope still opening is treated as one opened just
  after the commit, failures isolated (§6). In feishu-cc a scope is a session; one opening in the moments an upgrade
  commits whose new version fails there is left without the plugin and reported (`HANDLER`, `scopes[].failed`), like
  any session opened a moment later, which a rollback would not have spared.
  - **What an observer sees change:** the timing of the review's probe `p3b-commit-opening` resolves the upgrade
    again, and the scope opening during it ends up without the plugin (FX5-commit-leaves-opening-builds). A handler
    run by an `open()` during an upgrade or a first activation that awaits a lifecycle operation no longer holds it
    (IR1-upgrade-handler-awaits-use, -enable, -disable, IR1-activation-handler-awaits-disable). Opens that keep
    coming defer no commit (IR2-commit-not-deferred-by-opens), nor does a build a close took
    (IR3-taken-build-not-waited).
  - **What still holds, measured:** a rollback waits for the builds of the discarded version that it took, as §8.3
    step 3 says, so that what they register is disposed before `use()` rejects. A handler run by an `open()` that
    awaits a lifecycle operation instead of giving up on its aborted signal holds the rollback until
    `setupTimeoutMs`, reported as `TIMEOUT`; G7 says so (IR-rollback-holds-for-awaiting-handler). Before §18.14 the
    kernel behaved the same.
  - Catalog: G3-open-failure-ignored points at the swap's own failure check again; FX5-commit-skips-opening-builds
    went with the code it mutated.
- **A thrown value that `String()` cannot convert** (U5; the import closed the resources). A setup that opened a
  resource and then threw such a value (`Object.create(null)`) never had the resource closed, and counted no error:
  `abandon()` took the fragment off the books, then `attribute()` threw while it wrote the message, before
  `release()`. The same throw in `settleLate()` and in a failing close became an unhandled rejection, and in
  `readPlugin()` made `use()` throw synchronously. The first fix showed a value `String()` refuses as
  `Object.prototype.toString` does; a second review found values that make that throw too, and an `instanceof
  KernelError` that throws for a revoked Proxy (in `attribute()`, `open()`, `aborted()`, `readPlugin()` and the
  `KernelError` constructor). With an Error whose `message` getter throws, a Proxy whose `get` trap throws, or a revoked
  Proxy, a setup still kept its resource open, `use()` still threw synchronously, and a close that threw one stopped
  its retirement: the other resources of the fragment stayed open, `settled()` rejected, and the retirement's promise
  rejected unhandled (Node's default ends the process). A caller's signal aborted with one threw inside the abort
  listener and left the call pending. Now:
  - `message()` (`src/spec.ts`, used by both modules) never throws, whatever was thrown: an error's `message` when it is
    a string, else the value (or a `message` that is not a string) as `String()` shows it, else as
    `Object.prototype.toString` does (`[object Object]`, `[object Error]`), else `[unprintable value]`.
  - `isKernelError()` (`src/api.ts`) replaces each `instanceof KernelError`: a value is a KernelError when the class
    constructed it, which reads nothing of the value. A Proxy of a KernelError, or an object made from its prototype,
    is not one, so it is wrapped like any thrown value instead of being read as one.
  - **What an observer sees change:** a setup that throws any such value fails its activation, closes what it opened,
    and counts one error; `use()` of a plugin object whose getter throws one rejects with `INVALID`; a close that throws
    one is reported (`HANDLER`, phase `dispose`) and the rest of the retirement goes on, with nothing unhandled; a call
    aborted with one rejects with `ABORTED`. The message then ends in what `message()` shows.
  Tests: IR4-message-never-throws, and IR4-setup-throws-unprintable, IR4-late-and-dispose-unprintable,
  IR4-use-unprintable-getter and IR4-call-aborted-unprintable, each for ten such values; catalog: IR4-message-throws,
  IR4-shown-throws, IR4-kernel-error-by-instanceof.
- **Wording:** `Frag.ready` says that a taken build's fragment settles fulfilled once it retires, and the `ABORTED`
  of a resource arriving too late says the build ended unbuilt, failed or taken, instead of "abandoned" (§4.6).

### 18.16 The repository's compiler settings (feishu-cc M4)

`src/` type-checks under feishu-cc's `tsconfig.base.json` (its implementation ticket 19), which adds
`exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, `noPropertyAccessFromIndexSignature` and `noImplicitReturns`,
among others, to the settings the kernel was written for. A workspace that imports the kernel's source checks it with
those settings, and found 54 errors in it before this change. Nothing changes at run time, and every test passes as it
did. What changed in `src/`:

- **Public types:** `Hook.options`, `ScopeKind.parent` and `Frame`'s `plugin`, `hook` and `scope` are declared
  `?: T | undefined`, which is what the kernel already puts there: a hook handle carries `options: undefined` until
  `with()`, `scope()` copies `parent` from its options, and the kernel builds frames from values that may be undefined.
  Under `exactOptionalPropertyTypes` a reader now sees that these may be present and undefined.
- A tap's group is typed `0 | 1 | 2` (`Group` in `src/order.ts`), so the order `explain()` names for a tap is never
  undefined.
- The cycle `computeOrder()` returns is typed as a non-empty list. `first()` (`src/order.ts`) takes the first element of
  a list its caller knows is not empty: the walk that finds the cycle, and the one status `enable()` asks for. Given an
  empty list it throws an `Error` that names a kernel bug; no path reaches that.
- The fields of a plugin object, a fragment, a tap object or a `tap()` entry are read with brackets (`o['name']`), as
  any key of an object of unknown shape is.
- A lookup that finds nothing ends in `return undefined` instead of falling off its end.

**The tests too (feishu-cc's implementation ticket 44).** The tests and their fixtures (`test/tsconfig.json`), the type
tests (`test/types.test.ts`) and the build of `dist/` for the tarball test (`tsconfig.build.json`, which adds only what
emitting needs) now use the same settings as `src/`; the settings the kernel came with are gone from the package. The
gate's copies of the workspace, where the catalog runs these tests, carry the repository's `tsconfig.base.json`. Under
those settings `test/` had 113 errors. Every test passes and fails as before:

- An array element, a `find()` result or a capture group the test then reads goes through `defined()`
  (`test/defined.ts`): it returns the value, and fails the test with an `AssertionError` where the value is undefined.
  In a passing run the value is defined, so nothing changes; where it is undefined, the property read or call on it
  would have thrown a `TypeError` (most sites), or a test would have handed `undefined` on to code typed for a value
  (the log-line counts, the plugin lists given to `use()`), so a mutant can only fail such a test sooner, never pass it.
  A value read three times under a narrowing (`errors[0].cause
  instanceof KernelError`) is read once into a local first.
- A key of an index signature is read with brackets; a scope handler of a fixture that returns a fragment only in some
  rooms ends in `return undefined`; `html.ts` tests `modules[0]` for the first module where it tested `modules.length`;
  the chat host's command name defaults to `''`, which `split()` never leaves it without.
- **Public types:** §4.1 says a key whose value is `undefined` counts as absent, on the plugin object and in a fragment,
  so `note: enabled ? handler : undefined` needs no spread. Under `exactOptionalPropertyTypes` that line did not
  compile: SH-undefined-keys, which passes `undefined` for every optional key, failed to type-check. Every optional key
  of `PluginDef` and `Fragment` (hook handlers, scope handlers, `publishes`, `deps`, `optional`, `provides`, `before`,
  `after`, `taps`, `setup`, `dispose`) is now declared `?: T | undefined`. `setup` and `dispose` became properties of
  function type, since a method cannot be declared `| undefined`: a property's parameter is checked contravariantly
  where a method's is not, but `setup`'s `ctx` is the scope handlers' type, and those were properties already. The
  kernel, its tests, its type tests and the bridge type-check without a change.

### 18.17 Two ctx types, the call-time method check, a keyed call's key (feishu-cc M4)

feishu-cc's implementation ticket 20 finished what M3's unit U9 left, before the host and its first plugin are written
against the kernel, so that plugins are written once against the final types.

1. **Two ctx types** (§4.4). `setup()` and scope handlers get a `SetupCtx`; every hook handler gets a `Ctx`, which has
   no `resource`. `ctx.resource` in a hook handler was `INVALID` only when it ran; it is now a type error as well, and
   correct code changes nothing, since authors let tsc infer the ctx. A hook handler's ctx has no member of its own, so
   the split goes one way: a `SetupCtx` passes wherever a `Ctx` is asked for, and a hook handler's ctx does not pass
   where a `SetupCtx` is (T7, four directives). At run time nothing changed: every handler gets the same kind of
   object, and its `resource` still refuses outside a build, for plain JavaScript and for a `SetupCtx` kept past its
   build (SH-resource-open-outside-build). `PluginDef` takes the setup ctx as a sixth type parameter, `SC`, defaulting
   to `PluginSetupCtx<P, D, O>` as `C` defaults to `PluginCtx<P, D, O>`; `SetupCtx` and `PluginSetupCtx` are exported.
2. **The call-time method check went** (§4.5). `use()` refuses a binding that lacks a method of its contract
   (`INVALID`, "binds service kv without method(s) put"). The check in `Runtime.invokeService` was deleted, as the UB
   review proposed (feishu-cc's `docs/research/kernel-ub-review.md` §2.5, §5.4), on the grounds that only an
   implementation changed after `use()` checked it could reach it. That was wrong, as feishu-cc's M4 review found
   (ticket 56, 2026-12-12): `use()` checks a binding against the provider's token, while the facade forwards every
   method of the consumer's token, and the two are matched by id alone. A consumer whose token for `kv` names `put`,
   calling a provider whose token for `kv` does not, also reached the check, as when the two sides of a hot upgrade
   were built against different versions of the contract. Each of these calls now throws a `TypeError` from the call
   of a method the implementation does not have, which the facade wraps as `HANDLER`, blames on the provider and counts
   in its `errors`; before, it was `INVALID` in the consumer's frame, counted for no plugin (X13-removed-after-binding,
   X13-contract-skew). The check also read the method outside the call's `try`, so a getter on the implementation that
   threw escaped raw; the read is now the call's, and that is the provider's `HANDLER` too (X13-getter-throws). The
   behaviour stays: refusing at activation a token whose method map differs from another of the same id would be a
   change of the kernel, which ticket 56 does not make. The ticket first deleted the activation check instead, as
   decision ticket 01 had recorded; feishu-cc's main session reversed that on 2026-12-09, since ticket 01 had read the
   review's §2.5 the wrong way round.
3. **A keyed call's key** (§9.3). A keyed call turns its first argument into the key with `String()`. When that threw,
   `Runtime.call`, an async function, rejected with the raw error: no `KernelError`, nothing to `onError`
   (feishu-cc's M4 prototype Q8; its plan had said the throw was synchronous). The key now goes through
   `Runtime.keyOf`: the call rejects, never throws synchronously, with `INVALID` in the caller's frame and the thrown
   value as its `cause`, like the other caller mistakes of §9.3's first row: it is not reported to `onError`, so a
   host that records rejected calls records it once. It is refused before the call begins, so no handler runs and
   `explain().inflight` lists nothing; no plugin is blamed. Unkeyed hooks never read their first argument, and a key
   that is not a string but converts (`42`) still reaches its taps (KK1–KK3). The ticket first reported it to
   `onError` as well; feishu-cc's main session dropped that on 2026-12-09, for consistency with §9.3.
   §9.1's claim that every error the kernel raises or attributes is a `KernelError` was checked against the other
   places that turn a caller's value into a string; they are §15.1, item 19.

The same ticket corrected five places in this document that feishu-cc's M4 host prototypes found unclear or missing:
§9.1 against the keyed call (item 3); §3.5, the members of a batch of installs ranked after the one that failed
(Q5-install-after-failure); §9.1, what `failed in setup @ <path>` means for a scope handler (documented rather than
changed, since the path already says which, and the message is pinned by tests in six files); §3.2, a derived handle
as a host member, and timeout values that time out at once (measured: `0`, `-5`, `NaN`, `Infinity`, `2 ** 31` and
`2 ** 40` after about 1 ms, `2 ** 31 - 1` not); §3.5 and G7, `REENTRANT` in whatever carries an operation's
asynchronous context, a host's process-level callbacks included.

Tests: `test/types/t7-ctx-kinds.ts` (T7), `test/u9-surface.test.ts`; X13 (`test/x-failloud-owner.test.ts`) and the
non-object binding of SH-provides-shape (`test/validation.test.ts`) build the incomplete implementation without a cast.
The catalog's X13-binding-missing-method stands, and two mutants were added on `Runtime.keyOf` (C-key-error-raw,
C-key-error-reported); each was applied by hand once and fails the tests.

### 18.18 Files, lint and format (feishu-cc M4)

feishu-cc's implementation ticket 42 finished M3's unit U8: `src/` split into files by responsibility, the lint findings
its baseline still excused reviewed, and the package brought under the repository's format.

1. **Files.** `runtime.ts` kept the state machine (lifecycle, scopes, fragments, calls, services). The runtime's
   record types and `HOST` moved to `records.ts`, the five hook kinds' loops to `kinds.ts`, `explain()` to
   `explain.ts`, and `outward` (a status as the API shows it) to `state.ts`. Code moved unchanged, except that
   `explain()` and its helpers became top-level functions that take the runtime as an argument (`rt.` for `this.`),
   reading it through the interface `Books` in `explain.ts`. The package exports the same names.
2. **Lint.** Most findings were fixed by writing the same thing differently: block bodies for void arrows, `String()`
   in messages, `unknown` instead of `any` where the kernel reads a value a plugin returned, `Members` and `AnyHook`
   written as the same types more plainly. The ones left are listed with their reasons in feishu-cc's ticket 42.
   `String()` differs from a template only for a Symbol, and of the values it now converts only `setupTimeoutMs` is
   converted before anything else runs. A Symbol there (plain JavaScript only) used to fail the activation of every
   plugin, one with no setup too, with a bare `TypeError` from the message, before any handler ran and counted for no
   plugin; now the message is built, the `TypeError` comes from `setTimeout`, each setup fails as its plugin's own
   `HANDLER` after its handler ran, and a plugin with no setup or scope handler activates (§3.4; TO-symbol, added by
   feishu-cc's ticket 56; the old behaviour measured on the source before ticket 42's lint commit).
3. **`onError` runs on the options** (§3.4). `KernelOptions` declares `onError` as a method, so TypeScript types `this`
   in it as the options object; the kernel called it as a property of its runtime object, so an `onError` that used
   `this` saw the kernel's internals instead (oxlint's `unbound-method` found it). It is now bound to the options it
   came with. An arrow function, the usual way to pass it, sees no difference. An `onError` that is neither a function
   nor `null` or `undefined` (plain JavaScript only) now makes `createKernel` throw a `TypeError`; before, the kernel
   was created and each report printed that `onError` threw. `null` is still no `onError`. Tests: OE1
   (`test/on-error-this.test.ts`); OE2 and OE3 (`test/m4-review.test.ts`, feishu-cc's ticket 56); catalog:
   D-onError-unbound.
4. **Format.** The package is formatted by oxfmt with the repository's settings (line width 120, single quotes, no
   semicolons); `src/`, `test/`, the catalog and `package.json` are under the gate's `format` step, this document is
   not (nor is feishu-cc's `docs/`). The format commit changed no program: every file parses to the same syntax tree
   as before, compared without positions, parentheses or literal spelling, and keeps its comments in order
   (feishu-cc's `docs/research/kernel-format-proof/`). Two property keys of `NotInPublishes` and `NotInDeps` keep
   their quotes under `// oxfmt-ignore`, since tsc prints a key as written and T5 reads that message; three
   `@ts-expect-error` comments moved onto the line tsc reports once the call they precede was spread over several
   lines. Every catalog mutant was rewritten to the same mutation on the formatted code.

### 18.19 What `optional` excuses, and when a setup signal aborts (feishu-cc M5)

feishu-cc's implementation ticket 15, from its decision ticket 06 (items 5 and 6). feishu-cc's `feishu` plugin taps a
hook that no plugin publishes before its M10 (`power/event`) and lists that hook in `optional`; it hands the messages
it receives to the newest of its generations through a stack that each leaves on its setup signal.

1. **`optional` no longer hides a kind mismatch** (§4.1, §4.2). A hook listed in `optional`, or its publisher named
   there, silenced every problem of a tap on that hook, including a running publisher that publishes it as another
   kind or keyed the other way: such a tap never runs (the call skips it), and the tapper showed `active`. Now a hook
   listed excuses only a missing publisher and one not running (`inactive`, `failed`, `disabled`), a publisher named
   only one not running; as before, a publisher named but not installed leaves the tapper `degraded`, since no
   installed plugin publishes the hook. A running publisher of another kind degrades the tapper in every case, as it
   did without `optional`. Two smaller changes came with it:
   - `optional` was matched by id alone, whatever the entry, so a service whose id was a tapped hook's silenced that
     tap's reason too (measured on the code before the change: X5-opt-any-kind-of-entry fails there). Now only a hook
     entry matches the hook and only a plugin name the publisher.
   - A reason names a keyed kind as such: a tap keyed the other way from its publisher read `taps x as parallel, but
     p publishes it as parallel`; it now reads `taps x as keyed parallel, but p publishes it as parallel`. An unkeyed
     kind reads as before.

   Nothing relied on the old behaviour: every kernel test and every test of feishu-cc's bridge passes unchanged, and
   the bridge's fixtures that list a hook in `optional` import the publisher's own handle. Code: `Runtime.soft` asks
   `publisherOptional()` only about a publisher that is not running; `kindOf()` names a kind for a reason. Tests
   (`order-and-blame`): X5-opt-hook-not-inactive, X5-opt-name-excuses-missing, X5-opt-any-kind-of-entry, the
   wrong-kind test (X5-opt-hook-hides-wrong-kind, X5-opt-name-hides-wrong-kind, X10d-keyed-mismatch-not-reported,
   X10d-keyed-not-named), the one without `optional` (X10a-soft-problems-ignored, X10-publisher-state-not-reported)
   and X5-opt-same-kind-heard. Catalog: X5-opt-optional-hook-not-silenced and X5-opt-optional-publisher-not-silenced
   rewritten to the same mutation of the new code, and seven added (X5-opt-hook-not-inactive,
   X5-opt-name-excuses-missing, X5-opt-any-kind-of-entry, X5-opt-hook-hides-wrong-kind, X5-opt-name-hides-wrong-kind,
   X10d-keyed-mismatch-not-reported, X10d-keyed-not-named); each of the nine was applied by hand once and fails those
   tests.
2. **When a setup signal aborts is promised** (§4.4). `Runtime.release` already aborted it in the step that marks the
   fragment disposed, before `dispose()`, but nothing said so or pinned it. Only that order keeps a generation that
   leaves a stack on its signal from being handed work it refuses as `STALE`, so it is now written down and tested. Tests (`fragments-calls`): F-signal-aborted-after-dispose (the old generation of an upgrade, the new one of
   a rollback, a disabled one: each signal has aborted when `dispose()` starts) and F-signal-abort-deferred (a service
   call through the top of such a stack at every turn of the microtask queue never meets `STALE`). Catalog: the two
   mutants of those names, the abort moved after `dispose()` and the abort deferred by a microtask as a taken build's
   is; each was applied by hand once and fails its test.
