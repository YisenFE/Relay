// The logger the `feishu` plugin gives the Feishu SDK (M5 ticket 24; spec §18 "开发包的日志"), src/plugins/feishu/sdk-log.ts,
// tested directly: called as the SDK's LoggerProxy calls it, with what the SDK says as one array, on a recording log,
// on one that throws, and on the bridge's own log in a scratch directory with and without log.include_content.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import type { PluginLog } from '../src/host/contract.ts'
import { LOG_FILE, openLog } from '../src/host/log.ts'
import { masked, SdkLog } from '../src/plugins/feishu/sdk-log.ts'
import { FakeClock, logLines, scratch } from './helpers.ts'

/** A secret and a token the tests look for where they must never be. */
const SECRET = 'fake-secret-8e41b7d2'
const TOKEN = 't-g1044ghJRUIJJ5ELPZ5GWRPUBAWGJP2WO3RG3FFD'
/** What a user wrote, in a body the SDK logs. */
const WORDS = '帮我看看这个报错'

/** A log that records each line: level, event and the rest. */
function recording(): { lines: unknown[][]; log: PluginLog } {
  const lines: unknown[][] = []
  return { lines, log: { write: (...line) => lines.push(line) } }
}

test("the SDK's lines go into the plugin's log as sdk.log, its words as the text: error and warn as they are, info, debug and trace as debug; an error as its name and message", () => {
  const { lines, log } = recording()
  const sdk = new SdkLog(log)
  sdk.error(['[ws]', 'ws error'])
  sdk.warn(['[ws]', 'client need to start with a eventDispatcher'])
  sdk.info(['[ws]', 'ws client ready'])
  sdk.debug(['[ws]', 'ping success'])
  sdk.trace(['[ws]', 'ping'])
  sdk.error(['[ws] ready callback threw', new TypeError('boom')])
  sdk.warn('called', 'with its words as arguments', 3, null)
  assert.deepEqual(lines, [
    ['error', 'sdk.log', { detail: { text: '[ws] ws error' } }],
    ['warn', 'sdk.log', { detail: { text: '[ws] client need to start with a eventDispatcher' } }],
    ['debug', 'sdk.log', { detail: { text: '[ws] ws client ready' } }],
    ['debug', 'sdk.log', { detail: { text: '[ws] ping success' } }],
    ['debug', 'sdk.log', { detail: { text: '[ws] ping' } }],
    ['error', 'sdk.log', { detail: { text: '[ws] ready callback threw TypeError: boom' } }],
    ['warn', 'sdk.log', { detail: { text: 'called with its words as arguments 3 null' } }],
  ])
})

test('the logger never throws, whatever the log does', () => {
  const sdk = new SdkLog({
    write: () => {
      throw new Error('the disk is full')
    },
  })
  for (const level of ['error', 'warn', 'info', 'debug', 'trace'] as const)
    assert.doesNotThrow(() => {
      sdk[level](['[ws]', `said at ${level}`, { body: WORDS }])
    })
})

test("secrets, access tokens, keys and the long connection's ticket are masked, in the SDK's words and in what it logs of an object", () => {
  const { lines, log } = recording()
  const sdk = new SdkLog(log)
  const url = `wss://msg-frontier.example/ws/v2?fpid=493&device_id=7&access_key=0a1b2c3d&service_id=3&ticket=9f8e7d6c`
  sdk.debug(['[ws]', `get connect config success, ws url: ${url}`])
  sdk.warn([`token ${TOKEN} has expired`])
  sdk.error([
    'request failed',
    {
      config: {
        data: JSON.stringify({ app_id: 'cli_x', app_secret: SECRET }),
        headers: { Authorization: `Bearer ${TOKEN}` },
      },
      body: { AppID: 'cli_x', AppSecret: SECRET },
    },
  ])
  const written = JSON.stringify(lines)
  for (const kept of [SECRET, TOKEN, '0a1b2c3d', '9f8e7d6c']) assert.ok(!written.includes(kept), kept)
  assert.deepEqual(lines.slice(0, 2), [
    [
      'debug',
      'sdk.log',
      {
        detail: {
          text: '[ws] get connect config success, ws url: wss://msg-frontier.example/ws/v2?fpid=493&device_id=7&access_key=***&service_id=3&ticket=***',
        },
      },
    ],
    ['warn', 'sdk.log', { detail: { text: 'token *** has expired' } }],
  ])
  assert.equal(
    masked(`{"app_secret":"${SECRET}"} AppSecret: '${SECRET}' Authorization: Bearer ${TOKEN}`),
    `{"app_secret":"***"} AppSecret: '***' Authorization: Bearer ***`,
  )
  assert.equal(masked(`Map(1) { 'app_secret' => '${SECRET}' }`), "Map(1) { 'app_secret' => '***' }")
})

test("given the App Secret, a connection's logger masks it wherever it is, whatever the shape around it: JSON in JSON, a Map, a list of keys and values, a URL-encoded address, plain words; written URL-encoded or in base64 too; an empty one masks nothing", () => {
  const { lines, log } = recording()
  const secret = 'fake/secret+8e41b7d2?'
  const encoded = [encodeURIComponent(secret), btoa(secret), Buffer.from(secret).toString('base64url')]
  assert.deepEqual(encoded, [
    'fake%2Fsecret%2B8e41b7d2%3F',
    'ZmFrZS9zZWNyZXQrOGU0MWI3ZDI/',
    'ZmFrZS9zZWNyZXQrOGU0MWI3ZDI_',
  ])
  const sdk = new SdkLog(log, secret)
  sdk.error([
    'request failed',
    { data: JSON.stringify({ body: JSON.stringify({ app_id: 'cli_x', app_secret: secret }) }) },
  ])
  sdk.error(['config', new Map([['app_secret', secret]]), ['AppSecret', secret]])
  sdk.debug([`ws url: wss://h/ws?device_id=1%26secret%3D${encodeURIComponent(secret)}`])
  sdk.warn([`app secret is ${secret}, base64 ${btoa(secret)}, base64url ${encoded[2] ?? ''}`])
  const written = JSON.stringify(lines)
  for (const kept of [secret, ...encoded]) assert.ok(!written.includes(kept), kept)
  assert.deepEqual(lines.slice(1), [
    [
      'error',
      'sdk.log',
      {
        detail: { text: 'config' },
        content: { objects: ["Map(1) { 'app_secret' => '***' }", "[ 'AppSecret', '***' ]"] },
      },
    ],
    ['debug', 'sdk.log', { detail: { text: 'ws url: wss://h/ws?device_id=1%26secret%3D***' } }],
    ['warn', 'sdk.log', { detail: { text: 'app secret is ***, base64 ***, base64url ***' } }],
  ])
  const plain = recording()
  new SdkLog(plain.log, '').warn(['nothing to mask'])
  assert.deepEqual(plain.lines, [['warn', 'sdk.log', { detail: { text: 'nothing to mask' } }]])
})

test("given the App Secret, a connection's logger masks it in base64 and base64url within other bytes, wherever it falls on base64's groups of three: the characters its bits alone make go, the one or two at either end that also carry the bytes around it stay", () => {
  const { lines, log } = recording()
  const secret = 'fake-secret-8e41b7d2??>~'
  const sdk = new SdkLog(log, secret)
  const encoded = [
    Buffer.from(`cli_ab:${secret}`).toString('base64'),
    Buffer.from(`cli_abc:${secret}`).toString('base64url'),
    Buffer.from(`cli_ab:${secret}\n`).toString('base64'),
    Buffer.from(`cli_abc:${secret}\nend`).toString('base64url'),
  ]
  assert.deepEqual(encoded, [
    'Y2xpX2FiOmZha2Utc2VjcmV0LThlNDFiN2QyPz8+fg==',
    'Y2xpX2FiYzpmYWtlLXNlY3JldC04ZTQxYjdkMj8_Pn4',
    'Y2xpX2FiOmZha2Utc2VjcmV0LThlNDFiN2QyPz8+fgo=',
    'Y2xpX2FiYzpmYWtlLXNlY3JldC04ZTQxYjdkMj8_Pn4KZW5k',
  ])
  for (const form of encoded) sdk.debug([`basic ${form}`])
  assert.deepEqual(
    lines.map((line) => line[2]),
    ['Y2xpX2FiOm***g==', 'Y2xpX2FiYzp***4', 'Y2xpX2FiOm***go=', 'Y2xpX2FiYzp***4KZW5k'].map((form) => ({
      detail: { text: `basic ${form}` },
    })),
    'a byte offset of 1 and of 2, base64 and base64url, the secret at the end and followed by more',
  )
})

test("given an App Secret whose length is no multiple of three, a connection's logger masks it in base64 and base64url at the start of a group of three with more bytes after it, where its whole encoding, which ends in what the bytes after it would carry, is not", () => {
  const { lines, log } = recording()
  const secret = 'fake-secret-8e41b7d2?>'
  const sdk = new SdkLog(log, secret)
  const encoded = [
    Buffer.from(`cli_a:${secret}\nend`).toString('base64'),
    Buffer.from(`cli_abc:x${secret}\n`).toString('base64url'),
  ]
  assert.deepEqual(encoded, [
    'Y2xpX2E6ZmFrZS1zZWNyZXQtOGU0MWI3ZDI/PgplbmQ=',
    'Y2xpX2FiYzp4ZmFrZS1zZWNyZXQtOGU0MWI3ZDI_Pgo',
  ])
  for (const form of encoded) sdk.debug([`basic ${form}`])
  assert.deepEqual(
    lines.map((line) => line[2]),
    ['Y2xpX2E6***gplbmQ=', 'Y2xpX2FiYzp4***o'].map((form) => ({ detail: { text: `basic ${form}` } })),
  )
})

test('an object the SDK logs, a request with its body, is written only while log.include_content is on, masked then too', (t) => {
  const dir = scratch(t, '')
  const host = openLog(dir, new FakeClock())
  const sdk = new SdkLog(host.bound('feishu'))
  const request = { config: { data: { content: WORDS, app_secret: SECRET } } }
  sdk.error(['request failed', request])
  host.showContent(() => true)
  sdk.error(['request failed', request])
  const [hidden, shown] = logLines(join(dir, LOG_FILE))
  assert.deepEqual(hidden, {
    time: '2026-12-09T08:00:00.000Z',
    level: 'error',
    plugin: 'feishu',
    session: null,
    event: 'sdk.log',
    detail: { text: 'request failed' },
  })
  assert.deepEqual(shown?.['detail'], {
    text: 'request failed',
    objects: [`{ config: { data: { content: '${WORDS}', app_secret: '***' } } }`],
  })
  const file = readFileSync(join(dir, LOG_FILE), 'utf8')
  assert.equal(file.split(WORDS).length, 2, 'the words once: in the line written with content on')
  assert.ok(!file.includes(SECRET))
})
