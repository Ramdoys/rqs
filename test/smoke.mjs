// Runtime smoke test: node, bun and deno all run this file as-is.
//   node test/smoke.mjs | bun test/smoke.mjs | deno run --allow-read test/smoke.mjs
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const rustqs = require('../dist/index.js');
const { wasmAvailable } = require('../dist/wasm.js');

const runtime = globalThis.Bun ? `bun ${Bun.version}` : globalThis.Deno ? `deno ${Deno.version.deno}` : `node ${process.version}`;
let failed = 0;
const check = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `\n     got  ${JSON.stringify(got)}\n     want ${JSON.stringify(want)}`}`);
};

check('wasm engine loaded', wasmAvailable(), true);
check('flat', rustqs.parse('a=1&b=%C3%A9+x'), { a: '1', b: 'é x' });
check('nested', rustqs.parse('user[name]=Ann&user[tags][]=a&user[tags][]=b'), { user: { name: 'Ann', tags: ['a', 'b'] } });
check('sparse array', rustqs.parse('a[1]=b&a[3]=c'), { a: ['b', 'c'] });
check('prototype guard', rustqs.parse('__proto__[x]=1&toString=2&ok=3'), { ok: '3' });
check('depth limit', rustqs.parse('a[b][c][d][e][f][g]=1'), { a: { b: { c: { d: { e: { f: { '[g]': '1' } } } } } } });
check('stringify', rustqs.stringify({ a: { b: ['x y', 'é'] } }), 'a%5Bb%5D%5B0%5D=x%20y&a%5Bb%5D%5B1%5D=%C3%A9');
check('getParam', rustqs.getParam('q=1&page=7&user[id]=4', 'user'), { id: '4' });
const lazy = rustqs.parseLazy('a=1&b[c]=2');
rustqs.parse('z=' + 'y'.repeat(200000)); // grows WASM memory under the snapshot
check('parseLazy', [lazy.keys(), lazy.get('b')], [['a', 'b'], { c: '2' }]);

console.log(`${runtime}: ${failed ? `${failed} failed` : 'all passed'}`);
if (failed) throw new Error('smoke test failed');
