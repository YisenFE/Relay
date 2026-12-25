// Requirement-driven sketch (requirements.md §9-§11) against the kernel API as it is. Type-checked with tsc, then run.
import { createKernel, defineHost, hook, provide, scope, service, type PluginOf } from '@excitedjs/dreamux-kernel'

type Caps = { resume: boolean; interrupt: boolean }
interface Msg { id: string; text: string; veto?: string }
const session = scope<{ id: string; agent: string; caps: Caps }>('session')
const host = defineHost({
  session,
  inbound: hook.waterfall<Msg>('inbound'),                                       // §10.5 intercept (rewrite / veto)
  sessionEvent: hook.parallel<[kind: string, sessionId: string]>('sessionEvent'), // §10.5 observe
  slash: hook.first<[args: string], string>('slash', { keyed: true }),           // §10.5 dispatch
  cardAction: hook.first<[value: string], string>('cardAction', { keyed: true }),// §9.1 buttons by name
  agentSubmit: hook.first<[sessionId: string, text: string], true>('agentSubmit', { keyed: true }), // §11 core -> adapter
})

// §10.1/10.4: core actions = a capability plugin the host installs (spec §3.8); one writer for shared data.
interface CoreActions { deliver(sessionId: string, msg: Msg): Promise<'sent' | 'dup' | 'vetoed'>; bindTopic(sessionId: string, topic: string): Promise<void> }
const core = service<CoreActions>('core', { deliver: true, bindTopic: true })

// §10.2: per-plugin store. The provider cannot see its caller, so the host injects a store bound to the name.
interface Store { get(k: string): string | undefined; set(k: string, v: string): void }
const storeFor = (ns: string): Store => { const m = new Map<string, string>(); return { get: (k) => m.get(`${ns}:${k}`), set: (k, v) => void m.set(`${ns}:${k}`, v) } }

// §9.1: the watch plugin owns an extension point; sources implement it. `first` + before/after = preference/fallback.
const watchFetch = hook.first<[rule: string], string[]>('watch.fetch')
const watch = (store: Store) => host.plugin({
  name: 'watch', version: '1.0.0', publishes: [watchFetch], deps: [core],
  async setup(ctx) { store.set('lastSeen', '0'); const got = await ctx.call(watchFetch, 'feedback'); void ctx.use(core).bindTopic('s', String(got?.length)) },
})
const userPoll = (ok: boolean): PluginOf<typeof host> => host.plugin({
  name: 'source-user', version: '1.0.0', optional: [watchFetch], before: ['source-bot'],
  taps: (tap) => [tap(watchFetch, () => (ok ? ['from user poll'] : null))],
})
const bot = host.plugin({ name: 'source-bot', version: '1.0.0', optional: [watchFetch], taps: (tap) => [tap(watchFetch, () => ['from bot'])] })

// §11: adapters, one key each on keyed host hooks (one provider per service id would refuse two 'agent' providers).
const claude = host.plugin({ name: 'agent-claude', version: '1.0.0', agentSubmit: { 'claude-code': async () => true as const } })

const coreCap = host.plugin({
  name: 'core', version: '1.0.0',
  provides: [provide(core, { deliver: async (_s, m) => (m.veto ? 'vetoed' : 'sent'), bindTopic: async () => undefined })],
})
const guard = host.plugin({ name: 'allowlist', version: '1.0.0', inbound: (m) => (m.text.startsWith('rm') ? { ...m, veto: 'blocked' } : m) })
const later = host.plugin({ name: 'later', version: '1.0.0', after: ['allowlist'], inbound: (m) => (m.veto ? m : { ...m, text: m.text.trim() }) })

const kernel = createKernel(host, { onError: (e) => console.log('onError', e.code, e.message) })
const st = await kernel.use([coreCap, watch(storeFor('watch')), userPoll(false), bot, claude, guard, later])
console.log(st.map((s) => `${s.name}:${s.state}`).join(' '))
const s1 = await kernel.root.open(session, { id: 's1', agent: 'claude-code', caps: { resume: true, interrupt: true } }, 's1')
console.log('inbound', JSON.stringify(await s1.call(host.inbound, { id: 'm1', text: 'rm -rf /' })))
console.log('agent', await s1.call(host.agentSubmit, 'claude-code', 's1', 'hi'), 'unknown agent ->', await s1.call(host.agentSubmit, 'codex', 's1', 'hi'))
console.log('services', JSON.stringify(kernel.explain().services.map((x) => [x.token, x.provider, x.consumers])))
// Two providers of one service id: refused at use().
const agentSvc = service<{ submit(t: string): Promise<void> }>('agent', { submit: true })
try {
  await kernel.use([host.plugin({ name: 'a1', version: '1.0.0', provides: [provide(agentSvc, { submit: async () => undefined })] }),
    host.plugin({ name: 'a2', version: '1.0.0', provides: [provide(agentSvc, { submit: async () => undefined })] })])
} catch (e) { console.log('two providers ->', (e as Error).message) }
await kernel.root.close(); await kernel.settled()
