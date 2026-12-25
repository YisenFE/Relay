// The bridge's dependencies (spec §3.2 "依赖"). At run time two, each pinned at an exact version in package.json, the
// Feishu SDK at 1.78.0 (M5 decision ticket 01), which is the version installed. For the tests three more, also pinned:
// protobufjs and ws, which the local fake Feishu speaks the SDK's frames with (M5 ticket 36), the very copies the SDK
// loads, and the types of ws. That they download from the public registry is the gate's lockfile step.

import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import sdk from '@larksuiteoapi/node-sdk/package.json' with { type: 'json' }
import manifest from '../package.json' with { type: 'json' }

test('two runtime dependencies, each pinned at an exact version: the Feishu SDK at 1.78.0, the version installed, and yaml', () => {
  assert.deepEqual(manifest.dependencies, { '@larksuiteoapi/node-sdk': '1.78.0', yaml: '2.9.1' })
  assert.equal(sdk.version, '1.78.0')
})

test('three dev dependencies, each pinned at an exact version: protobufjs and ws, the copies the SDK itself loads, and the types of ws', () => {
  assert.deepEqual(manifest.devDependencies, { '@types/ws': '8.18.2', protobufjs: '7.6.6', ws: '8.23.3' })
  const ours = createRequire(import.meta.url)
  const theSdks = createRequire(ours.resolve('@larksuiteoapi/node-sdk'))
  for (const name of ['protobufjs', 'ws']) {
    assert.equal(theSdks.resolve(`${name}/package.json`), ours.resolve(`${name}/package.json`), `one copy of ${name}`)
  }
})
