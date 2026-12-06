# rustqs

A drop-in replacement for [qs](https://github.com/ljharb/qs) 6.17, with the parsing
done in Rust compiled to WebAssembly. Same API, same options, same output, about
twice as fast. No dependencies :)

Disclosure: This project was made with assistance of Claude 5.5 Opus Medium.

```sh
npm install rustqs
```

To swap it in for qs without touching any imports, install it under qs's name:
`npm install qs@npm:rustqs`.

```js
const qs = require('rustqs'); // or: import qs from 'rustqs'

qs.parse('user[name]=Ann&tags[]=a&tags[]=b');
// { user: { name: 'Ann' }, tags: ['a', 'b'] }

qs.stringify({ user: { name: 'Ann' } });
// 'user%5Bname%5D=Ann'
```

## Reading just a few keys

If you only need one or two parameters, skip the rest:

```js
const { getParam, parseLazy } = require('rustqs');

getParam('a=1&page=7&user[id]=4', 'page'); // '7'

const q = parseLazy(queryString);
q.get('user'); // { id: '4' }
q.keys();      // same as Object.keys(qs.parse(queryString))
```

`getParam(str, key)` gives the same result as `parse(str)[key]`, but never builds
the other keys, which makes it 8-15x faster than qs on a typical 50-parameter
query. `parseLazy` scans once and lets you read keys later. Errors from array
limits or `strictDepth` are only raised for the keys you read.

## Performance

Node 24, `npm run bench`:

| | qs | rustqs | |
|---|---:|---:|---:|
| parse, 7 params | 2.07 µs | 1.10 µs | 1.9x |
| parse, 200 params | 66.3 µs | 29.9 µs | 2.2x |
| parse, 200 nested params | 122 µs | 56.4 µs | 2.2x |
| getParam, 1 key of 52 | 17.8 µs | 1.18 µs | 15x |
| stringify, 50 keys | 11.6 µs | 8.33 µs | 1.4x |

## Compatibility

rustqs runs qs's own test suite unchanged and is fuzzed against qs for identical
results and errors. It also keeps qs's security defaults: `depth`,
`parameterLimit`, `arrayLimit` and the prototype-key guard.

Works on Node 18+, Bun and Deno. Where WASM can't be compiled at runtime (such as
Cloudflare Workers), rustqs falls back to a JS port of qs's parser.

## Development

Needs Rust 1.88+ and Node.

```sh
rustup target add wasm32-unknown-unknown
npm install
npm run build
npm test
```

How the Rust and JS sides talk to each other is described in
[docs/TAPE.md](docs/TAPE.md).

## License

BSD-3-Clause. Parts are ported from qs (BSD-3-Clause, © Nathan LaFreniere and
contributors).
