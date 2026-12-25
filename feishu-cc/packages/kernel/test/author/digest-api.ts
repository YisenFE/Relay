// The digest plugin's public contract. Tappers import this module, never digest.ts.
import { hook } from '@excitedjs/dreamux-kernel'

/** Every plugin may contribute one section to a user's /digest. */
export const sections = hook.collect<[user: string], string>('digest/sections')
