const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const { once } = require('node:events')
const { createHash } = require('node:crypto')

const types = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.css': 'text/css', '.wasm': 'application/wasm', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2'
}

function policy(dir, expected, fail) {
  const file = path.join(dir, 'headers.json')
  const source = fs.existsSync(file) ? fs.readFileSync(file) : null
  const digest = createHash('sha256').update(source ?? '').digest('hex')
  if (expected && digest !== expected) fail('headers.changed')
  const { common = {}, document, worker } = source ? JSON.parse(source) : {}
  const required = {
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Embedder-Policy': 'require-corp',
    'Cross-Origin-Resource-Policy': 'same-origin'
  }
  for (const [name, value] of Object.entries(required)) {
    if (!common[name]) fail('headers.missing')
    else if (common[name] !== value) fail('headers.changed')
  }
  for (const [target, csp] of Object.entries({ document, worker })) {
    if (!csp) fail('headers.missing')
    else {
      const directives = csp.split(';').map(value => value.trim())
      const rules = ["default-src 'none'", "script-src 'self' 'wasm-unsafe-eval'", "worker-src 'self'"]
      if (target === 'document') rules.push("require-trusted-types-for 'script'", 'trusted-types obscura-worker', "frame-ancestors 'none'")
      else if (csp.includes('trusted-types')) fail('headers.changed')
      if (rules.some(rule => !directives.includes(rule))) fail('headers.changed')
    }
  }
  function headers(pathname) {
    const csp = pathname.startsWith('/nimbus/') ? worker : document
    return csp ? { ...common, 'Content-Security-Policy': csp } : common
  }
  return { digest, headers }
}

module.exports = async function serve(dir, context, expected, scan, fail) {
  const { digest, headers } = policy(dir, expected, fail)
  const server = http.createServer((req, res) => {
    scan('request-url', req.url)
    scan('request-headers', req.rawHeaders)
    const body = []
    req.on('data', chunk => body.push(chunk))
    req.on('end', () => {
      scan('request-body', Buffer.concat(body))
      const pathname = new URL(req.url, origin).pathname
      const file = path.join(dir, pathname === '/' ? 'index.html' : pathname)
      const ok = !pathname.includes('/.') && fs.existsSync(file) &&
        fs.realpathSync(file).startsWith(dir + path.sep) && fs.statSync(file).isFile()
      const type = types[path.extname(file)] || 'application/octet-stream'
      res.writeHead(ok ? 200 : pathname === '/favicon.ico' ? 204 : 404, { ...headers(pathname), 'Content-Type': type })
      res.end(ok ? fs.readFileSync(file) : '')
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  await context.route('**/*', route => {
    const req = route.request()
    scan('request-url', req.url())
    scan('request-headers', req.headers())
    scan('request-body', req.postDataBuffer())
    if (new URL(req.url()).origin === origin) return route.continue()
    fail('origin')
    return route.abort()
  })
  await context.routeWebSocket('**/*', socket => {
    scan('request-url', socket.url())
    fail('origin')
    return socket.close()
  })
  context.on('response', response => {
    const url = new URL(response.url())
    if (url.origin !== origin) return
    const actual = response.headers()
    for (const [key, value] of Object.entries(headers(url.pathname))) {
      const seen = actual[key.toLowerCase()]
      if (!seen) fail('headers.missing')
      else if (seen !== value) fail('headers.changed')
    }
  })
  return { origin, server, digest }
}
