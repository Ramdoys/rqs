// Loads the WASM core synchronously. The module (about 18 KB) is embedded as
// base64 in js/src/wasm-bytes.ts, which scripts/embed-wasm.mjs generates, so that
// `parse` can stay synchronous like qs's. Where compiling from bytes isn't allowed
// (Cloudflare Workers, for one), acquire() returns null and callers use the JS
// parser instead.

import wasmBase64 from './wasm-bytes';

interface Exports {
  memory: WebAssembly.Memory;
  rustqs_input(cap: number): number;
  rustqs_options(): number;
  rustqs_parse(len: number): number;
  rustqs_parse_only(len: number, nameLen: number): number;
  rustqs_seed(lo: number, hi: number): void;
  rustqs_tape(): number;
  rustqs_scratch(): number;
}

export interface Engine {
  ex: Exports;
  buf: ArrayBuffer;
  u8: Uint8Array;
  u32: Uint32Array;
  i32: Int32Array;
  /** Word index of the options struct. It stays put for the instance's life. */
  optionsPtr: number;
}

// WASM memory can grow but never shrink. After a parse leaves more than this
// behind, the instance is thrown away so one huge query doesn't pin the memory
// for the life of the process. Re-instantiating the compiled module is cheap.
const RETAIN_LIMIT = 16 * 1024 * 1024;

let compiled: WebAssembly.Module | null | undefined;
let engine: Engine | null | undefined;
let busy = false;

const decodeBase64 = (s: string): Uint8Array => {
  if (typeof Buffer === 'function') return Buffer.from(s, 'base64');
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};

function instantiate(): Engine | null {
  if (compiled === undefined) {
    try {
      // Tests set this to exercise the JS parser. It's deliberately not an
      // environment variable: reading process.env needs a permission in Deno.
      if ((globalThis as { __rustqsDisableWasm?: boolean }).__rustqsDisableWasm) throw new Error('disabled');
      compiled = new WebAssembly.Module(decodeBase64(wasmBase64) as Uint8Array<ArrayBuffer>);
    } catch {
      compiled = null;
    }
  }
  if (compiled === null) return null;
  try {
    const ex = new WebAssembly.Instance(compiled, {}).exports as unknown as Exports;
    // Random seed for the core's duplicate-key hash, so colliding keys can't be precomputed.
    ex.rustqs_seed((Math.random() * 2 ** 32) >>> 0, (Math.random() * 2 ** 32) >>> 0);
    const optionsPtr = ex.rustqs_options() >>> 2;
    const buf = ex.memory.buffer;
    return { ex, buf, u8: new Uint8Array(buf), u32: new Uint32Array(buf), i32: new Int32Array(buf), optionsPtr };
  } catch {
    return null;
  }
}

/**
 * Take the engine for one parse, or get null if it isn't available. It's also
 * null while another parse holds it, which happens when a parse starts in the
 * middle of building another one's result (from a setter, say). The inner call
 * then uses the JS parser and can't overwrite the tape the outer one is reading.
 * Hand every engine you get back with release().
 */
export function acquire(): Engine | null {
  if (busy) return null;
  if (engine === undefined) engine = instantiate();
  if (engine === null) return null;
  busy = true;
  return engine;
}

export function release(e: Engine): void {
  busy = false;
  if (e.ex.memory.buffer.byteLength > RETAIN_LIMIT) engine = undefined;
}

/** Whether the WASM core can be used here at all. */
export function wasmAvailable(): boolean {
  if (engine === undefined) engine = instantiate();
  return engine !== null;
}

/**
 * Re-create views if linear memory grew. Growth detaches the old ArrayBuffer and
 * zeroes every view's length, which is cheaper to check than `memory.buffer`.
 */
export function refresh(e: Engine): void {
  if (e.u8.length !== 0) return;
  const buf = e.ex.memory.buffer;
  e.buf = buf;
  e.u8 = new Uint8Array(buf);
  e.u32 = new Uint32Array(buf);
  e.i32 = new Int32Array(buf);
}
