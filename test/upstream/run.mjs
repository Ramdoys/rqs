// Run qs's own test suite (shipped in node_modules/qs/test) against rustqs.
//
// The suite is copied unchanged. `require('../')` and `require('../lib/utils')`
// resolve to rustqs's lib/ files. Each file runs twice: through the WASM
// engine and once with the JS parser forced (see no-wasm.cjs).
//
//   node test/upstream/run.mjs [--verbose]

import { cpSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const qsDir = dirname(require.resolve('qs/package.json'));
const qsVersion = require('qs/package.json').version;
const lib = join(here, '../../lib');

const shim = join(here, '.qs');
rmSync(shim, { recursive: true, force: true });
mkdirSync(join(shim, 'lib'), { recursive: true });
cpSync(join(qsDir, 'test'), join(shim, 'test'), { recursive: true });
// Point the suite's imports at the files rustqs ships under lib/, so the deep imports
// people use (`qs/lib/utils` and friends) get tested too.
for (const name of ['index', 'utils', 'formats', 'parse', 'stringify']) {
  const target = JSON.stringify(join(lib, `${name}.js`));
  writeFileSync(join(shim, name === 'index' ? 'index.js' : `lib/${name}.js`), `module.exports = require(${target});\n`);
}

const verbose = process.argv.includes('--verbose');
let failed = false;
for (const mode of ['wasm', 'js']) {
  for (const file of ['parse.js', 'stringify.js', 'utils.js']) {
    const preload = mode === 'js' ? ['-r', join(here, 'no-wasm.cjs')] : [];
    const r = spawnSync(process.execPath, [...preload, join(shim, 'test', file)], {
      encoding: 'utf8',
      maxBuffer: 1 << 28,
    });
    const out = r.stdout + r.stderr;
    const pass = /# pass\s+(\d+)/.exec(out)?.[1] ?? '0';
    const fail = /# fail\s+(\d+)/.exec(out)?.[1] ?? '0';
    const ok = r.status === 0 && fail === '0';
    failed ||= !ok;
    console.log(`${ok ? 'ok  ' : 'FAIL'} qs@${qsVersion} test/${file.padEnd(13)} [${mode}]  pass ${pass}  fail ${fail}`);
    if (!ok || verbose) {
      // Print each failing assertion with its YAML diagnostic block.
      const lines = out.split('\n');
      for (let i = 0; i < lines.length; i++) {
        if (/^not ok/.test(lines[i]) || (!/^(ok|#|\s*$)/.test(lines[i]) && i < 40)) {
          console.log('   ' + lines.slice(i, i + (/^not ok/.test(lines[i]) ? 12 : 1)).join('\n   '));
        }
      }
    }
  }
}
process.exit(failed ? 1 : 0);
