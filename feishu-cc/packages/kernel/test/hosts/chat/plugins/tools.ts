import { chat } from '../host.ts'

/** A global tool at the root, plus a per-session tool contributed from the session fragment. */
export const tools = chat.plugin({
  name: 'tools',
  version: '1.0.0',
  tools: () => ({ name: 'search', description: 'search everything' }),
  session(s) {
    return { tools: () => ({ name: `history:${s.user}`, description: `history of ${s.user}` }) }
  },
})
