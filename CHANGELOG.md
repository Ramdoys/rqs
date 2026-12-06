# Changelog

## 0.1.0 (2026-12-06)

First release. Tracks qs 6.17.1.

- `parse`, `stringify` and `formats`, matching qs 6.17.1: same options, same
  results, same errors. `parse` runs on a Rust/WebAssembly scanner and is about 2x
  faster than qs. `stringify` is about 1.4x faster.
- `getParam(str, key)` and `parseLazy(str)` for reading a few keys without building
  the whole result. 8-15x faster than `qs.parse(str)[key]` on a 50-parameter query.
- TypeScript types that match `@types/qs`.
- `qs/lib/*` deep imports have equivalents (`rustqs/lib/utils`,
  `rustqs/lib/parse`, ...), so aliasing `qs` to rustqs in package.json works.
- Falls back to a JS port of qs's parser for custom decoders, RegExp delimiters,
  object input, lone surrogates, a modified `Object.prototype`, and runtimes that
  can't compile WASM synchronously.
- Tested on Node 18-24, Bun and Deno.
