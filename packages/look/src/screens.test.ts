import { spawn } from "node:child_process";
import { once } from "node:events";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { expect, test, vi } from "vitest";
import manifest from "../../../package.json" with { type: "json" };

vi.setConfig({ testTimeout: 30_000 });

const lint = manifest.scripts.lint.split(" ");
const app = "apps/sample";
const commands = {
  oxlint: [...lint.slice(1, lint.indexOf("&&")), "--format", "unix"],
  tsc: ["--noEmit", "-p", app],
};
type Tool = keyof typeof commands;

async function temporary() {
  const folder = await fs.mkdtempDisposable(join(tmpdir(), "screens-"));
  await fs.writeFile(join(folder.path, "package.json"), '{"type":"module"}');
  await fs.symlink(resolve("node_modules"), join(folder.path, "node_modules"));
  await fs.writeFile(join(folder.path, ".gitignore"), "node_modules\n");
  return folder;
}

async function run(tool: Tool, cwd: string, args = commands[tool]) {
  const log = join(cwd, "output.log");
  await using output = await fs.open(log, "w");
  const child = spawn(resolve("node_modules/.bin", tool), args, {
    cwd,
    stdio: ["ignore", output.fd, output.fd],
    env: { PATH: process.env["PATH"], TMPDIR: cwd, NO_COLOR: "1" },
  });
  await once(child, "close");
  return { status: child.exitCode, output: await fs.readFile(log, "utf8") };
}

async function screen(cwd: string) {
  const folder = join(cwd, app);
  for (const [name, target] of [
    ["@obscura/look", "packages/look"],
    ["react", "packages/look/node_modules/react"],
    ["@types/react", "packages/look/node_modules/@types/react"],
  ] satisfies [string, string][]) {
    const link = join(folder, "node_modules", name);
    await fs.mkdir(dirname(link), { recursive: true });
    await fs.symlink(resolve(target), link);
  }
  await fs.copyFile(".oxlintrc.json", join(cwd, ".oxlintrc.json"));
  await fs.writeFile(
    join(folder, "tsconfig.json"),
    JSON.stringify({
      extends: resolve("packages/look/screen.json"),
      include: ["screen.tsx"],
      exclude: [],
    }),
  );
  return join(folder, "screen.tsx");
}

const button = 'import { Button } from "@obscura/look";\n';
const clean =
  button +
  `
  import { useState } from "react";
  export function Screen() {
    const [open, setOpen] = useState(false);
    return <Button onPress={() => setOpen(!open)}>{open ? "Close" : "Open"}</Button>;
  }
`;
const restricted = "no-restricted-imports";
const comment = "no-warning-comments";
const silent = { status: 0, output: "" };

test.concurrent.each([
  ["a raw button", "tsc", "TS7026", "export const view = <button />;"],
  [
    "a tag name kept in a variable",
    "tsc",
    "TS2786",
    'const Tag = "button"; export const view = <Tag />;',
  ],
  [
    "spread class and style",
    "tsc",
    "TS7026",
    'const own = { className: "own", style: { color: "red" } }; export const view = <p {...own} />;',
  ],
  [
    "raw HTML",
    "tsc",
    "TS7026",
    'export const view = <p dangerouslySetInnerHTML={{ __html: "<b>Open</b>" }} />;',
  ],
  ["a style tag", "tsc", "TS7026", "export const view = <style />;"],
  [
    "an editable box",
    "tsc",
    "TS7026",
    "export const view = <div contentEditable />;",
  ],
  [
    "createElement by name",
    "oxlint",
    restricted,
    'import { createElement } from "react"; export const view = createElement("button");',
  ],
  [
    "createElement by default import",
    "oxlint",
    restricted,
    'import React from "react"; export const view = React.createElement("button");',
  ],
  [
    "createElement by star import",
    "oxlint",
    restricted,
    'import * as React from "react"; export const view = React.createElement("button");',
  ],
  [
    "the React JSX runtime",
    "oxlint",
    restricted,
    'import { jsx } from "react/jsx-runtime"; export const view = jsx("button", {});',
  ],
  [
    "the React development JSX runtime",
    "oxlint",
    restricted,
    'import { jsxDEV } from "react/jsx-dev-runtime"; export { jsxDEV };',
  ],
  [
    "using our JSX runtime by hand",
    "oxlint",
    restricted,
    'import { jsx } from "@obscura/look/jsx-runtime"; export const view = jsx("button", {});',
  ],
  ["its own style file", "oxlint", restricted, 'import "./own.css";'],
  [
    "its own style file with a query",
    "oxlint",
    restricted,
    'import "./own.css?url";',
  ],
  ["react-dom", "oxlint", restricted, 'import "react-dom";'],
  [
    "the document global",
    "oxlint",
    "no-restricted-globals",
    "export const body = document.body;",
  ],
  [
    "a comment that switches the JSX source",
    "oxlint",
    comment,
    "/** @jsxImportSource react */\nexport const view = <button />;",
  ],
  [
    "a TypeScript comment that hides an error",
    "oxlint",
    comment,
    "// @ts-ignore\nexport const view = <button />;",
  ],
  [
    "a lint comment that hides an error",
    "oxlint",
    comment,
    "// oxlint-disable-next-line no-restricted-globals\nexport const body = document.body;",
  ],
] satisfies [string, Tool, string, string][])(
  "rejects %s",
  async (_, tool, diagnostic, broken) => {
    await using folder = await temporary();
    const file = await screen(folder.path);
    await fs.writeFile(file, broken);
    const result = await run(tool, folder.path);
    expect(result.output).toContain(diagnostic);
    expect(result.status).toBeGreaterThan(0);
    await fs.writeFile(file, clean);
    expect(await run(tool, folder.path)).toEqual(silent);
  },
);

async function screensDisablingLint(cwd: string) {
  const files = fs.glob("{apps,packages/look/page}/**/*.{ts,tsx}", {
    cwd,
    exclude: ["**/node_modules/**"],
  });
  const disabled: string[] = [];
  for await (const path of files) {
    const file = join(cwd, path);
    if (/(?:oxlint|eslint)-disable/.test(await fs.readFile(file, "utf8")))
      disabled.push(file);
  }
  return disabled;
}

test("a blanket comment cannot turn off the comment check itself", async () => {
  await using folder = await temporary();
  const file = await screen(folder.path);
  await fs.writeFile(
    file,
    "/* oxlint-disable */\nexport const body = document.body;",
  );
  expect(await screensDisablingLint(folder.path)).toEqual([file]);
  await fs.writeFile(file, clean);
  expect(await screensDisablingLint(folder.path)).toEqual([]);
  expect(await run("oxlint", folder.path)).toEqual(silent);
  expect(await screensDisablingLint(".")).toEqual([]);
});

test("a screen with state and a shared Button passes both tools", async () => {
  await using folder = await temporary();
  await fs.writeFile(await screen(folder.path), clean);
  expect(await run("tsc", folder.path)).toEqual(silent);
  expect(await run("oxlint", folder.path)).toEqual(silent);
});

test("document is still a type error in money", async () => {
  await using folder = await temporary();
  const file = join(folder.path, "packages/money/src/check.ts");
  await fs.mkdir(dirname(file), { recursive: true });
  await fs.copyFile("tsconfig.json", join(folder.path, "tsconfig.json"));
  await fs.writeFile(file, "export const body = document.body;");
  const result = await run("tsc", folder.path, ["--noEmit", "-p", "."]);
  expect(result.output).toContain("TS2584");
  expect(result.status).toBeGreaterThan(0);
  await fs.writeFile(file, "export const unit = 1n;");
  expect(await run("tsc", folder.path, ["--noEmit", "-p", "."])).toEqual(
    silent,
  );
});
