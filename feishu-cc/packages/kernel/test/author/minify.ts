// Author experiment 1 (ported from judgements/author-exp/d1): a Rollup-shaped minifier.
import { bundler } from '../hosts/bundler/host.ts'
import { minifyCode, type MinifyOptions } from './minify-core.ts'

/** Minifies every module after the other transforms, but before banner so the banner survives. */
export const minify = (o: MinifyOptions = {}) =>
  bundler.plugin({
    name: 'minify',
    version: '1.0.0',
    before: ['banner'],
    transform: {
      order: 'post',
      handler: (code, id) => (id.endsWith('.json') ? null : minifyCode(code, o)),
    },
  })
