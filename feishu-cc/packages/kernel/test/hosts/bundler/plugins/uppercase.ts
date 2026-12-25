import { bundler } from '../host.ts'

/** Upper-cases double-quoted string literals. */
export const uppercase = bundler.plugin({
  name: 'uppercase-transform',
  version: '1.0.0',
  transform(code) {
    return code.replace(/"([^"]*)"/g, (_, s: string) => JSON.stringify(s.toUpperCase()))
  },
})
