import { spawn } from "node:child_process";
import { once } from "node:events";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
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
    "words outside a part, in a row of buttons",
    "tsc",
    "TS2747",
    'import { Buttons } from "@obscura/look"; export const view = <Buttons>Words</Buttons>;',
  ],
  [
    "words outside a part, in a row of actions",
    "tsc",
    "TS2322",
    'import { Actions } from "@obscura/look"; export const view = <Actions>{["Words"]}</Actions>;',
  ],
  [
    "words outside a part, in the house",
    "tsc",
    "TS2747",
    'import { House } from "@obscura/look"; export const view = <House place="room"><></>Words</House>;',
  ],
  [
    "a tag name kept in a variable",
    "tsc",
    "TS2786",
    'const Tag = "button"; export const view = <Tag />;',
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
  ["a Sass file", "oxlint", restricted, 'import "./own.scss";'],
  ["react-dom", "oxlint", restricted, 'import "react-dom";'],
  [
    "a way into the package's own files",
    "oxlint",
    restricted,
    'import { jsx } from "../../packages/look/src/jsx-runtime.ts"; export { jsx };',
  ],
  [
    "writing amounts by hand, which ignores hiding",
    "oxlint",
    restricted,
    'import { formatUsdc } from "@obscura/money"; export { formatUsdc };',
  ],
  [
    "a way into the money package's own files",
    "oxlint",
    restricted,
    'import { formatUsdc } from "../../packages/money/src/money.ts"; export { formatUsdc };',
  ],
  [
    "the document global",
    "oxlint",
    "no-restricted-globals",
    "export const body = document.body;",
  ],
  [
    "the document taken out of the window",
    "oxlint",
    "no-restricted-globals",
    "const { document: page } = window; export const body = page.body;",
  ],
  [
    "the document taken out of globalThis",
    "oxlint",
    "no-restricted-globals",
    "const { document: page } = globalThis; export const body = page.body;",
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
  },
);

const shell = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>NAME</title>
  </head>
  <body>
    <div id="app">
      <p>
        Nothing here yet? Load this page again. If that doesn't help, turn on
        JavaScript for this page.
      </p>
    </div>
    <script type="module" src="FILE"></script>
  </body>
</html>
`;
const settings = (base: string) => `{
  "extends": "${base}",
  "include": ["."],
  "exclude": []
}
`;

async function gaps(cwd: string, typecheck = manifest.scripts.typecheck) {
  const found: string[] = [];
  const read = async (file: string) =>
    fs.readFile(join(cwd, file), "utf8").catch(() => "");
  const projects = ["packages/look/page"];
  for await (const folder of fs.glob("apps/*", { cwd })) projects.push(folder);
  for (const folder of projects) {
    const base = relative(folder, "packages/look/screen.json");
    if ((await read(join(folder, "tsconfig.json"))) !== settings(base))
      found.push(`${folder}: own settings`);
    if (!typecheck.split(" && ").includes(`tsc --noEmit -p ${folder}`))
      found.push(`${folder}: not type-checked`);
  }
  const files = fs.glob(
    "{apps,packages/look/page}/**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts,html,css,pcss,postcss,scss,sass,less,styl,stylus}",
    { cwd, exclude: ["**/node_modules/**"] },
  );
  for await (const file of files) {
    const source = await read(file);
    const plain = source
      .replace(/(?<=<title>)[\w ]+(?=<)/, "NAME")
      .replace(/(?<=src=")\.\/(?:\w+\/)*\w+\.tsx(?=")/, "FILE");
    const later = /\bimport\s*(?:\/\*[^]*?\*\/\s*|\/\/.*\s*)*\(/;
    const fine = file.endsWith(".html")
      ? plain === shell
      : !/ss$|styl(?:us)?$/.test(file) &&
        !later.test(source) &&
        !/(?:oxlint|eslint)-disable/.test(source);
    if (!fine) found.push(file);
  }
  return found.toSorted();
}

test("every app is checked as a screen, and nothing in it loads code later or turns the checks off", async () => {
  expect(await gaps(".")).toEqual([]);
  await using folder = await temporary();
  const page = "packages/look/page";
  const checked = `tsc --noEmit -p ${page} && tsc --noEmit -p ${app}`;
  await fs.writeFile(await screen(folder.path), clean);
  await fs.mkdir(join(folder.path, page), { recursive: true });
  const right: Record<string, string> = {
    [app]: settings("../../packages/look/screen.json"),
    [page]: settings("../screen.json"),
  };
  for (const [project, text] of Object.entries(right))
    await fs.writeFile(join(folder.path, project, "tsconfig.json"), text);
  const html = shell.replace("NAME", "Obscura").replace("FILE", "./screen.tsx");
  await fs.writeFile(join(folder.path, app, "index.html"), html);
  expect(await gaps(folder.path, checked)).toEqual([]);
  for (const command of [`${checked}le`, `${checked} --noCheck`, "tsc"])
    expect(await gaps(folder.path, command)).toContain(
      `${app}: not type-checked`,
    );
  for (const [project, text] of Object.entries(right)) {
    const file = join(folder.path, project, "tsconfig.json");
    for (const wrong of [
      "{}",
      text.replace('["."]', '["src"]'),
      text.replace("{", '{"compilerOptions":{"jsxImportSource":"react"},'),
    ]) {
      await fs.writeFile(file, wrong);
      expect(await gaps(folder.path, checked)).toEqual([
        `${project}: own settings`,
      ]);
    }
    await fs.writeFile(file, text);
  }
  const inBody = (text: string) => html.replace("<body>", `<body>${text}`);
  const inHead = (text: string) => html.replace("<title>", `${text}<title>`);
  for (const [name, source] of [
    ["late.mts", 'export const late = import("react");'],
    ["hidden.mts", 'export const late = import /* now */ ("react");'],
    ["line.mts", 'export const late = import // now\n("react");'],
    ["quiet.js", "/* oxlint-disable */"],
    ["own.css", ""],
    ["own.stylus", ""],
    ["dist/late.js", 'import("react");'],
    ["dist/index.html", "<button>Send</button>"],
    ["words.html", inBody('<div role="status">Offline</div>')],
    ["button.html", inBody("<button>Send</button>")],
    ["inline.html", html.replace("<body>", '<body style="color: red">')],
    ["script.html", inBody("<script>1</script>")],
    ["sheet.html", inHead('<link rel="stylesheet" href="./own.pcss">')],
    ["away.html", inHead('<meta http-equiv="refresh" content="0;//x.test">')],
    ["base.html", inHead('<base href="//x.test">')],
    ["outside.html", html.replace("./screen.tsx", "../../outside/screen.tsx")],
    ["elsewhere.html", html.replace("./screen.tsx", "//x.test/screen.tsx")],
    ["silent.html", html.replace(/<p>[^]*<\/p>/, "")],
  ] as const) {
    const path = join(folder.path, app, name);
    await fs.mkdir(dirname(path), { recursive: true });
    await fs.writeFile(path, source);
    expect(await gaps(folder.path, checked)).toEqual([join(app, name)]);
    await fs.rm(path);
  }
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
