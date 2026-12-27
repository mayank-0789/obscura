#!/bin/sh
set -eu
cd .claude/skills/ob-verify
node <<'JS'
const assert = require('node:assert/strict')
const { randomBytes } = require('node:crypto')
const { base58 } = require('./wallet.cjs')
const failures = []
const { plant, scan } = require('./canaries.cjs')(reason => failures.push(reason))
const key = randomBytes(64)
key.fill(0, 3, 6)
plant(key, base58(key))
for (const bytes of [key, key.subarray(3, 11), key.subarray(17, 26), key.subarray(4, 51), key.subarray(-8)]) {
  const hex = bytes.toString('hex')
  for (const value of [bytes, hex, hex.toUpperCase(), bytes.toString('base64'), bytes.toString('base64url'),
                       base58(bytes), encodeURIComponent(bytes.toString('base64')), [...bytes]]) {
    for (const sink of ['indexedDB', 'request-body', 'request-headers', 'request-url']) {
      assert.ok(scan(sink, value), sink)
      assert.equal(failures.pop(), 'canary.' + sink)
    }
  }
}
assert.equal(scan('indexedDB', Buffer.from(key.subarray(0, 7))), false)
const view = Uint8Array.from(key).subarray(17, 18)
for (const value of [view, ...[1, 2].map(n =>
  Buffer.concat([Buffer.alloc(n, 255), key.subarray(7, 15), randomBytes(1)]).toString('base64'))]) {
  assert.ok(scan('indexedDB', value))
  assert.equal(failures.pop(), 'canary.indexedDB')
}
assert.equal(scan('request-url', '/ordinary'), false)
assert.equal(failures.length, 0)
JS
