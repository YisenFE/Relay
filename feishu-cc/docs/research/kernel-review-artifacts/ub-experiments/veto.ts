// Veto without a cooperative marker: rewrite on a waterfall, then ask a separate `first` hook whether anyone vetoes
// the final value. No later tap has to pass a veto along. (requirements.md §10: intercept = ordered, rewrite or veto)
import { createKernel, defineHost, hook } from '@excitedjs/dreamux-kernel'

interface Msg { id: string; text: string }
const host = defineHost({
  inbound: hook.waterfall<Msg>('inbound'),                    // rewrite, in rank order
  inboundVeto: hook.first<[msg: Msg], string>('inboundVeto'), // first non-undefined reason wins; undefined = no objection
})
const trim = host.plugin({ name: 'trim', version: '1.0.0', inbound: (m) => ({ ...m, text: m.text.trim() }) })
const guard = host.plugin({ name: 'allowlist', version: '1.0.0', inboundVeto: (m) => (/^rm\b/i.test(m.text) ? 'blocked' : undefined) })
// A careless later plugin: it rewrites without knowing that vetoes exist, and still cannot undo one.
const shout = host.plugin({ name: 'shout', version: '1.0.0', after: ['trim'], inbound: (m) => ({ ...m, text: m.text.toUpperCase() }) })

const k = createKernel(host, { onError: (e) => console.log('onError', e.code, e.message) })
await k.use([trim, guard, shout])
async function deliver(m: Msg) {
  const out = await k.root.call(host.inbound, m)
  const veto = await k.root.call(host.inboundVeto, out)
  return veto ? `vetoed (${veto})` : `sent ${JSON.stringify(out.text)}`
}
console.log(await deliver({ id: '1', text: '  rm -rf /' }), '|', await deliver({ id: '2', text: ' hello ' }))
await k.root.close(); await k.settled()
