const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { randomUUID } = require('node:crypto')
const monitor = require('./canaries.cjs')
const { chromium } = require('playwright')
const serve = require('./server.cjs')
const wallet = require('./wallet.cjs')

function observeWrites() {
  document.addEventListener('securitypolicyviolation', event => {
    window.obViolation(event.effectiveDirective, event.blockedURI)
  })
  function forbid(reason) {
    window.obCheck(reason)
  }
  for (const [api, reason] of [['RTCPeerConnection', 'webrtc'], ['webkitRTCPeerConnection', 'webrtc'],
                               ['WebTransport', 'webtransport']]) {
    if (api in window) {
      window[api] = new Proxy(window[api], {
        construct() {
          forbid(reason)
          throw new Error('Forbidden transport')
        }
      })
    }
  }
  if ('serviceWorker' in navigator) {
    Object.defineProperty(navigator, 'serviceWorker', {
      get() {
        forbid('service-worker')
        throw new Error('Service workers forbidden')
      }
    })
  }
  const cookie = Object.getOwnPropertyDescriptor(Document.prototype, 'cookie')
  Object.defineProperty(Document.prototype, 'cookie', {
    ...cookie, set(value) {
      forbid('cookie')
      cookie.set.call(this, value)
    }
  })
  for (const method of ['pushState', 'replaceState']) {
    const original = History.prototype[method]
    History.prototype[method] = function (...args) {
      const result = original.apply(this, args)
      if (this.state !== null) forbid('history.state')
      return result
    }
  }
  const name = Object.getOwnPropertyDescriptor(window, 'name')
  if (name?.set) {
    Object.defineProperty(window, 'name', {
      ...name, set(value) {
        name.set.call(this, value)
        if (this.name) forbid('window.name')
      }
    })
  }
  for (const [api, method, reason] of [['CacheStorage', 'open', 'cache-storage'],
                                       ['FileSystemDirectoryHandle', 'getFileHandle', 'opfs']]) {
    if (!(api in window)) continue
    const proto = window[api].prototype
    const original = proto[method]
    proto[method] = function (...args) {
      if (reason === 'cache-storage' || args[1]?.create) forbid(reason)
      return original.apply(this, args)
    }
  }
  const set = Storage.prototype.setItem
  Storage.prototype.setItem = function (key, value) {
    window.obCheck(this === localStorage ? 'localStorage' : 'sessionStorage', [String(key), String(value)])
    return set.call(this, key, value)
  }
  for (const method of ['add', 'put']) {
    const original = IDBObjectStore.prototype[method]
    IDBObjectStore.prototype[method] = function (...args) {
      window.obCheck('indexedDB', args)
      return original.apply(this, args)
    }
  }
}

async function observe(context, origin, scan, fail) {
  context.on('weberror', () => fail('page-error'))
  context.on('console', () => fail('console'))
  context.on('serviceworker', () => fail('service-worker'))
  await context.exposeFunction('obCheck', (place, value) => {
    if (['localStorage', 'sessionStorage', 'indexedDB'].includes(place)) scan(place, value)
    if (['localStorage', 'sessionStorage', 'webrtc', 'webtransport', 'service-worker', 'cookie',
         'history.state', 'window.name', 'cache-storage', 'opfs'].includes(place)) fail(place)
  })
  await context.exposeFunction('obViolation', (directive, blocked) => {
    fail(directive.includes('trusted-types') ? 'trusted-types' : 'csp')
    if (/^(https?|wss?):/.test(blocked) && new URL(blocked).origin !== origin) fail('origin')
  })
  await context.addInitScript(observeWrites)
}

// Playwright's storageState omits Blob contents. Read keys and values, including worker writes.
async function readStorage() {
  const read = request => new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  const forbidden = []
  if (localStorage.length) forbidden.push('localStorage')
  if (sessionStorage.length) forbidden.push('sessionStorage')
  if (window.name !== '') forbidden.push('window.name')
  if (history.state !== null) forbidden.push('history.state')
  if ((await caches.keys()).length) forbidden.push('cache-storage')
  const directory = await navigator.storage.getDirectory()
  if (!(await directory.entries().next()).done) forbidden.push('opfs')
  const records = []
  for (const { name } of await indexedDB.databases()) {
    records.push(name)
    const db = await read(indexedDB.open(name))
    for (const storeName of db.objectStoreNames) {
      const store = db.transaction(storeName).objectStore(storeName)
      records.push(storeName, ...store.indexNames, await Promise.all([read(store.getAllKeys()), read(store.getAll())]))
    }
    db.close()
  }
  const buffers = []
  const seen = new WeakSet()
  const data = JSON.stringify(records, (_, value) => {
    if (typeof value === 'bigint') return String(value)
    if (value === null || typeof value !== 'object') return value
    if (seen.has(value)) return
    seen.add(value)
    if (value instanceof Blob) buffers.push(value.arrayBuffer().then(bytes => new Uint8Array(bytes)))
    else if (value instanceof ArrayBuffer) buffers.push(new Uint8Array(value))
    else if (ArrayBuffer.isView(value)) buffers.push(new Uint8Array(value.buffer))
    else if (value instanceof Map || value instanceof Set) return [...value]
    else return value
  })
  return { forbidden, local: Object.entries(localStorage), session: Object.entries(sessionStorage), data, buffers: await Promise.all(buffers) }
}

async function counted(browser, run, dir, journey, out, commit, expected, app) {
  const failures = new Set()
  const fail = name => failures.add(name)
  const { plant, fresh, scan } = monitor(fail)
  const context = await browser.newContext({ serviceWorkers: 'block' })
  const { origin, server, digest } = await serve(dir, context, expected, scan, fail)
  const images = []
  const titles = []
  try {
    await observe(context, origin, scan, fail)
    await wallet(context, plant)
    const page = await context.newPage()
    page.setDefaultTimeout(3000)
    const cdp = await context.newCDPSession(page)
    // Worker violations reach Chromium's security log.
    cdp.on('Log.entryAdded', ({ entry }) => {
      if (entry.source !== 'worker' || !entry.text.includes('Content Security Policy')) return
      fail('csp')
      const url = entry.text.match(/'((?:https?|wss?):[^']+)'/)?.[1]
      if (url && new URL(url).origin !== origin) fail('origin')
    })
    cdp.on('DOMStorage.domStorageItemAdded', ({ storageId }) => {
      fail(storageId.isLocalStorage ? 'localStorage' : 'sessionStorage')
    })
    await cdp.send('DOMStorage.enable')
    cdp.on('Network.webTransportCreated', () => fail('webtransport'))
    await cdp.send('Network.enable')
    await cdp.send('Log.enable')
    async function snapshot(locked) {
      const { documents, strings } = await cdp.send('DOMSnapshot.captureSnapshot', { computedStyles: [] })
      for (const { layout, nodes } of documents) {
        const text = layout.text.concat(nodes.inputValue.value).map(i => strings[i])
        scan('screenshot', text.join(''))
      }
      if (locked) scan('dom', strings)
    }
    async function capture(locked) {
      const storage = await page.evaluate(readStorage)
      if ((await context.cookies()).length) fail('cookie')
      for (const reason of storage.forbidden) fail(reason)
      scan('localStorage', storage.local)
      scan('sessionStorage', storage.session)
      scan('indexedDB', storage.data)
      for (const bytes of storage.buffers) scan('indexedDB', Buffer.from(bytes))
      await snapshot(locked)
      titles.push(await page.title())
      images.push(await page.screenshot())
      await snapshot(locked)
    }
    const response = await page.goto(origin + '/#' + fresh())
    if (!response.ok()) throw new Error('Missing vault entry point')
    if (!await page.evaluate(() => crossOriginIsolated === true)) fail('isolation')
    let captureError
    const screenshot = () => capture(false).catch(error => { captureError = error })
    try {
      await run(page, { seed: fresh(), screenshot })
    } catch {
      fail('journey')
    }
    if (captureError) throw captureError
    await capture(true)
  } finally {
    await context.close()
    server.close()
  }

  const runId = randomUUID()
  const result = { runId, commit, app, journey, headers: digest, titles, signatures: [...failures].sort() }
  for (const image of images) scan('bundle', image)
  let manifest = JSON.stringify(result)
  scan('bundle', manifest)
  if (failures.size) {
    result.titles = []
    result.signatures = [...failures].sort()
    images.length = 0
    manifest = JSON.stringify(result)
    if (scan('bundle', manifest)) throw new Error('Unsafe proof')
  }
  const folder = path.join(out, runId)
  fs.mkdirSync(folder)
  images.forEach((image, i) => fs.writeFileSync(path.join(folder, i + '.png'), image))
  fs.writeFileSync(path.join(folder, 'verification.json'), manifest)
}

async function main([dir, script, out, commit, expected, app]) {
  const { run } = await import(pathToFileURL(script))
  if (typeof run !== 'function') throw new Error('Missing journey')
  const browser = await chromium.launch({ args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] })
  try {
    const name = path.basename(script, '.mjs')
    for (let i = 0; i < 2; i++) await counted(browser, run, dir, name, out, commit, expected, app)
  } finally {
    await browser.close()
  }
}

main(process.argv.slice(2)).catch(error => {
  // Browser errors can include page data. Only emit fixed infrastructure diagnostics.
  const reason = error.code === 'EPERM' ? 'loopback bind denied (EPERM)' :
    /browserType.launch/.test(error.message) ? 'Chromium launch failed' : 'browser or capture failed'
  console.error(reason)
  process.exit(2)
})
