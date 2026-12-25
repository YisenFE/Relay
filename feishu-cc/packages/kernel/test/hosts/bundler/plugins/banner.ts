import { bundler } from '../host.ts'

/** Prepends a banner after every other transform (order: 'post'). */
export const banner = (text: string) =>
  bundler.plugin({
    name: 'banner',
    version: '1.0.0',
    transform: {
      order: 'post',
      handler: (code) => `/* ${text} */\n${code}`,
    },
  })
