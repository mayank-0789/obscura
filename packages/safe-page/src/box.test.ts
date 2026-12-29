import { createPrivateKey, generateKeyPairSync, sign } from "node:crypto";
import { mkdtempDisposable, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BrowserContext, Page } from "playwright-core";
import { chromium } from "playwright-core";
import { expect, test, vi } from "vitest";
import { base58, person, withWallets } from "./fake-wallets.ts";
import { serve } from "./serve.ts";
import {
  openRoom,
  press,
  title,
  withClock,
  withTools,
  words,
} from "./steps.ts";

vi.setConfig({ testTimeout: 60_000 });

async function onTheParts(
  use: (page: Page) => Promise<void>,
  before?: (page: Page) => Promise<void>,
) {
  await using stack = new AsyncDisposableStack();
  vi.stubEnv("NODE_ENV", "production");
  const site = await serve("packages/safe-page/page");
  stack.defer(async () => site.close());
  const browser = await chromium.launch();
  stack.defer(async () => browser.close());
  const context = await browser.newContext();
  await withTools(context);
  const page = await context.newPage();
  await before?.(page);
  await page.goto(site.url);
  await page.waitForFunction(() => "parts" in window);
  await use(page);
}

const secret = Array.from({ length: 64 }, (_, index) => index + 1);
const bob = "50.050051 to bob";
const sample = {
  id: "a74eef3d591a9ab72fdb0c6cd61095c4866db1f46d46d8d1177b07ddfaeca5c2",
  entry:
    "b5801d179947f725c3f7bfaf7bcbf34d0837f9f1ef9383cfb915017e518177798e6620c8b75d52f15e",
};

test("the box gives back what went in, and overwrites the secret it was given", async () => {
  await onTheParts(async (page) => {
    const result = await page.evaluate(
      async ([bytes, text]) => {
        const { signal } = new AbortController();
        const given = new Uint8Array(bytes);
        const box = await window.parts.openBox(given, signal);
        const before = await box.read("payment");
        await box.write("payment", { text, paid: true });
        await box.write("other", 7);
        await box.write("other", 8);
        const again = await window.parts.openBox(new Uint8Array(bytes), signal);
        return {
          before,
          wiped: given.every((byte) => byte === 0),
          payment: await again.read("payment"),
          other: await again.read("other"),
          missing: await again.read("missing"),
        };
      },
      [secret, bob] as const,
    );
    expect(result).toEqual({
      before: undefined,
      wiped: true,
      payment: { text: bob, paid: true },
      other: 8,
      missing: undefined,
    });
  });
});

test("the open room hands over its box, who signed and a signal, and locking ends all three", async () => {
  const { address, key } = person();
  await onTheParts(
    async (page) => {
      const handed = await page.evaluate(async (who) => {
        const room = window.parts.watchRoom();
        const reached = async (step: string) =>
          new Promise<void>((done) => {
            const look = () => {
              if (room.state().step === step) done();
            };
            room.subscribe(look);
            look();
          });
        await reached("choose");
        room.choose("Phantom");
        window.fakes[0]?.answer(who);
        await reached("connected");
        const early = Object.keys(room.state());
        room.open();
        await window.fakes[0]?.sign("yes");
        await reached("open");
        const state = room.state();
        if (state.step !== "open" || state.box === undefined)
          throw new Error("no box");
        const { box, signal } = state;
        await box.write("payment", "50 to bob");
        const before = [await box.read("payment"), signal.aborted];
        const waiting = box.write("payment", "late");
        room.lock();
        return {
          early,
          before,
          address: state.address,
          aborted: signal.aborted,
          late: (
            await Promise.allSettled([
              waiting,
              box.read("payment"),
              box.write("payment", "later"),
            ])
          ).map(({ status }) => status),
          left: Object.keys(room.state()),
        };
      }, address);
      expect(handed).toEqual({
        early: ["step", "wallet", "address"],
        before: ["50 to bob", false],
        address,
        aborted: true,
        late: ["rejected", "rejected", "rejected"],
        left: ["step"],
      });
    },
    async (page) => {
      await withWallets(page, [{ name: "Phantom", keys: { [address]: key } }]);
      let visits = 0;
      await page.route("**/*", async (route) =>
        route.request().isNavigationRequest() && visits++ > 0
          ? route.abort("aborted")
          : route.continue(),
      );
    },
  );
});

test("a room whose box can't be opened hands over none", async () => {
  const { address, key } = person();
  await onTheParts(
    async (page) => {
      const state = await page.evaluate(async (who) => {
        const room = window.parts.watchRoom();
        const reached = async (step: string) =>
          new Promise<void>((done) => {
            const look = () => {
              if (room.state().step === step) done();
            };
            room.subscribe(look);
            look();
          });
        await reached("choose");
        room.choose("Phantom");
        window.fakes[0]?.answer(who);
        await reached("connected");
        crypto.subtle.deriveKey = async () => {
          throw new Error("no key");
        };
        room.open();
        await window.fakes[0]?.sign("yes");
        await reached("open");
        const open = room.state();
        return open.step === "open"
          ? { before: open.before, box: open.box, address: open.address }
          : open.step;
      }, address);
      expect(state).toEqual({ before: "trouble", box: undefined, address });
    },
    async (page) =>
      withWallets(page, [{ name: "Phantom", keys: { [address]: key } }]),
  );
});

test("an entry that was changed, cut or put under another name is refused", async () => {
  await onTheParts(async (page) => {
    const results = await page.evaluate(
      async ([bytes, text]) => {
        const { signal } = new AbortController();
        const box = await window.parts.openBox(new Uint8Array(bytes), signal);
        await box.write("a", text);
        await box.write("b", "seven to eve");
        const [one, two] = await window.tools.entries();
        if (
          !(one?.value instanceof ArrayBuffer) ||
          !(two?.value instanceof ArrayBuffer)
        )
          throw new Error("not sealed");
        const [first, second] = [one.value, two.value];
        const { put } = window.tools;
        const outcome = async () =>
          Promise.all(
            ["a", "b"].map(async (name) =>
              box.read(name).then(
                () => "opens",
                () => "refused",
              ),
            ),
          );
        const all: Record<string, unknown> = { untouched: await outcome() };
        await put(one.name, second);
        await put(two.name, first);
        all["swapped"] = await outcome();
        for (const [name, at] of [
          ["first byte", 0],
          ["a byte inside", 15],
          ["last byte", first.byteLength - 1],
        ] as const) {
          const changed = first.slice();
          const view = new Uint8Array(changed);
          view[at] = (view[at] ?? 0) ^ 1;
          await put(one.name, changed);
          await put(two.name, second);
          all[name] = (await outcome()).toSorted();
        }
        for (const [name, value] of [
          ["cut", first.slice(0, 20)],
          ["empty", new ArrayBuffer()],
          ["open text", text],
          ["nothing in it", undefined],
        ] as const) {
          await put(one.name, value);
          all[name] = (await outcome()).toSorted();
        }
        const same = await window.parts.openBox(
          new Uint8Array(bytes).fill(9),
          signal,
        );
        all["another secret"] = await same.read("a");
        return all;
      },
      [secret, bob] as const,
    );
    const oneGone = ["opens", "refused"];
    expect(results).toEqual({
      untouched: ["opens", "opens"],
      swapped: ["refused", "refused"],
      "first byte": oneGone,
      "a byte inside": oneGone,
      "last byte": oneGone,
      cut: oneGone,
      empty: oneGone,
      "open text": oneGone,
      "nothing in it": ["opens", "opens"],
      "another secret": undefined,
    });
  });
});

test("the same text never looks the same twice, and says nothing about itself", async () => {
  await onTheParts(async (page) => {
    const all = await page.evaluate(async (bytes) => {
      const { signal } = new AbortController();
      const box = await window.parts.openBox(new Uint8Array(bytes), signal);
      const seen: string[][] = [];
      for (let i = 0; i < 20; i++) {
        await box.write("opened", "same");
        for (const entry of await window.tools.entries())
          seen.push(
            [entry.name, entry.value].map((part) =>
              part instanceof ArrayBuffer
                ? String(new Uint8Array(part))
                : "open",
            ),
          );
      }
      return seen;
    }, secret);
    const [names, entries] = [all.map(([a]) => a), all.map(([, b]) => b)];
    expect(all).toHaveLength(20);
    expect(all.flat()).not.toContain("open");
    expect(new Set(names).size).toBe(1);
    const nonces = entries.map((entry) => entry?.split(",", 12).join());
    expect(new Set(nonces).size).toBe(20);
  });
});

test("a save counts only once it's really on the disk", async () => {
  await onTheParts(async (page) => {
    const result = await page.evaluate(async (bytes) => {
      const { signal } = new AbortController();
      const box = await window.parts.openBox(new Uint8Array(bytes), signal);
      await box.write("kept", 1);
      const ways: unknown[] = [];
      let saved = "";
      const { wrap } = window.tools;
      wrap(IDBDatabase.prototype, "transaction", (call, [, mode, options]) => {
        ways.push(mode, options);
        return call();
      });
      wrap(IDBObjectStore.prototype, "put", (call) => {
        const request = call();
        if (request instanceof IDBRequest)
          request.addEventListener("success", () => {
            saved = "the request said yes";
            request.transaction?.abort();
          });
        return request;
      });
      const outcome = await box.write("kept", 2).then(
        () => "saved",
        () => "not saved",
      );
      return { saved, outcome, kept: await box.read("kept"), ways };
    }, secret);
    expect(result).toEqual({
      saved: "the request said yes",
      outcome: "not saved",
      kept: 1,
      ways: [
        "readwrite",
        { durability: "strict" },
        "readonly",
        { durability: "strict" },
      ],
    });
  });
});

test("its key can't be taken out, and once it's stopped it reads and writes nothing more", async () => {
  await onTheParts(async (page) => {
    const result = await page.evaluate(async (bytes) => {
      const extractable: unknown[] = [];
      window.tools.wrap(crypto.subtle, "deriveKey", (call, input) => {
        extractable.push(input[3]);
        return call();
      });
      const stop = new AbortController();
      const box = await window.parts.openBox(
        new Uint8Array(bytes),
        stop.signal,
      );
      await box.write("kept", 1);
      const late = [box.write("kept", 2), box.read("kept")];
      stop.abort();
      const { signal } = new AbortController();
      const again = [box.write("kept", 3, signal), box.read("kept")];
      const all = await Promise.allSettled([...late, ...again]);
      const fresh = await window.parts.openBox(new Uint8Array(bytes), signal);
      return {
        late: all.map(({ status }) => status),
        kept: await fresh.read("kept"),
        extractable,
      };
    }, secret);
    expect(result).toEqual({
      late: ["rejected", "rejected", "rejected", "rejected"],
      kept: 1,
      extractable: [false, false],
    });
  });
});

test("a read that's stopped at any moment gives back nothing", async () => {
  await onTheParts(async (page) => {
    const results = await page.evaluate(async (bytes) => {
      const box = await window.parts.openBox(
        new Uint8Array(bytes),
        new AbortController().signal,
      );
      await box.write("kept", 1);
      let stop = new AbortController();
      let moment = "";
      const { wrap } = window.tools;
      wrap(IDBObjectStore.prototype, "get", (call) => {
        const request = call();
        if (moment === "found" && request instanceof IDBRequest)
          request.addEventListener("success", () => stop.abort());
        return request;
      });
      wrap(crypto.subtle, "decrypt", async (call) => {
        const plain = await call();
        if (moment === "opened") stop.abort();
        return plain;
      });
      const outcomes: string[] = [];
      for (moment of ["never", "found", "opened"]) {
        stop = new AbortController();
        const one = await window.parts.openBox(
          new Uint8Array(bytes),
          stop.signal,
        );
        const [read] = await Promise.allSettled([one.read("kept")]);
        outcomes.push(read.status);
      }
      return outcomes;
    }, secret);
    expect(results).toEqual(["fulfilled", "rejected", "rejected"]);
  });
});

test("a box sealed by the first version still opens", async () => {
  await onTheParts(async (page) => {
    const kept = await page.evaluate(
      async ([bytes, name, sealed]) => {
        const [id, entry] = [name, sealed].map((hex) =>
          Uint8Array.from(hex.match(/../g) ?? [], (pair) =>
            Number.parseInt(pair, 16),
          ),
        );
        if (id === undefined || entry === undefined) throw new Error("no box");
        const { signal } = new AbortController();
        const box = await window.parts.openBox(new Uint8Array(bytes), signal);
        const empty = await box.read("opened");
        await box.write("other", 1);
        await window.tools.put(id.buffer, entry.buffer);
        return [empty, await box.read("opened")];
      },
      [secret, sample.id, sample.entry] as const,
    );
    expect(kept).toEqual([undefined, 1804151530000]);
  });
});

test("only a signature by the address itself, for exactly this message, is accepted", async () => {
  const order = 2n ** 252n + 27742317777372353535851937790883648493n;
  const cases: [string, boolean, string, number[], number[]][] = [];
  const add = (
    name: string,
    right: boolean,
    address: string,
    message: Uint8Array,
    signature: Uint8Array,
  ) => cases.push([name, right, address, [...message], [...signature]]);
  const message = new TextEncoder().encode("one message");
  const withZeros = (() => {
    for (;;) {
      const pair = generateKeyPairSync("ed25519");
      const raw = pair.publicKey
        .export({ format: "der", type: "spki" })
        .subarray(-32);
      if (raw[0] === 0) return { raw, key: pair.privateKey };
    }
  })();
  for (let i = 0; i < 20; i++) {
    const { address, key } = person();
    const signer = createPrivateKey({
      key: Buffer.from(key),
      format: "der",
      type: "pkcs8",
    });
    const signature = sign(null, message, signer);
    add("real", true, address, message, signature);
    add("other address", false, person().address, message, signature);
    add("other message", false, address, message.slice(1), signature);
    const altered = Uint8Array.from(signature);
    let high = 0n;
    for (const byte of altered.subarray(32).toReversed())
      high = high * 256n + BigInt(byte);
    high += order;
    for (let at = 32; at < 64; at++, high /= 256n)
      altered[at] = Number(high % 256n);
    add("altered by the order", false, address, message, altered);
    add("short", false, address, message, signature.subarray(1));
    add("long", false, address, message, Buffer.concat([signature, message]));
  }
  const zeros = sign(null, message, withZeros.key);
  const address = base58(withZeros.raw);
  expect(address.startsWith("1")).toBe(true);
  add("a key that starts with zero", true, address, message, zeros);
  add("spelled with one 1 more", false, `1${address}`, message, zeros);
  add("spelled with one 1 less", false, address.slice(1), message, zeros);
  for (const odd of ["", "0", "l".repeat(43), "z".repeat(44), "é", "1"])
    add(`"${odd}"`, false, odd, message, zeros);
  await onTheParts(async (page) => {
    const results = await page.evaluate(
      async (all) =>
        Promise.all(
          all.map(async ([, , one, text, bytes]) =>
            window.parts.isFrom(
              one,
              new Uint8Array(text),
              new Uint8Array(bytes),
            ),
          ),
        ),
      cases,
    );
    expect(cases.map(([name], index) => [name, results[index]])).toEqual(
      cases.map(([name, right]) => [name, right]),
    );
  });
});

async function everyFile(folder: string): Promise<string[]> {
  const files = await readdir(folder, { recursive: true, withFileTypes: true });
  return files
    .filter((file) => file.isFile())
    .map((file) => join(file.parentPath, file.name));
}

test("after a restart the room remembers, and nothing in the whole browser folder says whose it is", async () => {
  await using stack = new AsyncDisposableStack();
  vi.stubEnv("NODE_ENV", "production");
  const site = await serve("apps/app");
  stack.defer(async () => site.close());
  const folder = stack.use(await mkdtempDisposable(join(tmpdir(), "disk-")));
  const { address, key } = person();
  const opened = new Date("2027-03-04T09:12:10Z");
  const start = async (
    time: Date,
    use: (page: Page, context: BrowserContext) => Promise<void>,
  ) => {
    const context = await chromium.launchPersistentContext(folder.path, {
      channel: "chromium",
      timezoneId: "Asia/Kolkata",
    });
    await withClock(context, time);
    const page = await context.newPage();
    await withWallets(page, [{ name: "Phantom", keys: { [address]: key } }]);
    await page.goto(site.url);
    await use(page, context);
    await context.close();
  };
  let signature = Buffer.alloc(0);
  await start(opened, async (page) => {
    await openRoom(page, address);
    const [asked] = await page.evaluate(() => window.signed);
    signature = sign(
      null,
      Buffer.from(asked?.message ?? ""),
      createPrivateKey({ key: Buffer.from(key), format: "der", type: "pkcs8" }),
    );
    await press(page, "Lock");
    await title(page, "Which wallet is yours?");
    await page.evaluate(async () => {
      const opening = indexedDB.open("control");
      opening.addEventListener("upgradeneeded", () => {
        opening.result.createObjectStore("open").put("planted 50 to bob", 1);
      });
      await new Promise((done) => {
        opening.addEventListener("success", done);
      });
    });
  });
  const found = async (needle: Uint8Array | string) => {
    const hits: string[] = [];
    for (const file of await everyFile(folder.path))
      if ((await readFile(file)).includes(needle)) hits.push(file);
    return hits;
  };
  expect(await found("planted 50 to bob")).not.toEqual([]);
  expect(await found(address)).toEqual([]);
  expect(await found(address.slice(0, 12))).toEqual([]);
  expect(await found(signature)).toEqual([]);
  expect(await found(signature.toString("base64"))).toEqual([]);
  expect(await found(signature.toString("hex"))).toEqual([]);
  const inOurData = async (needle: string) =>
    (await found(needle)).filter((file) =>
      /IndexedDB|Local Storage|Session Storage/.test(file),
    );
  expect(await inOurData("obscura")).not.toEqual([]);
  for (const word of ["Phantom", "opened", opened.getTime().toString()])
    expect(await inOurData(word)).toEqual([]);
  await start(new Date("2027-03-04T10:12:10Z"), async (page) => {
    await openRoom(page, address);
    expect(await words(page)).toContain(
      "You last opened it here on 4 March 2027 at 14:42.",
    );
  });
});
