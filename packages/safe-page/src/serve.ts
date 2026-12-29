import { once } from "node:events";
import { mkdtempDisposable, readdir, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, relative } from "node:path";
import { build, normalizePath } from "vite";
import { headers } from "./headers.ts";

const types: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".woff2": "font/woff2",
  ".avif": "image/avif",
};

async function buildPage(root: string) {
  await using folder = await mkdtempDisposable(join(tmpdir(), "safe-page-"));
  await build({
    root,
    configFile: false,
    envDir: false,
    publicDir: false,
    logLevel: "silent",
    build: { outDir: folder.path, assetsInlineLimit: 0 },
  });
  const files = new Map<string, Buffer>();
  for (const file of await readdir(folder.path, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!file.isFile()) continue;
    const path = join(file.parentPath, file.name);
    files.set(normalizePath(relative(folder.path, path)), await readFile(path));
  }
  return files;
}

export async function serve(root: string, port = 0, rules = headers) {
  const files = await buildPage(root);
  const server = createServer((request, response) => {
    if (request.method !== "GET" && request.method !== "HEAD") {
      response.writeHead(405, { ...rules, allow: "GET, HEAD" }).end();
      return;
    }
    const path = request.url?.split("?", 1)[0] ?? "";
    const file = path === "/" ? "index.html" : path.slice(1);
    const body = files.get(file);
    if (!path.startsWith("/") || body === undefined) {
      response.writeHead(404, rules).end();
      return;
    }
    const extension = extname(file);
    response.writeHead(200, {
      ...rules,
      "content-type": types[extension] ?? "application/octet-stream",
      "content-length": body.length,
      "cache-control":
        extension === ".html" ? "no-cache" : "max-age=31536000, immutable",
    });
    response.end(body);
  });
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (address === null || typeof address === "string")
    throw new Error("Missing server port");
  return {
    url: `http://localhost:${address.port.toString()}/`,
    files: [...files.keys()],
    close: () => server[Symbol.asyncDispose](),
  };
}

if (import.meta.main) {
  const { url } = await serve("apps/app", 4417);
  process.stdout.write(`Open ${url}\n`);
}
