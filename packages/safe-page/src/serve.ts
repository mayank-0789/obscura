import { once } from "node:events";
import { createServer } from "node:http";
import { extname } from "node:path";
import { build } from "vite";
import { headers } from "./headers.ts";

const types: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".woff2": "font/woff2",
  ".avif": "image/avif",
};

async function buildPage(root: string) {
  const result = await build({
    root,
    configFile: false,
    envDir: false,
    publicDir: false,
    logLevel: "silent",
    build: { write: false, assetsInlineLimit: 0 },
  });
  if (!("output" in result)) throw new Error("Expected one build");
  const files = new Map<string, string | Uint8Array>();
  for (const file of result.output)
    files.set(file.fileName, file.type === "chunk" ? file.code : file.source);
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
    if (body === undefined) {
      response.writeHead(404, rules).end();
      return;
    }
    const extension = extname(file);
    response.writeHead(200, {
      ...rules,
      "content-type": types[extension] ?? "application/octet-stream",
      "content-length": Buffer.byteLength(body),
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
