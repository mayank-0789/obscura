let link = location.hash.slice(1)
history.replaceState(null, '', location.pathname)
const input = document.querySelector('input')
const status = document.querySelector('output')
const connect = document.querySelector('#connect')
const lock = document.querySelector('#lock')
const policy = trustedTypes.createPolicy('obscura-worker', {
  createScriptURL(url) {
    if (url !== '/nimbus/worker.js') throw new Error('Unexpected worker')
    return url
  }
})
let wallet, worker, seed, signature
const api = { register(w) { wallet = w } }
addEventListener('wallet-standard:register-wallet', event => event.detail(api))
dispatchEvent(new CustomEvent('wallet-standard:app-ready', { detail: api }))

connect.onclick = async () => {
  seed = input.value
  input.value = ''
  if (!link || !seed) return
  const { accounts: [account] } = await wallet.features['standard:connect'].connect()
  const message = new TextEncoder().encode('Unlock vault')
  const [signed] = await wallet.features['solana:signMessage'].signMessage({ account, message })
  signature = signed.signature
  const key = await crypto.subtle.importKey('raw', account.publicKey, 'Ed25519', false, ['verify'])
  if (!await crypto.subtle.verify('Ed25519', key, signature, message)) return
  worker = new Worker(policy.createScriptURL('/nimbus/worker.js'), { type: 'module' })
  worker.onmessage = async () => {
    status.value = 'Unlocked'
    lock.disabled = false
  }
}
lock.onclick = async () => {
  worker.terminate()
  await wallet.features['standard:disconnect'].disconnect()
  link = seed = signature = undefined
  status.value = 'Locked'
  lock.disabled = true
}
