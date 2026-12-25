// The html plugin's public contract: other plugins import this module, never the implementation.
import { hook } from '@excitedjs/dreamux-kernel'

export interface Page {
  html: string
  tags: string[]
}
/** Waterfall over the page just before index.html is emitted (html-webpack-plugin's beforeAssetTagGeneration). */
export const beforeEmit = hook.waterfall<Page>('html/beforeEmit')
