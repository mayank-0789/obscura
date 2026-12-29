const text = new TextEncoder();

const hkdf = (use: string) => ({
  name: "HKDF",
  hash: "SHA-256",
  salt: new Uint8Array(),
  info: text.encode(`obscura/1/${use}`),
});

const gcm = (iv: BufferSource, id: ArrayBuffer) => ({
  name: "AES-GCM",
  iv,
  additionalData: id,
});

const settled = async (target: EventTarget, good: string, bad: string) =>
  new Promise((resolve, reject) => {
    target.addEventListener(good, resolve);
    target.addEventListener(bad, reject);
  });

async function run<T>(
  mode: IDBTransactionMode,
  signal: AbortSignal,
  use: (store: IDBObjectStore) => IDBRequest<T>,
) {
  const opening = indexedDB.open("obscura", 1);
  opening.addEventListener("upgradeneeded", () =>
    opening.result.createObjectStore("box"),
  );
  await settled(opening, "success", "error");
  const db = opening.result;
  try {
    signal.throwIfAborted();
    const transaction = db.transaction("box", mode, { durability: "strict" });
    const request = use(transaction.objectStore("box"));
    const stop = () => {
      if (request.readyState === "pending") transaction.abort();
    };
    signal.addEventListener("abort", stop);
    await settled(transaction, "complete", "abort").finally(() =>
      signal.removeEventListener("abort", stop),
    );
    return request.result;
  } finally {
    db.close();
  }
}

export async function openBox(
  secret: Uint8Array<ArrayBuffer>,
  signal: AbortSignal,
) {
  const { subtle } = crypto;
  const root = await subtle.importKey("raw", secret, "HKDF", false, [
    "deriveKey",
    "deriveBits",
  ]);
  secret.fill(0);
  signal.throwIfAborted();
  const aes = { name: "AES-GCM", length: 256 };
  const key = await subtle.deriveKey(hkdf("seal"), root, aes, false, [
    "encrypt",
    "decrypt",
  ]);
  const idOf = async (name: string) =>
    subtle.deriveBits(hkdf(`name/${name}`), root, 256);

  return {
    async read(name: string): Promise<unknown> {
      const id = await idOf(name);
      const entry: unknown = await run("readonly", signal, (store) =>
        store.get(id),
      );
      if (entry === undefined) return undefined;
      if (!(entry instanceof ArrayBuffer)) throw new TypeError("Damaged entry");
      const [nonce, sealed] = [entry.slice(0, 12), entry.slice(12)];
      const plain = await subtle.decrypt(gcm(nonce, id), key, sealed);
      signal.throwIfAborted();
      return JSON.parse(new TextDecoder().decode(plain));
    },
    async write(name: string, value: unknown, limit = signal) {
      const id = await idOf(name);
      const nonce = crypto.getRandomValues(new Uint8Array(12));
      const plain = text.encode(JSON.stringify(value));
      const sealed = await subtle.encrypt(gcm(nonce, id), key, plain);
      const entry = await new Blob([nonce, sealed]).arrayBuffer();
      const stop = AbortSignal.any([signal, limit]);
      await run("readwrite", stop, (store) => store.put(entry, id));
    },
  };
}
