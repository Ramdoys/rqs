// Checks that rustqs can stand in for qs as a package, not just as a parser:
// module shape, interop with transpiled imports, deep imports, and the
// edge cases a shared WASM instance could get wrong.
//
//   node --test test/dropin.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const qs = require('qs');
const rustqs = require('rustqs'); // resolves to this package through its own "exports"

test('exports the same things as qs, in the same order', () => {
  assert.deepStrictEqual(Object.keys(rustqs).slice(0, 3), Object.keys(qs));
  assert.equal(rustqs.__esModule, undefined);
  assert.equal(Object.getPrototypeOf(rustqs), Object.prototype);
  assert.equal(rustqs.parse.length, qs.parse.length);
  assert.equal(rustqs.stringify.length, qs.stringify.length);
});

test('default imports compiled by TypeScript or Babel get the module', () => {
  // What `import qs from 'qs'` becomes under esModuleInterop / Babel.
  const importDefault = (mod) => (mod && mod.__esModule ? mod : { default: mod });
  assert.equal(typeof importDefault(rustqs).default.parse, 'function');
  assert.equal(typeof importDefault(rustqs).default.stringify, 'function');
});

test('native ESM default and named imports work', async () => {
  const mod = await import('rustqs');
  assert.equal(mod.default, rustqs);
  assert.equal(mod.parse, rustqs.parse);
  assert.equal(mod.stringify, rustqs.stringify);
  assert.equal(mod.formats, rustqs.formats);
});

test('formats matches qs', () => {
  assert.deepStrictEqual(Object.keys(rustqs.formats), Object.keys(qs.formats));
  assert.deepStrictEqual(Object.getOwnPropertyNames(rustqs.formats), Object.getOwnPropertyNames(qs.formats));
  for (const k of ['default', 'RFC1738', 'RFC3986', 'WHATWG']) assert.equal(rustqs.formats[k], qs.formats[k]);
  assert.deepStrictEqual(Object.keys(rustqs.formats.formatters), Object.keys(qs.formats.formatters));
  for (const [name, f] of Object.entries(qs.formats.formatters)) {
    assert.equal(rustqs.formats.formatters[name]('a%20b%20c'), f('a%20b%20c'));
  }
});

test('qs/lib/* deep imports resolve to equivalents', () => {
  for (const suffix of ['', '.js']) {
    assert.equal(require(`rustqs/lib/index${suffix}`), rustqs);
    assert.equal(require(`rustqs/lib/parse${suffix}`), rustqs.parse);
    assert.equal(require(`rustqs/lib/stringify${suffix}`), rustqs.stringify);
    assert.equal(require(`rustqs/lib/formats${suffix}`), rustqs.formats);
  }
  assert.equal(require('rustqs/lib'), rustqs);
  const utils = require('rustqs/lib/utils');
  assert.deepStrictEqual(Object.keys(utils), Object.keys(require('qs/lib/utils')));
  assert.equal(utils.__esModule, undefined);
  assert.deepStrictEqual(utils.merge({ a: 1 }, { b: 2 }), { a: 1, b: 2 });
});

test('setters added to Object.prototype run the same way as with qs, even when they parse again', () => {
  // With allowPrototypes, assigning `hook` runs this inherited setter, which
  // parses again while the outer parse is still reading the shared tape.
  const run = (lib) => {
    const seen = [];
    Object.defineProperty(Object.prototype, 'hook', {
      configurable: true,
      set(v) {
        seen.push(lib.parse('inner[x]=1&other=2'));
        Object.defineProperty(this, 'hook', { value: v, enumerable: true, writable: true, configurable: true });
      },
    });
    try {
      return { outer: lib.parse('a=1&hook=2&z[y]=3&b=4', { allowPrototypes: true }), seen };
    } finally {
      delete Object.prototype.hook;
    }
  };
  assert.deepStrictEqual(run(rustqs), run(qs));
});

test('a huge query does not keep its memory afterwards', () => {
  const { acquire, release } = require('../dist/wasm.js');
  const huge = 'data=' + 'x'.repeat(20 * 1024 * 1024);
  assert.equal(rustqs.parse(huge).data.length, huge.length - 5);
  const e = acquire();
  assert.ok(e, 'engine available');
  try {
    assert.ok(e.ex.memory.buffer.byteLength < 16 * 1024 * 1024, `kept ${e.ex.memory.buffer.byteLength} bytes`);
  } finally {
    release(e);
  }
  assert.deepStrictEqual(rustqs.parse('a[b]=1'), { a: { b: '1' } });
});

test('the test switch for the JS parser works without touching the environment', () => {
  const preload = fileURLToPath(new URL('./upstream/no-wasm.cjs', import.meta.url));
  const script = "console.log(require('rustqs/package.json') && require('./dist/wasm.js').wasmAvailable())";
  const cwd = fileURLToPath(new URL('..', import.meta.url));
  const on = spawnSync(process.execPath, ['-e', script], { cwd, encoding: 'utf8' });
  const off = spawnSync(process.execPath, ['-r', preload, '-e', script], { cwd, encoding: 'utf8' });
  assert.equal(on.stdout.trim(), 'true');
  assert.equal(off.stdout.trim(), 'false');
});

test('index properties on Array.prototype or Object.prototype behave the same as with qs', () => {
  const inputs = [
    ['a[]=1&a[]=2', undefined],
    ['a[1]=x&a[3]=y&b[0][c]=1&b[0][d]=2', undefined],
    ['a=1&a=2&b=3', undefined],
    ['a=x,y&b[]=z,w', { comma: true }],
    ['a[0]=1&a[2]=2&c[]=3', { plainObjects: true }],
    ['a[0]=1&a[2]=2', { allowSparse: true }],
    ['x=1&y[z]=2', undefined],
    ['a[7]=x&a[2]=y', undefined],
  ];
  // Calls are logged to a string: pushing to an array would itself write an index
  // and trip the setters under test.
  const run = (lib, str, opts, patched) => {
    let calls = '';
    const restore = [];
    for (const [proto, key] of patched) {
      Object.defineProperty(proto, key, {
        configurable: true,
        get() { calls += `g${key} `; return `inherited${key}`; },
        set(v) {
          calls += `s${key} `;
          Object.defineProperty(this, key, { value: v, enumerable: true, writable: true, configurable: true });
        },
      });
      restore.push(() => delete proto[key]);
    }
    try {
      let result;
      try {
        result = { ok: lib.parse(str, opts) };
      } catch (e) {
        result = { err: e.message };
      }
      return { result, calls };
    } finally {
      restore.forEach((f) => f());
    }
  };
  // Each prototype on its own matters: a change to Object.prototype alone is
  // already caught by the prototype-guard check, Array.prototype alone isn't.
  // Index 5 sits inside the arrays' reach for inputs like `a[7]`; index 500 is far
  // past every array here, where neither library should notice it.
  const variants = [
    [[Array.prototype, '1']],
    [[Object.prototype, '1']],
    [[Array.prototype, '1'], [Object.prototype, '2']],
    [[Array.prototype, '5']],
    [[Array.prototype, '500']],
  ];
  for (const patched of variants) {
    for (const [str, opts] of inputs) {
      const want = run(qs, str, opts, patched);
      const got = run(rustqs, str, opts, patched);
      assert.deepStrictEqual(got, want, `${str} ${JSON.stringify(opts)} patched ${patched.map((x) => x[1])}`);
    }
  }
  // And nothing lingers once the prototypes are clean again.
  assert.deepStrictEqual(rustqs.parse('a[]=1&a[]=2'), { a: ['1', '2'] });
});

test('random queries under a random inherited index match qs, side effects included', () => {
  let seed = 0xA11CE;
  const rand = () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 4294967296);
  const pick = (xs) => xs[Math.floor(rand() * xs.length)];
  for (let n = 0; n < 3000; n++) {
    const parts = [];
    for (let j = Math.floor(rand() * 8); j >= 0; j--) {
      let k = pick(['a', 'b', '0']);
      for (let d = Math.floor(rand() * 4); d > 0; d--) k += pick(['[0]', '[1]', '[3]', '[7]', '[]', '[x]', '[y]', '[25]']);
      parts.push(`${k}=${pick(['v', 'w,z', ''])}`);
    }
    const str = parts.join('&');
    const opts = rand() < 0.5 ? undefined : { comma: rand() < 0.5, plainObjects: rand() < 0.3, allowSparse: rand() < 0.3, arrayLimit: pick([3, 20]) };
    const index = String(Math.floor(rand() * 40));
    const run = (lib) => {
      let calls = '';
      Object.defineProperty(Array.prototype, index, {
        configurable: true,
        get() { calls += 'g'; return 'inherited'; },
        set(v) { calls += 's'; Object.defineProperty(this, index, { value: v, enumerable: true, writable: true, configurable: true }); },
      });
      try {
        try { return { ok: lib.parse(str, opts), calls }; } catch (e) { return { err: e.message, calls }; }
      } finally {
        delete Array.prototype[index];
      }
    };
    assert.deepStrictEqual(run(rustqs), run(qs), `${str} ${JSON.stringify(opts)} index ${index}`);
  }
});
