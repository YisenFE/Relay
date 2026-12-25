import { bundler } from '../host.ts'
import { beforeEmit } from './html-api.ts'

/** Taps the html plugin's published hook. Requires nothing else; tapping implies the publisher. */
export const injectAnalytics = (id: string) =>
  bundler.plugin({
    name: 'inject-analytics',
    version: '1.0.0',
    taps: (tap) => [
      tap(beforeEmit, (page) => ({
        ...page,
        tags: [...page.tags, `<script data-id="${id}" src="/analytics.js"></script>`],
      })),
    ],
  })
