import { serve } from "@obscura/safe-page/serve";
import { type Browser, chromium, type Page } from "playwright-core";
import { afterAll, beforeAll, expect, test, vi } from "vitest";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

let site: Awaited<ReturnType<typeof serve>>;
let browser: Browser;

beforeAll(async () => {
  vi.stubEnv("NODE_ENV", "production");
  [site, browser] = await Promise.all([
    serve("packages/look/page/changing"),
    chromium.launch(),
  ]);
});
afterAll(async () => {
  await browser.close();
  await site.close();
});

async function visit(use: (page: Page) => Promise<void>) {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 900 },
  });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(site.url);
  await page.getByRole("heading", { level: 1 }).waitFor();
  await use(page);
  await page.close();
  expect(errors).toEqual([]);
}

const pause = 520;
async function press(page: Page, name: string) {
  await page.waitForTimeout(pause);
  await page.getByRole("button", { name, exact: true }).click();
}
const pressed = async (page: Page) => page.locator("p.say").last().innerText();

const places = {
  balance: "p.amount",
  note: "p.note",
  status: "output",
  row: ".rows li:first-child button",
  terms: "dt",
  amounts: "dd",
  pay: ".pay .button",
  public: ".public",
  toggle: ".words > .link:nth-of-type(2)",
  step: ".soft",
  heading: "h2",
  label: "label",
  title: "h1",
  address: ".address",
  say: ".say:first-of-type, .address + .say",
  problem: "[role=alert]",
};
const texts = async (page: Page) =>
  page.evaluate(
    (selectors) =>
      Object.fromEntries(
        Object.entries(selectors).map(([name, selector]) => [
          name,
          [...document.querySelectorAll(selector)].map(
            (node) => node.textContent,
          ),
        ]),
      ),
    places,
  );

const lines = [
  ["$1.261112", "$1,111.261111", "$1,109.999999"],
  ["$2.372223", "$2,222.372222", "$2,219.999999"],
  ["$3.483334", "$3,333.483333", "$3,329.999999"],
  ["$4.594445", "$4,444.594444", "$4,439.999999"],
];
function expected(step: number, hidden: boolean) {
  const digits = step.toString();
  const amount = `$${digits},${digits.repeat(3)}.${digits.repeat(6)}`;
  const even = step % 2 === 0;
  const name = even ? "Maya" : "Dev";
  const secret = "Amount hidden•••";
  const signs = even ? ["plus ", "+"] : ["minus ", "−"];
  const signed = signs.map((sign) => sign + amount).join("");
  return {
    balance: [hidden ? secret : `${amount} USDC${amount}`],
    note: [
      `${hidden ? secret : amount} in your ${even ? "room" : "balance"}`,
      `Sent ${hidden ? secret : amount}`,
      ...["Went", "Gone", even ? "symbolOne" : "One", "Moved"].map(
        (verb) => `${verb} ${hidden ? secret : amount}`,
      ),
    ],
    status: [`${name} has ${hidden ? secret : amount} now`],
    row: [`${name}Sketches${hidden ? secret : signed}`],
    terms: [
      "Fees",
      even ? "Leaves your room" : "Leaves your balance",
      even ? "That wallet gets" : "Dev gets",
    ],
    amounts: lines[step - 1],
    pay: [even ? `Withdraw ${amount}` : `Send ${amount} privately`],
    public: [
      `Anyone can see this step on Solana: ${even ? "the wallet." : "how much."}`,
    ],
    toggle: [hidden ? "Show" : "Hide"],
    step: [`Step ${digits}`],
    heading: [even ? "Older" : "Latest", even ? "Neighbours" : "People"],
    label: [`Private note for ${name}`],
    title: [`Part ${digits}`],
    address: [(even ? "Ab2" : "Cd34").repeat(11)],
    say: [`${digits} of ${even ? "many" : "a few"}`],
    problem: [even ? "Too long" : "Too short"],
  };
}

async function translate(page: Page, obeys: boolean) {
  const swap = await page.evaluateHandle((asked) => {
    const root = document.querySelector("#app");
    if (root === null) throw new Error("no page");
    const found: Node[] = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walker.nextNode() !== null) {
      const marked =
        walker.currentNode.parentElement?.closest("[translate=no]");
      if (!asked || marked === null) found.push(walker.currentNode);
    }
    const read = found.map((node) => ({ node, words: node.nodeValue }));
    return () => {
      for (const { node, words } of read) {
        const translated = document.createElement("span");
        translated.textContent = words;
        node.parentNode?.replaceChild(translated, node);
      }
    };
  }, obeys);
  return async () => swap.evaluate((run) => run());
}

test.concurrent.each([
  ["at once", false],
  ["late", false],
  ["late, but leaves marked words alone", true],
])(
  "with a translator that works %s, every amount, name and word changes, hides and comes back",
  async (when, obeys) => {
    await visit(async (page) => {
      let step = 1;
      let hidden = false;
      expect(await texts(page)).toEqual(expected(step, hidden));
      for (const action of ["Change", "Hide", "Change", "Show", "Change"]) {
        const finish = await translate(page, obeys);
        if (when === "at once") await finish();
        await press(page, action);
        if (when !== "at once") await finish();
        if (action === "Change") step++;
        else hidden = !hidden;
        expect(await texts(page)).toEqual(expected(step, hidden));
      }
      const spoken = await page.locator("main").ariaSnapshot();
      expect(spoken).toContain("$4,444.444444 USDC");
      expect(spoken).toContain("$4,444.444444 in your room");
    });
  },
);

test("only amounts, names, strangers' words and what's typed are kept from being translated", async () => {
  await visit(async (page) => {
    const words = await page.evaluate(() => {
      const found: [boolean, string][] = [];
      const walker = document.createTreeWalker(
        document.querySelector("main") ?? document,
        NodeFilter.SHOW_TEXT,
      );
      while (walker.nextNode() !== null) {
        const { nodeValue, parentElement } = walker.currentNode;
        const kept = parentElement?.closest("[translate=no]") !== null;
        if (nodeValue?.trim() !== "") found.push([kept, nodeValue ?? ""]);
      }
      return found;
    });
    const never =
      /^(?:(?:plus |minus |[+−])?\$[\d,.]+(?: USDC)?|\.\d+|Dev|An|na|Sketches|Typed words|Gone|[Cd34]{4})$/u;
    expect(words.length).toBeGreaterThan(30);
    expect(words).toContainEqual([true, "Typed words"]);
    expect(words.filter(([kept, text]) => kept !== never.test(text))).toEqual(
      [],
    );
    expect(await page.getByLabel("Private note for Dev").count()).toBe(1);
  });
});

test("an amount reads the same inside words that run from right to left", async () => {
  await visit(async (page) => {
    const wrong = await page.evaluate(() => {
      const main = document.querySelector("main");
      if (main === null) throw new Error("no page");
      const nodes: Node[] = [];
      const walker = document.createTreeWalker(main, NodeFilter.SHOW_TEXT);
      while (walker.nextNode() !== null) nodes.push(walker.currentNode);
      const amounts = nodes.filter((node) =>
        /^[+−]?\$\d/u.test(node.nodeValue ?? ""),
      );
      for (const node of nodes)
        if (node.parentElement?.closest("[translate=no]") === null)
          node.nodeValue = " المبلغ الآن ";
      return {
        seen: amounts.length,
        moved: amounts
          .map((node) => {
            const words = node.nodeValue ?? "";
            const spots = Array.from(words, (_, at) => {
              const range = document.createRange();
              range.setStart(node, at);
              range.setEnd(node, at + 1);
              return range.getBoundingClientRect().left;
            });
            return { words, spots };
          })
          .filter(({ spots }) =>
            spots.some((spot, at) => spot <= (spots[at - 1] ?? -1)),
          )
          .map(({ words }) => words),
      };
    });
    expect(wrong.seen).toBeGreaterThan(8);
    expect(wrong.moved).toEqual([]);
  });
});

test("a click made just after a button changed doesn't count, even if the browser hands it over late", async () => {
  await visit(async (page) => {
    await page.waitForTimeout(pause);
    const pay = page.locator(".pay .button");
    const box = await pay.boundingBox();
    if (box === null) throw new Error("no button");
    await page.getByRole("button", { name: "Change" }).evaluate((node) => {
      setTimeout(() => {
        node.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        setTimeout(() => {
          const end = performance.now() + 900;
          while (performance.now() < end);
        });
      }, 50);
    });
    await page.waitForTimeout(150);
    const session = await page.context().newCDPSession(page);
    const at = {
      x: box.x + 20,
      y: box.y + 20,
      button: "left",
      clickCount: 1,
    } as const;
    await Promise.all([
      session.send("Input.dispatchMouseEvent", { type: "mousePressed", ...at }),
      session.send("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        ...at,
      }),
    ]);
    expect(await pay.innerText()).toBe("Withdraw $2,222.222222");
    expect(await pressed(page)).toBe("Pressed: nothing");
    await pay.click();
    expect(await pressed(page)).toBe("Pressed: pay");
  });
});

test("a payment whose name and note change waits again, even if the letters stay the same", async () => {
  await visit(async (page) => {
    const row = page.locator(".rows li:nth-child(2) button");
    const words = await row.textContent();
    await press(page, "Change");
    expect(await row.textContent()).toBe(words);
    await row.click();
    expect(await pressed(page)).toBe("Pressed: nothing");
    await page.waitForTimeout(pause);
    await row.click();
    expect(await pressed(page)).toBe("Pressed: same letters");
  });
});

test("a button inside a button runs alone", async () => {
  await visit(async (page) => {
    await press(page, "Inner");
    expect(await pressed(page)).toBe("Pressed: inner");
  });
});
