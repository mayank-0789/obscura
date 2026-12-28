import { createReadStream } from "node:fs";
import { mkdtempDisposable, readdir } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import {
  type Browser,
  type BrowserContextOptions,
  chromium,
  type Page,
} from "playwright-core";
import { build } from "vite";

const types: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".avif": "image/avif",
  ".woff2": "font/woff2",
};
const headers = {
  "content-security-policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; require-trusted-types-for 'script'; trusted-types 'none'",
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-embedder-policy": "require-corp",
  "referrer-policy": "no-referrer",
};

export async function serve() {
  const folder = await mkdtempDisposable(join(tmpdir(), "look-"));
  await build({
    root: resolve("packages/look/page"),
    logLevel: "error",
    build: { outDir: folder.path, emptyOutDir: true, assetsInlineLimit: 0 },
  });
  const files = await readdir(folder.path, { recursive: true });
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://look").pathname.slice(1);
    const file = path === "" ? "index.html" : path;
    if (!files.includes(file)) return response.writeHead(404).end();
    response.writeHead(200, {
      ...headers,
      "content-type": types[extname(file)] ?? "application/octet-stream",
      "cache-control":
        file === "index.html" ? "no-store" : "max-age=31536000, immutable",
    });
    return createReadStream(join(folder.path, file)).pipe(response);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("port");
  return {
    url: `http://127.0.0.1:${String(address.port)}/`,
    files,
    async close() {
      server.closeAllConnections();
      server.close();
      await folder[Symbol.asyncDispose]();
    },
  };
}
export { chromium, type Browser, type BrowserContextOptions, type Page };
