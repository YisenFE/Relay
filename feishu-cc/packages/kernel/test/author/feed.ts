// Author experiment 3, final API: a connection plus per-room subscriptions and a counter. Each is a
// resource; the next version adopts what it returns unchanged and the kernel closes what it declines.
import { chat } from '../hosts/chat/host.ts'
import { FeedConnection, type Subscription } from './feed-conn.ts'

export const feed = (o: { url: string; version?: string }) => {
  const version = o.version ?? '1.0.0'
  let conn: FeedConnection
  let stats: { seen: number }
  return chat.plugin({
    name: 'feed',
    version,
    setup(ctx) {
      conn = ctx.resource(
        'conn',
        (prev: FeedConnection | undefined) => (prev?.url === o.url ? prev : new FeedConnection(o.url)),
        (c) => {
          c.close()
        },
      )
      stats = ctx.resource('stats', (prev: { seen: number } | undefined) => prev ?? { seen: 0 })
    },
    room(r, ctx) {
      // parents are built first, so `conn` is this version's connection here
      ctx.resource(
        'sub',
        (prev: Subscription | undefined) => (prev?.conn === conn ? prev : conn.subscribe(r.id)),
        (s) => {
          s.cancel()
        },
      )
    },
    inbound() {
      stats.seen++
    },
    command: { feed: () => `feed ${version} via conn#${conn.id} seen=${stats.seen}` },
  })
}
