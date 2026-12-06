// Generates the differential corpus for rustqs-core from the *real* qs source.
//
// For each (input, options) it records what qs's parseValues/splitKeyIntoSegments
// computed per part, in order: decoded key, decoded values, segment chain, and the
// parseObject branch each root takes. The Rust test (crates/rustqs-core/tests/qs_diff.rs)
// must reproduce this exactly from its token tape.
//
//   node test/fixtures/gen-chains.mjs
//
// Deterministic (seeded); regenerate whenever the pinned qs version changes.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const parsePath = require.resolve('qs/lib/parse.js');
const qsVersion = require('qs/package.json').version;

// Expose qs internals without patching node_modules.
const mod = { exports: {} };
new Function('require', 'module', 'exports',
  readFileSync(parsePath, 'utf8') +
  '\nmodule.exports.__internals = { parseValues, splitKeyIntoSegments, normalizeParseOptions, stripWrappingBrackets };'
)(createRequire(parsePath), mod, mod.exports);
const { parseValues, splitKeyIntoSegments, normalizeParseOptions, stripWrappingBrackets } = mod.exports.__internals;

// The branch logic of qs's parseObject, copied as-is, reporting which branch a root takes.
function classify(root, o) {
  if (root === '[]' && o.parseArrays) return { k: 'push' };
  const cleanRoot = stripWrappingBrackets(root);
  const decodedRoot = o.decodeDotInKeys ? cleanRoot.replace(/%2E/gi, '.') : cleanRoot;
  const index = parseInt(decodedRoot, 10);
  const isValidArrayIndex = !isNaN(index) && root !== decodedRoot && String(index) === decodedRoot
    && index >= 0 && o.parseArrays;
  if (!o.parseArrays && decodedRoot === '') return { k: 'zero' };
  if (isValidArrayIndex && index < o.arrayLimit) {
    return index < 0xFFFFFFFF ? { k: 'index', i: index } : { k: 'index_str', n: decodedRoot };
  }
  if (isValidArrayIndex) return { k: 'overflow', n: decodedRoot };
  if (decodedRoot !== '__proto__') return { k: 'named', n: decodedRoot };
  return { k: 'proto' };
}

function trace(str, opts) {
  const base = normalizeParseOptions(opts);
  const norm = { ...base, decoder: undefined };
  delete norm.decoder;
  if (norm.delimiter instanceof RegExp) throw new Error('regex delimiters are JS-path only');

  // 1. Does qs throw the parameter-limit error?
  try {
    parseValues(str, base);
  } catch (e) {
    if (/^Parameter limit exceeded/.test(e.message)) return { str, norm, error: 'param' };
  }

  // 2. Re-run with a recording decoder and no throwing, to see every part.
  const log = [];
  const recOpts = {
    ...base,
    throwOnLimitExceeded: false,
    decoder(s, def, charset, type) {
      const r = def(s, def, charset);
      log.push({ type, r, charset });
      return r;
    },
  };
  parseValues(str, recOpts);

  const pairs = [];
  let charset = null;
  for (const e of log) {
    charset = e.charset;
    if (e.type === 'key') pairs.push({ key: e.r, vals: null });
    else (pairs[pairs.length - 1].vals ??= []).push(e.r);
  }

  for (const p of pairs) {
    p.dead = false;
    p.depthExceeded = false;
    if (!p.key) { p.dead = true; continue; }
    let segs;
    try {
      segs = splitKeyIntoSegments(p.key, base);
    } catch (e) {
      if (!(e instanceof RangeError)) throw e;
      p.depthExceeded = true;
      segs = splitKeyIntoSegments(p.key, { ...base, strictDepth: false });
    }
    if (!segs) { p.dead = true; continue; }
    p.chain = segs.map((r) => classify(r, base));
  }
  return { str, norm, iso: charset === null ? null : charset === 'iso-8859-1', pairs };
}

// ---- corpus ----
const handpicked = [
  'a=b', 'a=b&c=d', 'a', 'a=', '=a', '&', '&&&', 'a[]=1&a[]=2', 'a[0]=b&a[0]=c', 'a%5B%5D=1&a[]=2',
  '%5F%5Fproto__[x]=1&a=2', 'prototype=1', 'a[b=c]=d', 'a=b]=c', 'a=%ZZ%5B+x', 'a%2Eb=1', 'a.b.c=1',
  'a[b][c][d][e][f][g][h]=1', 'a[[b]c]=1', 'a[20]=x&a[19]=y', 'a=b,c&a[]=d,e', 'a=%C3', 'a[__proto__][b]=1',
  'a[1]=b&a[3]=c', 'a[b.c].d=1', 'a..b=1', 'a.[b]=1', '[a]=1', '[]=1', '[[]b=1', 'a[b=1', 'a]b[c]=1',
  'toString=1', 'a[toString]=1', 'a[hasOwnProperty][x]=1', 'constructor[prototype]=1',
  'a[9007199254740992]=1', 'a[9007199254740993]=1', 'a[1152921504606846976]=1', 'a[4294967295]=1',
  'utf8=%E2%9C%93&a=%E9', 'x=%E9&utf8=%26%2310003%3B', 'é=✓&%C3%A9=%E2%9C%93', 'a+b=c+d', 'a%252Eb=1',
  'a[%2E]=1', 'a[b%2Ec]=1', '?a=1', '??a=1', 'a[%5B]=1', 'a%5Bb%5D%5Bc%5D=d', 'a%5bb%5d=c', 'a=%5B%5D',
];

const tokens = [
  'a', 'b', 'c', '0', '1', '19', '20', '21', '007', '-1', '1e3', '[', ']', '[]', '[0]', '[a]', '[b]', '[20]',
  '=', '=', '=', '&', '&', '&', '.', '..', '%', '%5B', '%5D', '%5b', '%5d', '%2E', '%2e', '%252E', '%25',
  '%ZZ', '%E9', '%C3%A9', '%C3', '%E2%9C%93', '%ED%A0%80', '+', '%2B', ',', '%2C', '?', '__proto__',
  'constructor', 'toString', 'prototype', 'hasOwnProperty', 'é', '✓', ' ', ';', 'utf8=%E2%9C%93',
  'utf8=%26%2310003%3B', '9007199254740992', '4294967296',
];

const optionSets = [
  {},
  { allowDots: true },
  { decodeDotInKeys: true },
  { depth: 0 },
  { depth: 1 },
  { depth: 2, strictDepth: true },
  { parseArrays: false },
  { arrayLimit: 3 },
  { arrayLimit: Infinity },
  { allowPrototypes: true },
  { plainObjects: true },
  { comma: true },
  { charsetSentinel: true },
  { charset: 'iso-8859-1' },
  { charset: 'iso-8859-1', charsetSentinel: true },
  { delimiter: ';' },
  { ignoreQueryPrefix: true },
  { parameterLimit: 3 },
  { parameterLimit: 3, throwOnLimitExceeded: true },
  { throwOnLimitExceeded: true },
  { allowDots: true, depth: 2, comma: true, arrayLimit: 2 },
];

let seed = 0x5eed;
const rand = () => {
  seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const randomInput = () => {
  let s = '';
  const n = 1 + Math.floor(rand() * 14);
  for (let i = 0; i < n; i++) s += tokens[Math.floor(rand() * tokens.length)];
  return s;
};

const cases = [];
for (const opts of optionSets) {
  for (const s of handpicked) cases.push(trace(s, opts));
  for (let i = 0; i < 250; i++) cases.push(trace(randomInput(), opts));
}

// Targeted densities for branches random tokens rarely reach.
const pick = (xs) => xs[Math.floor(rand() * xs.length)];
for (let i = 0; i < 300; i++) {
  const v = Array.from({ length: 1 + Math.floor(rand() * 5) }, () => pick(['x', '', '%2C', '%C3%A9', '%ZZ', '+'])).join(',');
  cases.push(trace(`${pick(['a', 'a[]', 'a[0]', 'a%5B%5D', 'a.b'])}=${v}&${randomInput()}`, pick([{ comma: true }, { comma: true, allowDots: true, arrayLimit: 2 }])));
}
for (let i = 0; i < 300; i++) {
  const key = 'k' + Array.from({ length: Math.floor(rand() * 6) }, () => pick(['[a]', '[]', '[0]', '.b', '[', ']'])).join('');
  cases.push(trace(`${key}=1&${randomInput()}`, { depth: 1 + Math.floor(rand() * 3), strictDepth: true, allowDots: rand() < 0.5 }));
}
for (let i = 0; i < 300; i++) {
  const parts = Array.from({ length: Math.floor(rand() * 8) }, () => pick(['a=1', '', 'b', '=']));
  cases.push(trace(parts.join(pick(['&', ';'])) || 'x', { parameterLimit: Math.floor(rand() * 6), throwOnLimitExceeded: rand() < 0.7, delimiter: pick(['&', ';']) }));
}

const out = new URL('../../crates/rustqs-core/tests/fixtures/qs-chains.json', import.meta.url);
// The directory only holds this generated (gitignored) file, so a fresh clone lacks it.
mkdirSync(new URL('.', out), { recursive: true });
writeFileSync(out, JSON.stringify({ qs: qsVersion, cases }) + '\n');
console.log(`qs ${qsVersion}: wrote ${cases.length} cases to ${out.pathname}`);
