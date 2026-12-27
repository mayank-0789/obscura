const { generateKeyPairSync, sign } = require('node:crypto')

function base58(bytes) {
  let n = BigInt('0x' + bytes.toString('hex'))
  let result = ''
  for (; n; n /= 58n) result = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'[Number(n % 58n)] + result
  for (const byte of bytes) {
    if (byte !== 0) break
    result = '1' + result
  }
  return result
}

// Only public data and the message-signing interface cross into the browser.
module.exports = async function install(context, plant) {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const bytes = Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url')
  await context.exposeFunction('obSignMessage', message => {
    const signature = sign(null, Buffer.from(message), privateKey)
    plant(signature, base58(signature))
    return [...signature]
  })
  await context.addInitScript(({ address, bytes }) => {
    const chains = ['solana:devnet']
    const account = { address, publicKey: Uint8Array.from(bytes), chains, features: ['solana:signMessage'] }
    const listeners = new Set()
    let accounts = []
    function change(next) {
      accounts = next
      for (const listener of listeners) listener({ accounts })
      return { accounts }
    }
    const wallet = {
      name: 'Obscura Test', version: '1.0.0', chains,
      icon: 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"/>',
      get accounts() { return accounts },
      features: {
        'standard:connect': { version: '1.0.0', connect: async () => change([account]) },
        'standard:disconnect': { version: '1.0.0', disconnect: async () => { change([]) } },
        'standard:events': { version: '1.0.0', on(event, listener) {
          if (event === 'change') listeners.add(listener)
          return () => listeners.delete(listener)
        } },
        'solana:signMessage': { version: '1.0.0', async signMessage(...inputs) {
          return Promise.all(inputs.map(async ({ account: signer, message }) => {
            if (!accounts.includes(signer)) throw new Error('Wallet disconnected')
            const signature = Uint8Array.from(await window.obSignMessage([...message]))
            return { signedMessage: message, signature }
          }))
        } }
      }
    }
    const register = api => api.register(wallet)
    addEventListener('wallet-standard:app-ready', event => register(event.detail))
    dispatchEvent(new CustomEvent('wallet-standard:register-wallet', { detail: register }))
  }, { address: base58(bytes), bytes: [...bytes] })
}

module.exports.base58 = base58
