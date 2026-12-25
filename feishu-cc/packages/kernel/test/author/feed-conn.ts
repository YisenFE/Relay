// A pretend upstream feed connection with an open handle, shared by every design's plugin 3.
// Lives outside any plugin root, so its class identity is stable across module reloads.
export class FeedConnection {
  static readonly all: FeedConnection[] = []
  static readonly log: string[] = []
  readonly id = FeedConnection.all.push(this)
  readonly url: string
  closed = false
  private handle: ReturnType<typeof setInterval> | undefined = setInterval(() => {}, 60_000)
  constructor(url: string) {
    this.url = url
    FeedConnection.log.push(`open conn#${this.id} ${url}`)
  }
  subscribe(topic: string): Subscription {
    return new Subscription(this, topic)
  }
  close(): void {
    if (this.closed) return
    clearInterval(this.handle)
    this.handle = undefined
    this.closed = true
    FeedConnection.log.push(`close conn#${this.id}`)
  }
  static open(): FeedConnection[] {
    return FeedConnection.all.filter((c) => !c.closed)
  }
  static reset(): void {
    for (const c of FeedConnection.all) c.close()
    FeedConnection.all.length = 0
    FeedConnection.log.length = 0
  }
}

export class Subscription {
  static seq = 0
  readonly id = ++Subscription.seq
  readonly conn: FeedConnection
  readonly topic: string
  cancelled = false
  constructor(conn: FeedConnection, topic: string) {
    this.conn = conn
    this.topic = topic
    FeedConnection.log.push(`sub#${this.id} ${topic} on conn#${conn.id}`)
  }
  cancel(): void {
    if (this.cancelled) return
    this.cancelled = true
    FeedConnection.log.push(`unsub#${this.id} ${this.topic}`)
  }
}
