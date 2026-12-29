const letters = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

export function keyOf(address: string) {
  const key = new Uint8Array(32);
  for (const letter of address) {
    let carry = letters.indexOf(letter);
    if (carry < 0) return undefined;
    for (let i = 31; i >= 0; i--) {
      carry += (key[i] ?? 0) * 58;
      key[i] = carry;
      carry >>= 8;
    }
    if (carry > 0) return undefined;
  }
  const zeros = key.findIndex((byte) => byte > 0);
  return zeros === address.search(/[^1]|$/) ? key : undefined;
}

export async function isFrom(
  address: string,
  message: Uint8Array<ArrayBuffer>,
  signature: Uint8Array<ArrayBuffer>,
) {
  try {
    if (signature.length !== 64) return false;
    const raw = keyOf(address);
    if (raw === undefined) return false;
    const key = await crypto.subtle.importKey("raw", raw, "Ed25519", false, [
      "verify",
    ]);
    return await crypto.subtle.verify("Ed25519", key, signature, message);
  } catch {
    return false;
  }
}
