# The token tape (format v2, magic `RSTQ`)

This is how the Rust core hands its results to JavaScript. The layout is defined
in [`crates/rustqs-core/src/tape.rs`](../crates/rustqs-core/src/tape.rs) and mirrored in
[`js/src/tape.ts`](../js/src/tape.ts). If you change one, change the other and bump
the magic number.

Everything here targets qs 6.17.1, the version pinned in `package.json`. The Rust
test corpus is generated from that copy of qs.

## Who does what

The core does all the work that is pure string processing, in one pass, without
creating any JS strings:

- splitting on the delimiter while honouring `parameterLimit` (with `String#split`'s
  odd limit semantics), `ignoreQueryPrefix`, and `charsetSentinel`
- finding where each part splits into key and value (`]=` beats `=`)
- percent-decoding in utf-8 or iso-8859-1, including qs's all-or-nothing fallback
- the `allowDots` rewrite, bracket segmentation, `depth` and `strictDepth`
- the prototype-key guard, `decodeDotInKeys`, and deciding which branch of qs's
  `parseObject` each segment would take
- grouping pairs that share a key

JavaScript does the parts that need real objects: combining values within a group
(`duplicates`, `combine`), `null` versus `''` for keys without `=`, comma lists, the
array-limit errors, overflow objects, `merge`, `compact`, and throwing errors in the
same order qs would.

## Memory

A WASM instance owns three buffers. They are Rust `Vec`s that keep their capacity
between calls, so once they've grown to fit your traffic a parse allocates nothing.

```
input    u8   the query string as UTF-8, written by JS
scratch  u8   bytes that changed during decoding or rewriting
tape     u32  a header, then one record per pair
```

Strings aren't copied to cross the boundary. Every string reference points either
into the input (when the bytes needed no changes) or into scratch. If the whole input
is ASCII, byte offsets are also UTF-16 offsets, so JS can build those strings with
`str.slice()` and skip decoding entirely.

Scratch never needs more than twice the input: an `allowDots` rewrite adds one byte
per dot, and iso-8859-1 escapes shrink from three bytes to at most two.

## Header

Eight words.

| word | contents |
|---|---|
| 0 | magic, `0x51545352` (the bytes `RSTQ`) |
| 1 | status: 0 ok, 1 parameter limit exceeded, 2 input too large, 3 unsupported options (use the JS parser) |
| 2 | number of pair records |
| 3 | flags, see below |
| 4 | tape length in words, header included |
| 5 | bytes used in scratch |
| 6 | an upper bound on the length of any array qs or rustqs creates for this input, internal ones included: the largest explicit index plus one, plus every value, segment and pair, plus 2. `0xFFFFFFFF` when it can't be bounded. JS uses it to check for inherited index properties |
| 7 | reserved |

Header flags:

| flag | value | meaning |
|---|---|---|
| `HF_NESTED` | 1 | some live pair isn't a single plain name. When this is clear, JS can skip segment handling altogether |
| `HF_CHARSET_ISO` | 2 | the effective charset (after the sentinel) is iso-8859-1 |
| `HF_INPUT_ASCII` | 4 | the input is pure ASCII |
| `HF_DEAD_SEEN` | 8 | at least one pair was dropped or marked dead |

## Pair records

Records follow the header in input order. Each is `5 + 2*segments + 2*values` words:

```
w0      segment count (low 16 bits) and PF_* flags (high 16 bits)
w1      value count
w2      group: the index of the first pair with the same decoded key
w3, w4  the full decoded key, as a string ref
then    one 2-word segment ref per segment
then    one 2-word string ref per value (more than one only for comma lists)
```

Pair flags:

| flag | bit | meaning |
|---|---|---|
| `PF_EMPTY_BRACKET` | 16 | the two characters before the split `=` are `[]`, qs's `isEmptyBracketKey` |
| `PF_NO_VALUE` | 17 | the part had no `=`. The value count is 0 |
| `PF_DEAD` | 18 | the key was empty or blocked by the prototype guard. No segments, and the value refs point at undecoded input. Only emitted under `throwOnLimitExceeded`, because these pairs can still trip array-limit errors in qs |
| `PF_DEPTH_EXCEEDED` | 19 | `strictDepth` was violated. JS throws when it reaches this pair |
| `PF_INDEX_KEY` | 20 | the key is a canonical array index (0 to 4294967294). qs walks `Object.keys(tempObj)`, which lists those first in ascending order, so JS has to as well |

Grouping takes the place of the `tempObj[key]` dictionary qs builds. JS keeps the
values in an array indexed by group, and only creates the key string once per group.
The hash is seeded from `Math.random()` when the module loads (`rustqs_seed`), so an
attacker can't precompute colliding keys. `parameterLimit` caps the worst case anyway.

## String and segment refs

Two words each:

```
w0  byte offset (for KIND_INDEX, the array index instead)
w1  bit 31      the bytes are in scratch rather than the input
    bits 28-30  segment kind (always 0 for keys and values)
    bit 27      every byte is ASCII
    bits 0-26   length (so the input is capped at 128 MiB)
```

A segment's bytes are its name with the wrapping brackets removed, after
`decodeDotInKeys`. The kind records which branch qs's `parseObject` takes for it:

| kind | id | what qs does |
|---|---|---|
| `NAMED` | 0 | `obj[name] = leaf` |
| `PUSH` | 1 | `[]` with `parseArrays`: `combine([], leaf)`, or `[]` under `allowEmptyArrays` |
| `INDEX` | 2 | `obj = []; obj[index] = leaf`, for an index below `arrayLimit` |
| `INDEX_STR` | 3 | the same for an index of 2^32-1 or more, which only happens with `arrayLimit: Infinity` |
| `OVERFLOW` | 4 | an index at or above `arrayLimit`: throw, or assign and mark the object as overflowed |
| `ZERO` | 5 | `[]` with `parseArrays: false`: `obj[0] = leaf` |
| `PROTO` | 6 | the name `__proto__`, reachable with `allowPrototypes` or `plainObjects`: an empty object |
| `MAYBE_INDEX` | 7 | an all-digit name above 2^53. Whether qs treats it as an index depends on how JS prints floats, so JS decides. This keeps float formatting out of the WASM binary |

## Example

`a[b][]=1&c=x%20y` with default options. `crates/rustqs-core/tests/layout.rs` checks
this exact tape.

```
header  RSTQ 0 2 (NESTED|ASCII) 30 3 10 0
pair 0  0x00010003 1 0          3 segments, EMPTY_BRACKET, 1 value, group 0
        0 0x08000006            key   input[0..6]  "a[b][]"
        0 0x08000001            NAMED "a"
        2 0x08000001            NAMED "b"
        5 0x18000000            PUSH
        7 0x08000001            value "1"
pair 1  1 1 1                   1 segment, 1 value, group 1
        9 0x08000001            key   "c"
        9 0x08000001            NAMED "c" (same ref as the key, so this pair is flat)
        0 0x88000003            value scratch[0..3] "x y"
```

## Options

The options struct is eight words: `flags, depth, split_limit, throw_above,
array_limit, delimiter_len`, then eight delimiter bytes. JS converts qs's options
before writing them:

- `depth`: anything at or below zero (or `false`) becomes 0, qs's whole-key mode.
  `Infinity` becomes `UNLIMITED`. Fractions round up. `NaN` goes to the JS parser.
- `array_limit`: `Infinity` becomes `UNLIMITED`, fractions round up, negatives become 0.
- `split_limit`: whatever qs would pass to `String#split`, after `ToUint32`. With
  `throwOnLimitExceeded` that's `limit + 1`.
- `throw_above`: `floor(limit)` under `throwOnLimitExceeded`, otherwise `UNLIMITED`.
- The delimiter has to be 1 to 8 ASCII bytes and can't contain any of `%[]5BbDd`. qs
  splits after turning `%5B`/`%5D` into brackets, so those characters could interact
  with the delimiter. Anything else gets status 3 and the JS parser.

## Filtered parses

`rustqs_parse_only(len, name_len)` reads a top-level key from the `name_len` bytes after
the input, and skips any pair that can't contribute to `result[key]` before doing
anything else with it. It only skips a pair when that's certain: the raw key has no
`%` or `+`, doesn't start with `[`, has no dots to rewrite, and the text before its
first `[` isn't the requested name. Everything else is processed normally. `getParam`
uses this.

## When JS parses instead

The core is skipped for: a custom `decoder`, a RegExp or unsupported delimiter,
`depth: NaN`, a finite `arrayLimit` of 2^32-1 or more, non-string input, strings with
lone surrogates (TextEncoder would replace them, qs keeps them), a modified
`Object.prototype` when it could affect the result, and runtimes that don't allow
synchronous WASM compilation.

## Building the result

1. Phase 1 follows qs's `parseValues`. For each pair, build the value (handling a
   missing `=`, comma lists, `[]=` wrapping and numeric entities) and fold it into
   the group's slot using qs's `combine` and `duplicates` rules. Array-limit errors
   come out in input order.
2. If `HF_NESTED` is clear, assign one property per live group and stop.
3. Otherwise walk the groups in `Object.keys` order and place each segment chain into
   the result. Placing does what `merge(target, chain)` would do. In the two common
   cases (a plain name over a plain object, an index into an array) it does it
   directly, without building the chain first. Anything else goes through the real
   `merge`. Then `compact`, unless `allowSparse` is set.

## Security notes

- The splitter enforces `parameterLimit`, so input past the limit is never scanned.
- The prototype guard runs on decoded keys, so `%5F%5Fproto__` is caught. Blocked
  pairs are dropped before their values are decoded.
- The core blocks the 12 standard own names of `Object.prototype`. `prototype` isn't
  one of them, and qs lets it through too. qs checks the live prototype, so JS makes
  up the difference: flat results check each key with
  `Object.prototype.hasOwnProperty.call(Object.prototype, key)`, and nested results
  (or any parse where the core dropped a pair) first confirm that `Object.prototype`
  still has exactly the standard names. If it doesn't, the JS parser takes over.
- Splitting a key into segments is linear in the key's length, whatever `depth` is.
