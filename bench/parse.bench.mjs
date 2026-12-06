// Benchmarks: qs vs rustqs (WASM core) vs rustqs's pure-JS path.
// Each case runs in a fresh process so JIT and GC state from one case can't skew
// the next.
//
//   node bench/parse.bench.mjs            # table
//   node bench/parse.bench.mjs --case 3   # one case, raw mitata JSON
import { measure, do_not_optimize } from 'mitata';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const big = (n, f) => Array.from({ length: n }, (_, i) => f(i)).join('&');

const parseInputs = [
  ['tiny flat (2 params)', 'a=1&b=2'],
  ['typical flat (7, encoded)', 'utm_source=google&utm_medium=cpc&utm_campaign=spring%20sale&q=hello+world&page=2&sort=price_asc&lang=fr-%C3%A9'],
  ['nested + arrays (7)', 'user[name]=John&user[email]=j%40x.com&user[address][city]=NYC&user[address][zip]=10001&tags[]=a&tags[]=b&tags[]=c'],
  ['flat 200 params', big(200, (i) => `key${i}=value%20${i}`)],
  ['nested 200 params', big(200, (i) => `items[${i % 20}][field${i}]=v${i}`)],
  ['deep objects 200', big(200, (i) => `a[b${i % 5}][c${i % 7}][d${i}]=${i}`)],
  ['one 64 KB value', 'data=' + 'abc%20def+'.repeat(6500)],
];
const stringifyInputs = [
  ['nested object', {
    user: { name: 'John Doe', email: 'j@x.com', address: { city: 'New York', zip: '10001' } },
    tags: ['a', 'b c', 'é'], q: 'hello world (draft)*', page: 2,
  }],
  ['flat 50 keys', Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`key${i}`, `value ${i}`]))],
];
const wide = big(50, (i) => `field_${i}=${i % 3 ? 'value%20' + i : 'x'}`) + '&page=7&user[id]=42&user[role]=admin';
const lazyInputs = [
  ['getParam: 1 flat key of 52', wide, 'page'],
  ['getParam: 1 nested key of 52', wide, 'user'],
];

const cases = [
  ...parseInputs.map(([name, s]) => ({ kind: 'parse', name, size: `${s.length} chars`, input: s })),
  ...lazyInputs.map(([name, s, key]) => ({ kind: 'lazy', name, size: `${s.length} chars`, input: s, key })),
  ...stringifyInputs.map(([name, o]) => ({ kind: 'stringify', name, size: '', input: o })),
];

const idx = process.argv.indexOf('--case');
if (idx !== -1) {
  const c = cases[Number(process.argv[idx + 1])];
  const qs = require('qs');
  const rustqs = require('../dist');
  const { parseJs, normalizeParseOptions } = require('../dist/parse');
  // Floor: split on & and =, then assign. No decoding, no nesting, none of qs's rules.
  // Roughly the minimum JS cost of producing an object with these keys/values.
  const floor = (s) => {
    const o = {};
    for (const part of s.split('&')) {
      const i = part.indexOf('=');
      o[i < 0 ? part : part.slice(0, i)] = i < 0 ? '' : part.slice(i + 1);
    }
    return o;
  };
  const fns = c.kind === 'parse'
    ? {
      qs: () => qs.parse(c.input),
      wasm: () => rustqs.parse(c.input),
      js: () => parseJs(c.input, normalizeParseOptions()),
      floor: () => floor(c.input),
    }
    : c.kind === 'lazy'
      ? { qs: () => qs.parse(c.input)[c.key], wasm: () => rustqs.getParam(c.input, c.key) }
      : { qs: () => qs.stringify(c.input), wasm: () => rustqs.stringify(c.input) };
  // Interleave rounds and keep each function's best median, so a burst of
  // throttling or background load can't land on just one side of a comparison.
  const out = {};
  for (let round = 0; round < 3; round++) {
    for (const [k, fn] of Object.entries(fns)) {
      const p50 = (await measure(() => do_not_optimize(fn()), { min_cpu_time: 150e6 })).p50;
      out[k] = Math.min(out[k] ?? Infinity, p50);
    }
  }
  console.log(JSON.stringify(out));
} else {
  const self = fileURLToPath(import.meta.url);
  const fmt = (ns) => (ns < 1e3 ? `${ns.toFixed(0)} ns` : ns < 1e6 ? `${(ns / 1e3).toFixed(2)} µs` : `${(ns / 1e6).toFixed(2)} ms`);
  console.log(`node ${process.version} · qs ${require('qs/package.json').version} · median per call\n`);
  console.log('| case | qs | rustqs | speedup | rustqs JS path | naive split floor |');
  console.log('|---|---:|---:|---:|---:|---:|');
  cases.forEach((c, i) => {
    const r = spawnSync(process.execPath, [self, '--case', String(i)], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(r.stderr);
    const t = JSON.parse(r.stdout.trim().split('\n').pop());
    const label = `${c.kind} · ${c.name}${c.size ? ` (${c.size})` : ''}`;
    console.log(`| ${label} | ${fmt(t.qs)} | ${fmt(t.wasm)} | ${(t.qs / t.wasm).toFixed(1)}x | ${t.js ? fmt(t.js) : '—'} | ${t.floor ? fmt(t.floor) : '—'} |`);
  });
}
