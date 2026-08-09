// `server-only` is a Next.js build-time guard: importing it from a client bundle
// is a build error. It has no runtime behaviour, and it doesn't resolve under
// vitest — which previously made every `import "server-only"` module untestable.
// Aliased in vitest.config.ts so the guard stays in the source while tests can
// still import server libs.
export {};
