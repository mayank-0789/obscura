const { randomBytes } = require('node:crypto')
const { serialize } = require('node:v8')
const { base58 } = require('./wallet.cjs')

module.exports = function monitor(fail) {
  const markers = new Map()
  function add(marker) {
    const prefix = marker.slice(0, 8)
    if (!markers.has(prefix)) markers.set(prefix, new Set())
    markers.get(prefix).add(marker)
  }
  function plant(bytes, text) {
    for (const value of [bytes, Buffer.from(text)]) {
      for (let i = 0; i + 8 <= value.length; i++) {
        const part = value.subarray(i, i + 8)
        add(part.toString('latin1'))
        add(part.toString('hex'))
        add([...part].join(','))
        for (const encoding of ['base64', 'base64url']) {
          // Ten complete digits survive any leading and trailing bytes.
          for (const [pad, start] of [[0, 0], [1, 2], [2, 3]]) {
            add(Buffer.concat([Buffer.alloc(pad), part]).toString(encoding).slice(start, start + 10))
          }
        }
        // Base58 has no fixed byte alignment. Include every independently encoded run.
        for (let end = i + 8; end <= value.length; end++) add(base58(value.subarray(i, end)))
      }
      add(JSON.stringify(Uint8Array.from(value)))
    }
    return text
  }
  function fresh() {
    const bytes = randomBytes(32)
    return plant(bytes, bytes.toString('hex'))
  }
  function matches(text) {
    for (let i = 0; i <= text.length - 8; i++) {
      const candidates = markers.get(text.slice(i, i + 8))
      if (candidates) {
        for (const marker of candidates) if (text.startsWith(marker, i)) return true
      }
    }
    return false
  }
  function scan(place, value) {
    if (value == null) return false
    let data
    if (Buffer.isBuffer(value)) data = value
    else if (ArrayBuffer.isView(value)) data = place === 'indexedDB' ? Buffer.from(value.buffer) : Buffer.from(value.buffer, value.byteOffset, value.byteLength)
    else if (value instanceof ArrayBuffer) data = Buffer.from(value)
    else {
      try {
        data = Buffer.from(typeof value === 'string' ? value : JSON.stringify(value))
      } catch {
        data = serialize(value)
      }
    }
    const raw = data.toString('latin1')
    const decoded = raw.replace(/%([\da-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    if (!matches(raw) && !(decoded !== raw && matches(decoded)) && !matches(decoded.toLowerCase())) return false
    fail('canary.' + place)
    return true
  }
  return { fresh, plant, scan }
}
