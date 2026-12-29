import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, test, vi } from "vitest";
import manifest from "../../package.json" with { type: "json" };

vi.setConfig({ testTimeout: 30_000 });

const lint = manifest.scripts.lint.split(" ");
const commands = {
  oxlint: [...lint.slice(1, lint.indexOf("&&")), "--format", "unix"],
  tsc: ["--noEmit", "-p", "."],
  vitest: ["run", "--config", resolve("vitest.config.ts"), "--no-cache"],
};

const execute = promisify(execFile);

async function run(tool: keyof typeof commands, files: Record<string, string>) {
  await using folder = await fs.mkdtempDisposable(join(tmpdir(), "checks-"));
  const cwd = folder.path;
  await fs.symlink(resolve("node_modules"), join(cwd, "node_modules"));
  await fs.writeFile(join(cwd, ".gitignore"), "node_modules\n");
  if (tool !== "vitest")
    await fs.copyFile("tsconfig.json", join(cwd, "tsconfig.json"));
  if (tool === "oxlint")
    await fs.copyFile(".oxlintrc.json", join(cwd, ".oxlintrc.json"));
  for (const [file, source] of Object.entries(files)) {
    const path = join(cwd, file);
    await fs.mkdir(dirname(path), { recursive: true });
    await fs.writeFile(path, source);
  }

  const log = join(cwd, "output.log");
  await using output = await fs.open(log, "w");
  const child = spawn(resolve("node_modules/.bin", tool), commands[tool], {
    cwd,
    stdio: ["ignore", output.fd, output.fd],
    env: { PATH: process.env["PATH"], TMPDIR: tmpdir(), NO_COLOR: "1" },
  });
  await once(child, "close");
  return { status: child.exitCode, output: await fs.readFile(log, "utf8") };
}

const payment = "declare function pay(): Promise<void>;";
const recipient =
  "declare function pay(recipient: string): void; declare const raw: string;";
const state = "declare const state: 'Pending' | 'Moved';";
const incomplete = state + "switch (state) { case 'Pending': break; }";
const complete =
  state + "switch (state) { case 'Pending': break; case 'Moved': break; }";
const nested = {
  "app/.oxlintrc.json": "{}",
  ".eslintignore": "app/payment.mts",
  "index.ts": "export const state = 'Pending';",
};
const amount = "declare const amount: bigint;";
const amounts =
  "declare const amounts: bigint[]; declare function pay(amount: bigint): void;";
const numberImport = (source: string) =>
  `import { decimalFixedPointToNumber as convert } from "${source}"; export { convert };`;
const stringImport = (source: string) =>
  `import { decimalFixedPointToString as convert } from "${source}"; export { convert };`;
const compared = (first: string, sign: string, second = first) =>
  `import { usdcUnits } from "${resolve("packages/money/src/money.ts")}"; const [balance, price] = [usdcUnits(5n), usdcUnits(10n)]; export const enough = ${first.replace("$", "balance")} ${sign} ${second.replace("$", "price")};`;
const imports = 'import { test, expect } from "vitest";\n';
const passing = "test('works', () => expect(true).toBe(true));";
const nodeTest =
  'import { test } from "node:test"; import assert from "node:assert/strict"; await test("works", () => assert.equal(1, 1));';

test.concurrent.each([
  [
    "an unawaited payment",
    "oxlint",
    "typescript(no-floating-promises)",
    { "payment.mts": payment + "pay();" },
    { "payment.mts": payment + "await pay();" },
  ],
  [
    "an untyped recipient passed to a payment",
    "oxlint",
    "typescript(no-unsafe-argument)",
    { "payment.mts": recipient + "pay(JSON.parse(raw));" },
    {
      "payment.mts":
        recipient +
        "const recipient: unknown = JSON.parse(raw); if (typeof recipient === 'string') pay(recipient);",
    },
  ],
  [
    "a switch missing a payment state",
    "oxlint",
    "typescript(switch-exhaustiveness-check)",
    { "payment.mts": incomplete },
    { "payment.mts": complete },
  ],
  [
    "a missing payment state under a nested Oxlint config",
    "oxlint",
    "typescript(switch-exhaustiveness-check)",
    { ...nested, "app/payment.mts": incomplete },
    { ...nested, "app/payment.mts": complete },
  ],
  [
    "a zero bigint amount treated as missing",
    "oxlint",
    "typescript(strict-boolean-expressions)",
    {
      "payment.mts":
        amount + "export const label = amount ? amount.toString() : 'missing';",
    },
    { "payment.mts": amount + "export const label = amount.toString();" },
  ],
  [
    "formatting with toFixed",
    "oxlint",
    "no-restricted-properties",
    { "payment.mts": "export const label = (1).toFixed(2);" },
    { "payment.mts": "export const label = (1n).toString();" },
  ],
  [
    "an aliased decimalFixedPointToNumber import in a payment",
    "oxlint",
    "no-restricted-imports",
    { "payment.mts": numberImport("@solana/kit") },
    { "payment.mts": stringImport("@solana/kit") },
  ],
  [
    "an aliased decimalFixedPointToNumber import in a test",
    "oxlint",
    "no-restricted-imports",
    { "pay.test.ts": numberImport("@solana/fixed-points") },
    { "pay.test.ts": stringImport("@solana/fixed-points") },
  ],
  [
    "a possibly missing list entry used as an amount",
    "tsc",
    "TS2345",
    { "payment.mts": amounts + "pay(amounts[0]);" },
    {
      "payment.mts":
        amounts +
        "const amount = amounts[0]; if (amount !== undefined) pay(amount);",
    },
  ],
  ...(["<", ">", "<=", ">="] as const).map(
    (sign) =>
      [
        `two amounts compared with ${sign}`,
        "tsc",
        "TS2469",
        { "index.mts": compared("$", sign) },
        { "index.mts": compared("$.raw", sign) },
      ] as const,
  ),
  [
    "an unknown type in a declaration file",
    "tsc",
    "TS2304",
    { "payment.d.ts": "export declare const amount: MissingType;" },
    { "payment.d.ts": "export declare const amount: bigint;" },
  ],
  [
    "a wrong argument in JavaScript",
    "tsc",
    "TS2345",
    { "index.ts": "", "payment.js": "BigInt.asUintN(64, '1');" },
    { "index.ts": "", "payment.js": "BigInt.asUintN(64, 1n);" },
  ],
  [
    "a misnamed test file",
    "oxlint",
    "no-restricted-imports",
    { "pay_test.ts": imports + passing },
    { "pay.test.ts": imports + passing },
  ],
  [
    "a misnamed node:test file",
    "oxlint",
    "no-restricted-imports",
    { "pay_test.ts": nodeTest },
    { "pay.test.ts": nodeTest },
  ],
] as const)("rejects %s", async (_, tool, diagnostic, broken, fixed) => {
  const result = await run(tool, broken);
  expect(result.output).toContain(diagnostic);
  expect(result.status).toBeGreaterThan(0);
  expect(await run(tool, fixed)).toEqual({ status: 0, output: "" });
});

test.concurrent.each([
  ["accepts a passing file", passing, 0, "1 passed"],
  [
    "rejects a failing test",
    "test('fails', () => { throw new Error('fixture failure'); });",
    1,
    "Error: fixture failure",
  ],
  [
    "rejects a test that passes only on retry",
    "let attempts = 0; test('flaky', { retry: 1 }, () => expect(++attempts).toBe(2));",
    1,
    "1 passed",
  ],
  [
    "rejects a skipped test alongside a pass",
    passing + "test.skip('skipped', () => {});",
    1,
    "1 skipped",
  ],
  [
    "rejects a broken test whose retry count stops it from running",
    passing + "test('never runs', { retry: -1 }, () => expect(1).toBe(2));",
    1,
    "1 passed (2)",
  ],
  ["rejects a todo test", "test.todo('unfinished');", 1, "1 todo"],
  [
    "rejects a focused test",
    "test('focused', { only: true }, () => {});",
    1,
    "Unexpected .only modifier",
  ],
  [
    "rejects a test that is meant to fail",
    passing +
      "test('broken', { fails: true }, () => expect(true).toBe(false));",
    1,
    "1 expected fail",
  ],
  ["rejects an empty folder", "", 1, "No test files found"],
])("Vitest %s", async (_, source, status, reason) => {
  const files = source === "" ? {} : { "sample.test.ts": imports + source };
  const result = await run("vitest", files);
  expect(result.output).toContain(reason);
  expect(result.status).toBe(status);
});

test("every downloaded package in the lockfile comes from npm", async () => {
  const lockfile = await fs.readFile("pnpm-lock.yaml", "utf8");
  expect(lockfile).not.toMatch(/\b(?:tarball|repo):/);
});

test("the workflow enables all required gates and their scripts contain commands", async () => {
  const gates = await fs.readFile("tools/workflow/gates.txt", "utf8");
  expect(gates.split("\n")).toEqual(
    expect.arrayContaining([
      "diff-check",
      "secret scan",
      "lint",
      "typecheck",
      "changed tests",
      "dependency audit",
    ]),
  );

  for (const script of ["lint", "typecheck", "test:changed"] as const) {
    expect(manifest.scripts[script]).toMatch(/\S/);
  }
});

test("a new file in any folder is type-checked", async () => {
  const { stdout } = await execute("git", [
    "ls-files",
    ":!tools/workflow",
    ":!.claude",
  ]);
  const files = stdout.split("\n");
  const folders = files
    .filter((file) => /(^|\/)package\.json$|\.[cm]?[jt]sx?$/.test(file))
    .map((file) => dirname(file));
  const strays = [...new Set(folders)].flatMap((folder) =>
    ["stray.ts", "stray.mjs"].map((name) => join(folder, name)),
  );
  await using folder = await fs.mkdtempDisposable(join(tmpdir(), "projects-"));
  for (const file of files.filter((name) => /^[^.].*\.json$/.test(name))) {
    await fs.mkdir(join(folder.path, dirname(file)), { recursive: true });
    await fs.copyFile(file, join(folder.path, file));
    if (file.endsWith("package.json")) {
      const modules = join(dirname(file), "node_modules");
      await fs.symlink(resolve(modules), join(folder.path, modules));
    }
  }
  for (const stray of strays) {
    await fs.mkdir(join(folder.path, dirname(stray)), { recursive: true });
    await fs.writeFile(join(folder.path, stray), "export {};");
  }
  const checked: string[] = [];
  for (const command of manifest.scripts.typecheck.split(" && ")) {
    const [tool = "", ...options] = command.split(" ");
    const listed = await execute(
      resolve("node_modules/.bin", tool),
      [...options, "--listFilesOnly"],
      { cwd: folder.path },
    );
    checked.push(...listed.stdout.split("\n"));
  }
  const real = await fs.realpath(folder.path);
  expect(strays.length).toBeGreaterThan(10);
  expect(strays.filter((file) => !checked.includes(join(real, file)))).toEqual(
    [],
  );
});

test("the protections for installing packages stay as agreed", async () => {
  expect(await fs.readFile("pnpm-workspace.yaml", "utf8")).toBe(`packages:
  - "apps/*"
  - "packages/*"
  - "services/*"
savePrefix: ""
minimumReleaseAge: 10080
minimumReleaseAgeIgnoreMissingTime: false
trustPolicy: no-downgrade
`);
});
