import { service } from '@excitedjs/dreamux-kernel'

export interface KV {
  get(key: string): Promise<string | undefined>
  set(key: string, value: string): Promise<void>
}
/** A key-value store; exactly one installed plugin provides it. The method list lets consumers hold a stable facade. */
export const kv = service<KV>('kv', { get: true, set: true })
