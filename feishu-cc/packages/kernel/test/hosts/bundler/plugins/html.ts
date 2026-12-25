import { bundler } from '../host.ts'
import { beforeEmit } from './html-api.ts'

/** Emits index.html; publishes `html/beforeEmit` so other plugins can edit tags and markup. */
export const html = (title = 'app') =>
  bundler.plugin({
    name: 'html',
    version: '1.0.0',
    publishes: [beforeEmit],
    async assets(modules, ctx) {
      const page = await ctx.call(beforeEmit, {
        html: `<html><head><title>${title}</title></head><body></body></html>`,
        tags: modules[0] ? [`<script src="${modules[0].id}"></script>`] : [],
      })
      return { fileName: 'index.html', source: page.html.replace('</head>', `${page.tags.join('')}</head>`) }
    },
  })
