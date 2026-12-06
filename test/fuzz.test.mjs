// Differential fuzzing: rustqs against qs 6.17.1, random inputs with random options.
// Compares results with a strict deep equality (prototypes and key order included) and thrown errors
// by constructor + message. Seeded; set FUZZ_SEED / FUZZ_N to explore.
//
//   node --test test/fuzz.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inspect } from 'node:util';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const qs = require('qs');
const rustqs = require('../dist');
const internals = require('../dist/parse');

const N = Number(process.env.FUZZ_N || 60000);
let seed = Number(process.env.FUZZ_SEED || 0xC0FFEE);
const rand = () => {
  seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const pick = (xs) => xs[Math.floor(rand() * xs.length)];
const chance = (p) => rand() < p;

const outcome = (fn) => {
  try {
    return { ok: fn() };
  } catch (e) {
    return { err: `${e?.constructor?.name}: ${e?.message}` };
  }
};
// Deep equality without recursion, so results nested thousands of levels deep
// (`a[b][b]...` with depth: Infinity) can't overflow the stack the way
// util.isDeepStrictEqual does on runners with small stacks. Stricter than
// isDeepStrictEqual in one way: own keys must come in the same order, since
// code that iterates a parsed object sees that order.
const deepEqual = (a, b) => {
  const stack = [[a, b]];
  while (stack.length > 0) {
    const [x, y] = stack.pop();
    if (Object.is(x, y)) continue;
    if (typeof x !== 'object' || typeof y !== 'object' || x === null || y === null) return false;
    if (Object.getPrototypeOf(x) !== Object.getPrototypeOf(y) || Array.isArray(x) !== Array.isArray(y)) return false;
    const kx = Reflect.ownKeys(x);
    const ky = Reflect.ownKeys(y);
    if (kx.length !== ky.length) return false;
    for (let i = 0; i < kx.length; i++) {
      if (kx[i] !== ky[i]) return false;
      const dx = Object.getOwnPropertyDescriptor(x, kx[i]);
      const dy = Object.getOwnPropertyDescriptor(y, ky[i]);
      if (dx.enumerable !== dy.enumerable) return false;
      stack.push([dx.value, dy.value]);
    }
  }
  return true;
};
const same = (a, b) => ('err' in a || 'err' in b ? a.err === b.err : deepEqual(a.ok, b.ok));

// ------------------------------------------------------------------ parse

const tokens = [
  'a', 'b', 'c', 'x', '0', '1', '2', '19', '20', '21', '007', '-1', '1e3', '[', ']', '[]', '[0]', '[1]', '[a]',
  '[b]', '[20]', '[]=', '=', '=', '=', '&', '&', '&', '&', '.', '..', '%', '%5B', '%5D', '%5b', '%5d', '%2E',
  '%2e', '%252E', '%25', '%ZZ', '%E9', '%C3%A9', '%C3', '%E2%9C%93', '%ED%A0%80', '%F0%9F%98%80', '+', '%2B',
  ',', ',', '%2C', '?', '__proto__', 'constructor', 'toString', 'prototype', 'hasOwnProperty', 'valueOf', 'é',
  '✓', '😀', ' ', ';', 'utf8=%E2%9C%93', 'utf8=%26%2310003%3B', '&#10003;', '%26%2310003%3B',
  '9007199254740992', '9007199254740993', '1152921504606846976', '4294967295', '4294967296', 'null', 'abc',
];

const randomInput = () => {
  let s = chance(0.1) ? '?' : '';
  const n = 1 + Math.floor(rand() * 18);
  for (let i = 0; i < n; i++) s += pick(tokens);
  return s;
};

const numberish = () => pick([0, 1, 2, 3, 5, 20, 2.5, -1, NaN, Infinity, -Infinity, 1e10]);
const randomParseOptions = () => {
  const o = {};
  const set = (k, v) => { if (chance(0.3)) o[k] = v; };
  set('allowDots', chance(0.5));
  set('decodeDotInKeys', chance(0.5));
  set('allowEmptyArrays', chance(0.5));
  set('allowPrototypes', chance(0.5));
  set('allowSparse', chance(0.5));
  set('arrayLimit', numberish());
  set('charset', pick(['utf-8', 'iso-8859-1']));
  set('charsetSentinel', chance(0.5));
  set('comma', chance(0.5));
  set('delimiter', pick(['&', ';', ',', '&&', 'b', '[', /[;&]/]));
  set('depth', pick([0, 1, 2, 5, 2.5, -1, false, Infinity]));
  set('duplicates', pick(['combine', 'first', 'last']));
  set('ignoreQueryPrefix', chance(0.5));
  set('interpretNumericEntities', chance(0.5));
  set('parameterLimit', numberish());
  set('parseArrays', chance(0.5));
  set('plainObjects', chance(0.5));
  set('strictDepth', chance(0.5));
  set('strictMerge', chance(0.5));
  set('strictNullHandling', chance(0.5));
  set('throwOnLimitExceeded', chance(0.5));
  if (chance(0.1)) o.decodeDotInKeys = true;
  return o;
};

test(`parse: ${N} random cases match qs`, () => {
  let viaWasm = 0;
  const failures = [];
  for (let i = 0; i < N; i++) {
    const str = randomInput();
    const opts = chance(0.25) ? undefined : randomParseOptions();
    const want = outcome(() => qs.parse(str, opts));
    const got = outcome(() => rustqs.parse(str, opts));
    if (!same(want, got)) failures.push({ str, opts, want, got });

    // And the WASM path on its own, whenever it accepts the case.
    const w = outcome(() => internals.parseWasm(str, internals.normalizeParseOptions(opts)));
    if ('err' in w || w.ok !== undefined) {
      viaWasm++;
      if (!same(want, w)) failures.push({ path: 'wasm', str, opts, want, got: w });
    }
    if (failures.length >= 5) break;
  }
  if (failures.length) assert.fail(inspect(failures, { depth: 8 }));
  // Guard against silently testing only the fallback.
  assert.ok(viaWasm > N * 0.5, `only ${viaWasm}/${N} cases exercised WASM`);
});

test('parse: large and adversarial inputs match qs', () => {
  const cases = [
    'a[]=1&'.repeat(5000),
    'a=' + '%C3%A9'.repeat(20000),
    '[' .repeat(10000) + ']'.repeat(10000) + '=1',
    'a' + '[b]'.repeat(2000) + '=1',
    '&'.repeat(50000),
    Array.from({ length: 3000 }, (_, i) => `k${i}[${i % 40}]=${i}`).join('&'),
    Array.from({ length: 2000 }, (_, i) => `p${i}=${'x'.repeat(i % 50)}`).join('&'),
  ];
  for (const str of cases) {
    for (const opts of [undefined, { parameterLimit: Infinity, arrayLimit: 100 }, { depth: Infinity, allowDots: true }]) {
      const want = outcome(() => qs.parse(str, opts));
      const got = outcome(() => rustqs.parse(str, opts));
      assert.ok(same(want, got), `mismatch for ${str.slice(0, 60)}… ${inspect(opts)}`);
    }
  }
});

test('parse: lone surrogates and objects fall back correctly', () => {
  for (const input of ['a=\uD800', '\uDC00[x]=1', { 'a[b]': 'c', d: ['e'] }, { a: { b: 1 } }]) {
    assert.deepStrictEqual(rustqs.parse(input), qs.parse(input));
  }
});

// ------------------------------------------------------------------ stringify

const leaf = () => pick(['', 'a', 'a b', 'é', '😀', '\uD800', '~*()!\'', 'a.b', 'x,y', 0, 1.5, -0, true, false, null,
  undefined, 12n, new Date(0), Symbol('s')]);
const randomValue = (d = 0) => {
  if (d > 3 || chance(0.4)) return leaf();
  if (chance(0.5)) return Array.from({ length: Math.floor(rand() * 4) }, () => randomValue(d + 1));
  const o = chance(0.1) ? Object.create(null) : {};
  for (let i = Math.floor(rand() * 4); i > 0; i--) o[pick(['a', 'b', 'c.d', 'é', '0', '1', 'x y', '__proto__x'])] = randomValue(d + 1);
  return o;
};
const randomStringifyOptions = () => {
  const o = {};
  const set = (k, v) => { if (chance(0.3)) o[k] = v; };
  set('addQueryPrefix', chance(0.5));
  set('allowDots', chance(0.5));
  set('allowEmptyArrays', chance(0.5));
  set('arrayFormat', pick(['indices', 'brackets', 'repeat', 'comma']));
  set('charset', pick(['utf-8', 'iso-8859-1']));
  set('charsetSentinel', chance(0.5));
  set('commaRoundTrip', chance(0.5));
  set('delimiter', pick(['&', ';']));
  set('encode', chance(0.5));
  set('encodeDotInKeys', chance(0.5));
  set('encodeValuesOnly', chance(0.5));
  set('format', pick(['RFC1738', 'RFC3986', 'WHATWG']));
  set('indices', chance(0.5));
  set('skipNulls', chance(0.5));
  set('strictNullHandling', chance(0.5));
  if (chance(0.1)) o.sort = (a, b) => a.localeCompare(b);
  return o;
};

test(`stringify: ${N / 4} random cases match qs`, () => {
  const failures = [];
  for (let i = 0; i < N / 4 && failures.length < 5; i++) {
    const obj = { [pick(['a', 'b', 'k'])]: randomValue(), [pick(['c', 'd'])]: randomValue() };
    const opts = chance(0.2) ? undefined : randomStringifyOptions();
    const want = outcome(() => qs.stringify(obj, opts));
    const got = outcome(() => rustqs.stringify(obj, opts));
    if (!same(want, got)) failures.push({ obj, opts, want, got });
  }
  if (failures.length) assert.fail(inspect(failures, { depth: 8 }));
});

test('stringify: cycles and depth', () => {
  const a = { b: {} };
  a.b.a = a;
  const shared = { x: 1 };
  for (const [obj, opts] of [[a], [{ p: shared, q: shared }], [{ a: { b: { c: 1 } } }, { depth: 1 }]]) {
    assert.ok(same(outcome(() => qs.stringify(obj, opts)), outcome(() => rustqs.stringify(obj, opts))));
  }
});

test('parse: prototype guard follows the live Object.prototype', () => {
  const inputs = ['extra=1&a=2', 'a[extra]=1&b=2', 'extra[x]=1', '__lookupSetter__=1&z=2', 'a[__lookupSetter__]=1',
    'toString=1&extra&x[]=1', '=1&&extra=2'];
  const optionSets = [undefined, { throwOnLimitExceeded: true }, { allowPrototypes: true }, { depth: 0 }];
  const check = (label) => {
    for (const str of inputs) {
      for (const opts of optionSets) {
        const want = outcome(() => qs.parse(str, opts));
        const got = outcome(() => rustqs.parse(str, opts));
        assert.ok(same(want, got), `${label}: ${str} ${inspect(opts)}\nwant ${inspect(want)}\ngot  ${inspect(got)}`);
      }
    }
  };
  check('standard');
  Object.defineProperty(Object.prototype, 'extra', { value: 1, configurable: true, writable: true });
  try { check('extended'); } finally { delete Object.prototype.extra; }
  const saved = Object.getOwnPropertyDescriptor(Object.prototype, '__lookupSetter__');
  delete Object.prototype.__lookupSetter__;
  try { check('reduced'); } finally { Object.defineProperty(Object.prototype, '__lookupSetter__', saved); }
  check('restored');
});

test(`parse: ${N / 2} colliding nested structures match qs`, () => {
  const segs = ['[0]', '[1]', '[2]', '[5]', '[]', '[a]', '[b]', '[c]', '[25]', '.d'];
  const failures = [];
  for (let i = 0; i < N / 2 && failures.length < 5; i++) {
    const parts = [];
    for (let j = Math.floor(rand() * 10); j >= 0; j--) {
      let k = pick(['x', 'y', '0', '3']);
      for (let d = Math.floor(rand() * 4); d > 0; d--) k += pick(segs);
      parts.push(chance(0.1) ? k : `${k}=${pick(['v', '', 'w,z', '%C3%A9'])}`);
    }
    const str = parts.join('&');
    const opts = chance(0.5) ? undefined : {
      arrayLimit: pick([0, 1, 3, 20]), allowDots: chance(0.5), comma: chance(0.3), strictMerge: chance(0.5),
      throwOnLimitExceeded: chance(0.2), allowSparse: chance(0.3), duplicates: pick(['combine', 'first', 'last']),
      depth: pick([1, 2, 5]), allowEmptyArrays: chance(0.3), strictNullHandling: chance(0.3),
    };
    const want = outcome(() => qs.parse(str, opts));
    const got = outcome(() => rustqs.parse(str, opts));
    if (!same(want, got)) failures.push({ str, opts, want, got });
  }
  if (failures.length) assert.fail(inspect(failures, { depth: 10 }));
});

test(`getParam / parseLazy agree with parse on ${N / 4} inputs`, () => {
  const own = (o, k) => (Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined);
  const failures = [];
  for (let i = 0; i < N / 4 && failures.length < 5; i++) {
    const str = chance(0.5) ? randomInput() : Array.from({ length: 1 + Math.floor(rand() * 6) },
      () => pick(['a', 'b', 'x', '0', 'toString']) + pick(['', '[c]', '[0]', '[]', '.d', '[c][d]']) + '=' + pick(['1', '%C3%A9', 'v,w', ''])).join('&');
    const opts = chance(0.4) ? undefined : randomParseOptions();
    const full = outcome(() => qs.parse(str, opts));
    if ('err' in full) continue; // lazy access only promises to match successful parses
    const lazy = outcome(() => rustqs.parseLazy(str, opts));
    if ('err' in lazy) { failures.push({ str, opts, lazyError: lazy.err }); continue; }
    const keys = outcome(() => lazy.ok.keys());
    if (!same({ ok: Object.keys(full.ok) }, keys)) failures.push({ str, opts, what: 'keys', want: Object.keys(full.ok), got: keys });
    for (const k of new Set([...Object.keys(full.ok), 'a', 'b', 'x', '0', 'toString', 'missing'])) {
      const want = { ok: own(full.ok, k) };
      for (const [what, fn] of [['get', () => lazy.ok.get(k)], ['getParam', () => rustqs.getParam(str, k, opts)]]) {
        const got = outcome(fn);
        if (!same(want, got)) failures.push({ str, opts, key: k, what, want, got });
      }
    }
  }
  if (failures.length) assert.fail(inspect(failures, { depth: 8 }));
});

test('parseLazy snapshots survive later parses', () => {
  const q = rustqs.parseLazy('a[b]=1&c=%C3%A9&d=x');
  rustqs.parse('z=' + 'y'.repeat(100000)); // overwrites (and grows) WASM memory
  assert.deepStrictEqual(q.get('a'), { b: '1' });
  assert.strictEqual(q.get('c'), 'é');
  assert.deepStrictEqual(q.keys(), ['a', 'c', 'd']);
  const u = rustqs.parseLazy('é=1&ü[x]=2');
  rustqs.parse('q=1');
  assert.deepStrictEqual([u.get('é'), u.get('ü')], ['1', { x: '2' }]);
});
