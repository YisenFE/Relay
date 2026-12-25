// The real shell of the `feishu` plugin's long connection port (spec §8.9 "分层"): the Feishu SDK's WSClient and an
// event dispatcher, a new pair for every connection opened. A WSClient started again after close(), while an attempt
// to connect was under way, leaves behind a connection that nothing closes and that still hands over events; a new one
// does not (spec §8.1 "重建：先建后关", docs/research/feishu-node-sdk.md §1). When to connect, and what to do with what
// a connection says, is the plugin's (ticket 24). The tests run it against the local fake Feishu, never Feishu itself.

import { EventDispatcher, WSClient } from '@larksuiteoapi/node-sdk'
import type { PluginLog } from '../../host/contract.ts'
import type { Connection, ConnectionFailure, ConnectionListener, Credentials, OpenConnection } from './plugin.ts'
import { SdkLog } from './sdk-log.ts'

/**
 * How long the SDK waits for a sign of life before it gives up on a connection or an attempt (spec §8.1 "半开连接"):
 * `pingTimeoutSec`, after each ping, for any frame from Feishu, else it ends the connection and connects anew, as when
 * the network drops; `handshakeTimeoutMs`, for the WebSocket upgrade to open or fail, else it gives the attempt up and
 * tries again. The SDK sets neither by default, and waits for ever.
 */
export interface SdkLimits {
  readonly pingTimeoutSec: number
  readonly handshakeTimeoutMs: number
}

/**
 * The limits on Feishu (M5 ticket 34, measured on the test app): Feishu pings every 90 s (its PingInterval) and answers
 * each ping within 0.4 s, so 30 s without a frame after a ping is a connection gone, found within 2 minutes; the
 * watchdog only works below the PingInterval, as each ping starts it anew. The handshake gets the 15 s the SDK gives
 * its request for an address.
 */
export const FEISHU_LIMITS: SdkLimits = { pingTimeoutSec: 30, handshakeTimeoutMs: 15_000 }

/**
 * The long connection port on the SDK. Each connection it opens asks `domain` for its address (Feishu's open platform,
 * or the local fake in the tests), gives up on a silent connection or a stuck handshake by `limits`, and logs into
 * `log` through a logger of its own that masks the App Secret it connects with (sdk-log.ts), at the SDK's default
 * level, info: its debug lines would carry that address, the connection's ticket in it (research §7).
 */
export function sdkConnections(domain: string, log: PluginLog, limits: SdkLimits = FEISHU_LIMITS): OpenConnection {
  return (credentials, listener) => new SdkConnection({ domain, log, limits }, credentials, listener)
}

/** Where a connection connects, what it logs to, and how long it waits. */
interface Setting {
  readonly domain: string
  readonly log: PluginLog
  readonly limits: SdkLimits
}

/** One connection: a WSClient of its own and the dispatcher handing it the listener's handlers. */
class SdkConnection implements Connection {
  private readonly client: WSClient
  private readonly dispatcher: EventDispatcher
  /**
   * Whether start() or close() was called. A WSClient started twice, or started again after close() while an attempt
   * was under way, leaves behind a connection that nothing closes (research §1), so after either, start() does nothing.
   */
  private used: boolean

  constructor({ domain, log, limits }: Setting, { appId, appSecret }: Credentials, listener: ConnectionListener) {
    const logger = new SdkLog(log, appSecret)
    this.used = false
    this.dispatcher = new EventDispatcher({ logger }).register({
      ...listener.events,
      'card.action.trigger': listener.cardAction,
    })
    this.client = new WSClient({
      appId,
      appSecret,
      domain,
      logger,
      wsConfig: { pingTimeout: limits.pingTimeoutSec },
      handshakeTimeoutMs: limits.handshakeTimeoutMs,
      onReady: listener.ready,
      onReconnecting: listener.dropped,
      onReconnected: listener.reconnected,
      onError: (error) => {
        listener.failed(failureOf(error))
      },
    })
  }

  /**
   * The SDK's start() returns as soon as it has begun, connected or not; it rejects only should the logger throw, which
   * the plugin's logger never does (spec §18).
   */
  start(): void {
    if (this.used) return
    this.used = true
    void this.client.start({ eventDispatcher: this.dispatcher })
  }

  /** `force`: the socket is destroyed at once, where the SDK's default close waits up to 30 s for the peer's answer. */
  close(): void {
    this.used = true
    this.client.close({ force: true })
  }
}

/**
 * Why the SDK gave up, with the endpoint's error code read from its words, `pullConnectConfig failed: code=<code>,
 * msg=<msg>`; with no code when the reconnects ran out (`WebSocket reconnect exhausted after <n> attempts`).
 */
function failureOf(error: Error): ConnectionFailure {
  const code = /code=(\d+)/.exec(error.message)
  return code === null ? { message: error.message } : { message: error.message, code: Number(code[1]) }
}
