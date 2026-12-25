// A fake long connection port (src/plugins/feishu/plugin.ts, `OpenConnection`) in place of the real shell of
// src/plugins/feishu/long-connection.ts (ticket 24's seam): it records every connection the plugin opens, with its
// credentials and how often it was started and whether closed, and lets the test have one say what the SDK says (up,
// dropped, up again, failed) and hand over an event. The `feishu` fixture plugin (test/fixtures/feishu-plugins/feishu/)
// opens its connections through `connections`, one per test file as a module is, which each test resets first.

import assert from 'node:assert/strict'
import type {
  Connection,
  ConnectionFailure,
  ConnectionListener,
  Credentials,
  FeishuEvent,
} from '../../src/plugins/feishu/plugin.ts'

/**
 * The error code the tests take as the long connection endpoint's refusal of the credentials, which the `feishu` fixture
 * gives the plugin. Which code Feishu refuses them with is measured in M5's acceptance (ticket 34); the plugin itself
 * knows none yet.
 */
export const REFUSED_CODE = 99_999

/** One connection the plugin opened. */
export class FakeConnection implements Connection {
  readonly credentials: Credentials
  readonly listener: ConnectionListener
  /** How many times the plugin started it. */
  started = 0
  closed = false
  /** Run when the plugin closes it, before close() returns: what a test does at that moment. */
  onClose: (() => void) | undefined = undefined

  constructor(credentials: Credentials, listener: ConnectionListener) {
    this.credentials = credentials
    this.listener = listener
  }

  start(): void {
    this.started += 1
  }

  close(): void {
    assert.equal(this.closed, false, 'a connection is closed once')
    this.closed = true
    this.onClose?.()
  }

  /** Says it is up for the first time. */
  ready(): void {
    this.listener.ready()
  }

  /** Says it was lost, and the SDK reconnects it. */
  dropped(): void {
    this.listener.dropped()
  }

  /** Says it is up again. */
  reconnected(): void {
    this.listener.reconnected()
  }

  /** Says the SDK gave up on it. */
  failed(failure: ConnectionFailure): void {
    this.listener.failed(failure)
  }

  /** Hands over `event` of `type`, as the SDK does once it is up; settles as the handler does. */
  deliver(type: string, event: FeishuEvent): Promise<void> {
    const handler = this.listener.events[type]
    assert.ok(handler, `a handler of ${type}`)
    return handler(event)
  }
}

export class FakeConnections {
  /** Every connection opened, in order. */
  readonly opened: FakeConnection[] = []
  /** The most connections open at once. */
  peak = 0
  /** The port, to hand the plugin's constructor. */
  readonly open = (credentials: Credentials, listener: ConnectionListener): FakeConnection => {
    const connection = new FakeConnection(credentials, listener)
    this.opened.push(connection)
    this.peak = Math.max(this.peak, this.live().length)
    return connection
  }

  /** The connections not closed. */
  live(): FakeConnection[] {
    return this.opened.filter((connection) => !connection.closed)
  }

  /** The connection opened last. */
  last(): FakeConnection {
    const connection = this.opened.at(-1)
    assert.ok(connection, 'a connection was opened')
    return connection
  }

  /** Forgets every connection. */
  reset(): void {
    this.opened.length = 0
    this.peak = 0
  }
}

export const connections = new FakeConnections()
