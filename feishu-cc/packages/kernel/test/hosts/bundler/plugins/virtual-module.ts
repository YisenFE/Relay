import { bundler } from '../host.ts'

/** Serves `virtual:<name>` imports from a map (Rollup's classic virtual-module plugin). */
export const virtualModule = (modules: Record<string, string>) =>
  bundler.plugin({
    name: 'virtual-module',
    version: '1.0.0',
    resolveId(source) {
      return source.startsWith('virtual:') && source.slice(8) in modules ? `\0${source}` : null
    },
    load(id) {
      return id.startsWith('\0virtual:') ? modules[id.slice(9)] : null
    },
  })
