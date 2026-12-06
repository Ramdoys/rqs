// parse() and the lazy helpers. Strings are scanned by the WASM core in one call
// and the result is built from its token tape. Anything the core can't handle goes
// through `parseJs`, a port of qs's lib/parse.js (BSD-3-Clause, Copyright (c) 2014,
// Nathan LaFreniere and other contributors).
/* eslint-disable @typescript-eslint/no-explicit-any */

import * as utils from './utils';
import * as T from './tape';
import { acquire, refresh, release, type Engine } from './wasm';

const has = Object.prototype.hasOwnProperty;
const isArray = Array.isArray;
const getPrototypeOf = Object.getPrototypeOf;
const fromCharCode = String.fromCharCode;

const defaults = {
  allowDots: false,
  allowEmptyArrays: false,
  allowPrototypes: false,
  allowSparse: false,
  arrayLimit: 20,
  charset: 'utf-8',
  charsetSentinel: false,
  comma: false,
  decodeDotInKeys: false,
  decoder: utils.decode as any,
  delimiter: '&' as string | RegExp,
  depth: 5 as number,
  duplicates: 'combine',
  ignoreQueryPrefix: false,
  interpretNumericEntities: false,
  parameterLimit: 1000,
  parseArrays: true,
  plainObjects: false,
  strictDepth: false,
  strictMerge: true,
  strictNullHandling: false,
  throwOnLimitExceeded: false,
};
type Options = typeof defaults;

// ---------------------------------------------------------------- errors

const arrayLimitError = (arrayLimit: number) =>
  new RangeError('Array limit exceeded. Only ' + arrayLimit + ' element' + (arrayLimit === 1 ? '' : 's') + ' allowed in an array.');
const paramLimitError = (limit: number) =>
  new RangeError('Parameter limit exceeded. Only ' + limit + ' parameter' + (limit === 1 ? '' : 's') + ' allowed.');
const depthError = (depth: number) =>
  new RangeError('Input depth exceeded depth option of ' + depth + ' and strictDepth is true');

// ---------------------------------------------------------------- shared qs pieces

const isPlainContainer = (value: any) => {
  if (!value || typeof value !== 'object') return false;
  if (isArray(value)) return true;
  const proto = getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

const emptyCopyOf = (value: any) => {
  if (isArray(value)) {
    const arr: any[] = [];
    arr.length = value.length;
    return arr;
  }
  return getPrototypeOf(value) === null ? Object.create(null) : {};
};

const copyInput = (input: any) => {
  const copies = new Map<any, any>();
  const result = {};
  const queue = [{ source: input, target: result as any }];
  for (let i = 0; i < queue.length; ++i) {
    const { source, target } = queue[i];
    const keys = Object.keys(source);
    for (let j = 0; j < keys.length; ++j) {
      const value = source[keys[j]];
      if (isPlainContainer(value)) {
        if (!copies.has(value)) {
          const copy = emptyCopyOf(value);
          copies.set(value, copy);
          queue[queue.length] = { source: value, target: copy };
        }
        utils.setProperty(target, keys[j], copies.get(value));
      } else {
        utils.setProperty(target, keys[j], value);
      }
    }
  }
  return result;
};

const interpretNumericEntities = (str: string) =>
  str.replace(/&#(\d+);/g, (_$0, numberStr) => {
    let c = parseInt(numberStr, 10);
    if (c > 0xffff && c <= 0x10ffff) {
      c -= 0x10000;
      return fromCharCode(0xd800 | (c >> 10), 0xdc00 | (c & 0x3ff));
    }
    return fromCharCode(c);
  });

const parseArrayValue = (val: any, options: Options, currentArrayLength: number) => {
  if (val && typeof val === 'string' && options.comma && val.indexOf(',') > -1) {
    if (options.throwOnLimitExceeded) {
      let commaCount = 0;
      let commaIndex = val.indexOf(',');
      while (commaIndex > -1) {
        commaCount += 1;
        if (commaCount >= options.arrayLimit) throw arrayLimitError(options.arrayLimit);
        commaIndex = val.indexOf(',', commaIndex + 1);
      }
    }
    return val.split(',');
  }
  if (options.throwOnLimitExceeded && currentArrayLength >= options.arrayLimit && currentArrayLength > 0) {
    throw arrayLimitError(options.arrayLimit);
  }
  return val;
};

const isoSentinel = 'utf8=%26%2310003%3B';
const charsetSentinel = 'utf8=%E2%9C%93';

// ---------------------------------------------------------------- pure-JS path

const parseValues = (str: string, options: Options) => {
  const obj: any = Object.create(null);

  let cleanStr = options.ignoreQueryPrefix ? str.replace(/^\?/, '') : str;
  cleanStr = cleanStr.replace(/%5B/gi, '[').replace(/%5D/gi, ']');

  const limit = options.parameterLimit === Infinity ? undefined : options.parameterLimit;
  const parts = cleanStr.split(
    options.delimiter as any,
    options.throwOnLimitExceeded && typeof limit !== 'undefined' ? limit + 1 : limit,
  );
  if (options.throwOnLimitExceeded && typeof limit !== 'undefined' && parts.length > limit) {
    throw paramLimitError(limit);
  }

  let skipIndex = -1;
  let i;
  let charset = options.charset;
  if (options.charsetSentinel) {
    for (i = 0; i < parts.length; ++i) {
      if (parts[i].indexOf('utf8=') === 0) {
        if (parts[i] === charsetSentinel) charset = 'utf-8';
        else if (parts[i] === isoSentinel) charset = 'iso-8859-1';
        skipIndex = i;
        break;
      }
    }
  }

  for (i = 0; i < parts.length; ++i) {
    if (i === skipIndex) continue;
    const part = parts[i];
    const bracketEqualsPos = part.indexOf(']=');
    const pos = bracketEqualsPos === -1 ? part.indexOf('=') : bracketEqualsPos + 1;
    const isEmptyBracketKey = pos > 1 && part.slice(pos - 2, pos) === '[]';

    let key: any;
    let val: any;
    if (pos === -1) {
      key = options.decoder(part, defaults.decoder, charset, 'key');
      val = options.strictNullHandling ? null : '';
    } else {
      key = options.decoder(part.slice(0, pos), defaults.decoder, charset, 'key');
      if (key !== null) {
        val = utils.maybeMap(
          parseArrayValue(
            part.slice(pos + 1),
            options,
            isArray(obj[key]) && (options.duplicates === 'combine' || isEmptyBracketKey) ? obj[key].length : 0,
          ),
          (encodedVal: any) => options.decoder(encodedVal, defaults.decoder, charset, 'value'),
        );
      }
    }

    if (val && options.interpretNumericEntities && charset === 'iso-8859-1') {
      val = utils.maybeMap(val, (value: any) => (value ? interpretNumericEntities(String(value)) : value));
    }
    if (isEmptyBracketKey) val = isArray(val) ? [val] : val;
    if (options.comma && isArray(val) && val.length > options.arrayLimit) {
      val = utils.combine([], val, options.arrayLimit, options.plainObjects, options.throwOnLimitExceeded);
    }

    if (key !== null) {
      const existing = has.call(obj, key);
      if (existing && (options.duplicates === 'combine' || isEmptyBracketKey)) {
        obj[key] = utils.combine(obj[key], val, options.arrayLimit, options.plainObjects, options.throwOnLimitExceeded);
      } else if (!existing || options.duplicates === 'last') {
        obj[key] = val;
      }
    }
  }
  return obj;
};

const stripWrappingBrackets = (key: string) =>
  key.charAt(0) === '[' && key.charAt(key.length - 1) === ']' ? key.slice(1, -1) : key;

const parseObject = (chain: string[], val: any, options: Options, valuesParsed: boolean) => {
  let currentArrayLength = 0;
  if (chain.length > 0 && chain[chain.length - 1] === '[]') {
    const parentKey = chain.slice(0, -1).join('');
    currentArrayLength = Array.isArray(val) && (val as any)[parentKey] ? (val as any)[parentKey].length : 0;
  }

  let leaf = valuesParsed ? val : parseArrayValue(val, options, currentArrayLength);

  for (let i = chain.length - 1; i >= 0; --i) {
    let obj: any;
    const root = chain[i];
    if (root === '[]' && options.parseArrays) {
      if (utils.isOverflow(leaf)) {
        obj = leaf;
      } else {
        obj = options.allowEmptyArrays && (leaf === '' || (options.strictNullHandling && leaf === null))
          ? []
          : utils.combine([], leaf, options.arrayLimit, options.plainObjects, options.throwOnLimitExceeded);
      }
    } else {
      obj = options.plainObjects ? Object.create(null) : {};
      const cleanRoot = stripWrappingBrackets(root);
      const decodedRoot = options.decodeDotInKeys ? cleanRoot.replace(/%2E/gi, '.') : cleanRoot;
      const index = parseInt(decodedRoot, 10);
      const isValidArrayIndex = !isNaN(index) && root !== decodedRoot && String(index) === decodedRoot
        && index >= 0 && options.parseArrays;
      if (!options.parseArrays && decodedRoot === '') {
        obj[0] = leaf;
      } else if (isValidArrayIndex && index < options.arrayLimit) {
        obj = [];
        obj[index] = leaf;
      } else if (isValidArrayIndex && options.throwOnLimitExceeded) {
        throw arrayLimitError(options.arrayLimit);
      } else if (isValidArrayIndex) {
        obj[index] = leaf;
        utils.markOverflow(obj, index);
      } else if (decodedRoot !== '__proto__') {
        obj[decodedRoot] = leaf;
      }
    }
    leaf = obj;
  }
  return leaf;
};

const topLevelDotsToBrackets = (key: string) => {
  let result = '';
  let depth = 0;
  for (let i = 0; i < key.length; i += 1) {
    const cu = key.charCodeAt(i);
    if (cu === 0x5b) {
      depth += 1;
      result += '[';
    } else if (cu === 0x5d) {
      if (depth > 0) depth -= 1;
      result += ']';
    } else if (cu === 0x2e && depth === 0 && i + 1 < key.length
      && key.charCodeAt(i + 1) !== 0x2e && key.charCodeAt(i + 1) !== 0x5b) {
      const start = i + 1;
      let j = start;
      while (j < key.length && key.charCodeAt(j) !== 0x2e && key.charCodeAt(j) !== 0x5b) j += 1;
      result += '[' + key.slice(start, j) + ']';
      i = j - 1;
    } else {
      result += key.charAt(i);
    }
  }
  return result;
};

const splitKeyIntoSegments = (originalKey: string, options: Options): string[] | undefined => {
  const key = options.allowDots ? topLevelDotsToBrackets(originalKey) : originalKey;

  if (options.depth <= 0) {
    if (!options.plainObjects && has.call(Object.prototype, stripWrappingBrackets(key))) {
      if (!options.allowPrototypes) return undefined;
    }
    return [key];
  }

  const segments: string[] = [];
  const first = key.indexOf('[');
  const parent = first >= 0 ? key.slice(0, first) : key;
  if (parent) {
    if (!options.plainObjects && has.call(Object.prototype, parent)) {
      if (!options.allowPrototypes) return undefined;
    }
    segments[segments.length] = parent;
  }

  const n = key.length;
  let open = first;
  let collected = 0;
  while (open >= 0 && collected < options.depth) {
    let level = 1;
    let i = open + 1;
    let close = -1;
    while (i < n && close < 0) {
      const cu = key.charCodeAt(i);
      if (cu === 0x5b) {
        level += 1;
      } else if (cu === 0x5d) {
        level -= 1;
        if (level === 0) close = i;
      }
      i += 1;
    }
    if (close < 0) {
      segments[segments.length] = '[' + key.slice(open) + ']';
      return segments;
    }
    const seg = key.slice(open, close + 1);
    const content = seg.slice(1, -1);
    if (!options.plainObjects && has.call(Object.prototype, content) && !options.allowPrototypes) return undefined;
    segments[segments.length] = seg;
    collected += 1;
    open = key.indexOf('[', close + 1);
  }

  if (open >= 0) {
    if (options.strictDepth === true) throw depthError(options.depth);
    segments[segments.length] = '[' + key.slice(open) + ']';
  }
  return segments;
};

const parseKeys = (givenKey: string, val: any, options: Options, valuesParsed: boolean) => {
  if (!givenKey) return undefined;
  const keys = splitKeyIntoSegments(givenKey, options);
  if (!keys) return undefined;
  return parseObject(keys, val, options, valuesParsed);
};

export function parseJs(str: any, options: Options): any {
  const tempObj = typeof str === 'string' ? parseValues(str, options) : copyInput(str);
  let obj: any = options.plainObjects ? Object.create(null) : {};
  const keys = Object.keys(tempObj);
  for (let i = 0; i < keys.length; ++i) {
    const key = keys[i];
    const newObj = parseKeys(key, (tempObj as any)[key], options, typeof str === 'string');
    obj = utils.merge(obj, newObj, options);
  }
  if (options.allowSparse === true) return obj;
  return utils.compact(obj);
}

// ---------------------------------------------------------------- options

export function normalizeParseOptions(opts: any): Options {
  if (!opts) return defaults;

  if (typeof opts.allowEmptyArrays !== 'undefined' && typeof opts.allowEmptyArrays !== 'boolean') {
    throw new TypeError('`allowEmptyArrays` option can only be `true` or `false`, when provided');
  }
  if (typeof opts.decodeDotInKeys !== 'undefined' && typeof opts.decodeDotInKeys !== 'boolean') {
    throw new TypeError('`decodeDotInKeys` option can only be `true` or `false`, when provided');
  }
  if (opts.decoder !== null && typeof opts.decoder !== 'undefined' && typeof opts.decoder !== 'function') {
    throw new TypeError('Decoder has to be a function.');
  }
  if (typeof opts.charset !== 'undefined' && opts.charset !== 'utf-8' && opts.charset !== 'iso-8859-1') {
    throw new TypeError('The charset option must be either utf-8, iso-8859-1, or undefined');
  }
  if (typeof opts.throwOnLimitExceeded !== 'undefined' && typeof opts.throwOnLimitExceeded !== 'boolean') {
    throw new TypeError('`throwOnLimitExceeded` option must be a boolean');
  }

  const charset = typeof opts.charset === 'undefined' ? defaults.charset : opts.charset;
  const duplicates = typeof opts.duplicates === 'undefined' ? defaults.duplicates : opts.duplicates;
  if (duplicates !== 'combine' && duplicates !== 'first' && duplicates !== 'last') {
    throw new TypeError('The duplicates option must be either combine, first, or last');
  }
  const allowDots = typeof opts.allowDots === 'undefined'
    ? opts.decodeDotInKeys === true ? true : defaults.allowDots
    : !!opts.allowDots;

  return {
    allowDots,
    allowEmptyArrays: typeof opts.allowEmptyArrays === 'boolean' ? !!opts.allowEmptyArrays : defaults.allowEmptyArrays,
    allowPrototypes: typeof opts.allowPrototypes === 'boolean' ? opts.allowPrototypes : defaults.allowPrototypes,
    allowSparse: typeof opts.allowSparse === 'boolean' ? opts.allowSparse : defaults.allowSparse,
    arrayLimit: typeof opts.arrayLimit === 'number' ? opts.arrayLimit : defaults.arrayLimit,
    charset,
    charsetSentinel: typeof opts.charsetSentinel === 'boolean' ? opts.charsetSentinel : defaults.charsetSentinel,
    comma: typeof opts.comma === 'boolean' ? opts.comma : defaults.comma,
    decodeDotInKeys: typeof opts.decodeDotInKeys === 'boolean' ? opts.decodeDotInKeys : defaults.decodeDotInKeys,
    decoder: typeof opts.decoder === 'function' ? opts.decoder : defaults.decoder,
    delimiter: typeof opts.delimiter === 'string' || utils.isRegExp(opts.delimiter) ? opts.delimiter : defaults.delimiter,
    // eslint-disable-next-line no-implicit-coercion
    depth: typeof opts.depth === 'number' || opts.depth === false ? +opts.depth : defaults.depth,
    duplicates,
    ignoreQueryPrefix: opts.ignoreQueryPrefix === true,
    interpretNumericEntities: typeof opts.interpretNumericEntities === 'boolean' ? opts.interpretNumericEntities : defaults.interpretNumericEntities,
    parameterLimit: typeof opts.parameterLimit === 'number' ? opts.parameterLimit : defaults.parameterLimit,
    parseArrays: opts.parseArrays !== false,
    plainObjects: typeof opts.plainObjects === 'boolean' ? opts.plainObjects : defaults.plainObjects,
    strictDepth: typeof opts.strictDepth === 'boolean' ? !!opts.strictDepth : defaults.strictDepth,
    strictMerge: typeof opts.strictMerge === 'boolean' ? !!opts.strictMerge : defaults.strictMerge,
    strictNullHandling: typeof opts.strictNullHandling === 'boolean' ? opts.strictNullHandling : defaults.strictNullHandling,
    throwOnLimitExceeded: typeof opts.throwOnLimitExceeded === 'boolean' ? opts.throwOnLimitExceeded : false,
  };
}

// ---------------------------------------------------------------- WASM path

const UNLIMITED = T.UNLIMITED;
const DELIM_UNSUPPORTED = /[%[\]5BbDd]|[^\x00-\x7f]/;
const ALWAYS_THROW = 1; // sentinel from coreOptions()
const optionCache = new WeakMap<Options, Uint32Array | typeof ALWAYS_THROW | null>();

/** Convert qs options to the core's `Options` words (see docs/TAPE.md). Returns null if the JS parser has to handle them. */
function coreOptions(o: Options): Uint32Array | typeof ALWAYS_THROW | null {
  const cached = optionCache.get(o);
  if (cached !== undefined) return cached;
  const r = computeCoreOptions(o);
  optionCache.set(o, r);
  return r;
}

function computeCoreOptions(o: Options): Uint32Array | typeof ALWAYS_THROW | null {
  if (o.decoder !== utils.decode) return null;
  const d = o.delimiter;
  if (typeof d !== 'string' || d.length === 0 || d.length > 8 || DELIM_UNSUPPORTED.test(d)) return null;

  const dp = o.depth;
  if (dp !== dp) return null; // NaN has its own (odd) qs semantics
  const depth = dp <= 0 ? 0 : dp >= UNLIMITED ? UNLIMITED : Math.ceil(dp);

  const al = o.arrayLimit;
  let arrayLimit: number;
  if (al !== al || al <= 0) arrayLimit = 0;
  else if (al === Infinity) arrayLimit = UNLIMITED;
  else if (al > UNLIMITED - 1) return null;
  else arrayLimit = Math.ceil(al);

  const pl = o.parameterLimit;
  const thr = o.throwOnLimitExceeded;
  let splitLimit: number;
  let throwAbove = UNLIMITED;
  if (pl === Infinity) {
    splitLimit = UNLIMITED;
  } else {
    splitLimit = (thr ? pl + 1 : pl) >>> 0; // String#split's ToUint32
    if (thr) {
      if (pl < 0) return ALWAYS_THROW; // `parts.length > negative` always holds
      if (pl === pl) throwAbove = Math.min(Math.floor(pl), UNLIMITED);
    }
  }

  let flags = 0;
  if (o.allowDots) flags |= T.OPT_ALLOW_DOTS;
  if (o.allowPrototypes) flags |= T.OPT_ALLOW_PROTOTYPES;
  if (o.plainObjects) flags |= T.OPT_PLAIN_OBJECTS;
  if (o.comma) flags |= T.OPT_COMMA;
  if (o.decodeDotInKeys) flags |= T.OPT_DECODE_DOT_IN_KEYS;
  if (o.ignoreQueryPrefix) flags |= T.OPT_IGNORE_QUERY_PREFIX;
  if (o.parseArrays) flags |= T.OPT_PARSE_ARRAYS;
  if (o.strictDepth) flags |= T.OPT_STRICT_DEPTH;
  if (thr) flags |= T.OPT_THROW_ON_LIMIT;
  if (o.charset === 'iso-8859-1') flags |= T.OPT_CHARSET_ISO;
  if (o.charsetSentinel) flags |= T.OPT_CHARSET_SENTINEL;

  const w = new Uint32Array(T.OPTIONS_WORDS);
  w[T.O_FLAGS] = flags;
  w[T.O_DEPTH] = depth;
  w[T.O_SPLIT_LIMIT] = splitLimit;
  w[T.O_THROW_ABOVE] = throwAbove;
  w[T.O_ARRAY_LIMIT] = arrayLimit;
  w[T.O_DELIM_LEN] = d.length;
  const bytes = new Uint8Array(w.buffer, T.O_DELIM_BYTES * 4, 8);
  for (let i = 0; i < d.length; i++) bytes[i] = d.charCodeAt(i);
  return w;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const isWellFormed: (s: string) => boolean = typeof (String.prototype as any).isWellFormed === 'function'
  ? (s) => (s as any).isWellFormed()
  : (s) => !LONE_SURROGATE.test(s);
const MAX_INPUT = Math.floor(T.REF_LEN_MASK / 3);


// qs's prototype guard is `has.call(Object.prototype, name)` against the *live*
// prototype; the core hard-codes its 12 standard names. If anything has been added
// to (or removed from) Object.prototype, take the JS path, which checks live.
const STANDARD_PROTO_NAMES = [
  'constructor', '__defineGetter__', '__defineSetter__', 'hasOwnProperty', '__lookupGetter__',
  '__lookupSetter__', 'isPrototypeOf', 'propertyIsEnumerable', 'toString', 'valueOf', '__proto__',
  'toLocaleString',
];
const standardProtoSet = new Set(STANDARD_PROTO_NAMES);
const objectProtoIsStandard = (): boolean => {
  const names = Object.getOwnPropertyNames(Object.prototype);
  if (names.length !== STANDARD_PROTO_NAMES.length) return false;
  for (let i = 0; i < names.length; i++) if (!standardProtoSet.has(names[i])) return false;
  return true;
};

// Writing to an array index the array doesn't own goes through the prototype
// chain, so an index property inherited from Array.prototype (or Object.prototype)
// can run code or change what's stored. qs hits that from its own internal arrays
// (key segments, compact()'s work queue) as well as from the result, and our
// arrays differ from its arrays. So if any index either library could write is
// inherited, the JS parser takes over: it's qs's code, so it does exactly what qs
// does. `bound` comes from the core and caps every array's length. Probing with
// `in` costs well under a nanosecond per index and walks both prototypes; past a
// couple of thousand it's cheaper to list own keys, where indices come first.
const ARRAY_INDEX = /^(?:0|[1-9]\d*)$/;
const firstIsIndex = (proto: object): boolean => {
  const first = Object.getOwnPropertyNames(proto)[0];
  return first !== undefined && ARRAY_INDEX.test(first) && Number(first) < 4294967295;
};
const inheritedIndexBelow = (bound: number): boolean => {
  if (bound > 2048) return firstIsIndex(Array.prototype) || firstIsIndex(Object.prototype);
  for (let i = 0; i < bound; i++) if (i in Array.prototype) return true;
  return false;
};

// Bytes handed to JS are always valid UTF-8 (TextEncoder output, or validated by
// the core), so short strings can skip TextDecoder's per-call overhead.
const bytesToString = (u8: Uint8Array, at: number, len: number, ascii: boolean): string => {
  if (len > 64) return textDecoder.decode(u8.subarray(at, at + len));
  const end = at + len;
  let s = '';
  if (ascii) {
    for (let i = at; i < end; i++) s += fromCharCode(u8[i]);
    return s;
  }
  for (let i = at; i < end;) {
    const c = u8[i];
    if (c < 0x80) {
      s += fromCharCode(c);
      i += 1;
    } else if (c < 0xe0) {
      s += fromCharCode(((c & 0x1f) << 6) | (u8[i + 1] & 0x3f));
      i += 2;
    } else if (c < 0xf0) {
      s += fromCharCode(((c & 0x0f) << 12) | ((u8[i + 1] & 0x3f) << 6) | (u8[i + 2] & 0x3f));
      i += 3;
    } else {
      const cp = (((c & 0x07) << 18) | ((u8[i + 1] & 0x3f) << 12) | ((u8[i + 2] & 0x3f) << 6) | (u8[i + 3] & 0x3f)) - 0x10000;
      s += fromCharCode(0xd800 | (cp >> 10), 0xdc00 | (cp & 0x3ff));
      i += 4;
    }
  }
  return s;
};

/** Encode `str` into the input buffer. Returns the byte length, or -1 if the JS parser has to handle it. */
function writeInput(e: Engine, str: string, extra = 0): number {
  const n = str.length;
  const ptr = e.ex.rustqs_input(n * 3 + extra);
  refresh(e);
  const u8 = e.u8;
  // Short ASCII strings: a plain loop beats encodeInto's call overhead.
  if (n <= 512) {
    let i = 0;
    for (; i < n; i++) {
      const c = str.charCodeAt(i);
      if (c >= 0x80) break;
      u8[ptr + i] = c;
    }
    if (i === n) return n;
  }
  const written = textEncoder.encodeInto(str, u8.subarray(ptr, ptr + n * 3)).written!;
  if (written !== n && !isWellFormed(str)) return -1; // TextEncoder would turn lone surrogates into U+FFFD
  return written;
}

/** A finished tape and the bytes its string refs point into. */
interface Tape {
  i32: Int32Array;
  /** Word index of the tape header in `i32`. */
  tp: number;
  str: string;
  /** Input bytes. Empty for snapshots of ASCII input, where refs slice `str` instead. */
  inBytes: Uint8Array;
  inPtr: number;
  scBytes: Uint8Array;
  scPtr: number;
}

/** Returned by `hydrate` when this input has to go through the plain JS parser. */
const FALLBACK = Symbol('fallback');
/** `hydrate` mode that returns the result's top-level keys without building values. */
const KEYS = Symbol('keys');

interface Only {
  key: string;
  bytes: Uint8Array;
}

/**
 * Run the core over `str` and pass the engine to `use`, which must finish with
 * the tape before returning. Returns FALLBACK when the JS parser has to handle
 * the input instead. With `only`, the core skips pairs that can't belong to that
 * top-level key.
 */
function withCore<R>(str: string, o: Options, only: Only | undefined, use: (e: Engine) => R): R | typeof FALLBACK {
  if (str.length > MAX_INPUT) return FALLBACK;
  const words = coreOptions(o);
  if (words === null) return FALLBACK;
  if (words === ALWAYS_THROW) throw paramLimitError(o.parameterLimit);
  const e = acquire();
  if (!e) return FALLBACK;
  try {
    const status = runCore(e, str, words, only);
    if (status === T.Status.ParameterLimitExceeded) throw paramLimitError(o.parameterLimit);
    return status === T.Status.Ok ? use(e) : FALLBACK;
  } finally {
    release(e);
  }
}

function runCore(e: Engine, str: string, words: Uint32Array, only: Only | undefined): number {
  const len = writeInput(e, str, only ? only.bytes.length : 0);
  if (len < 0) return T.Status.Unsupported;
  e.u32.set(words, e.optionsPtr);
  let status: number;
  if (only) {
    e.u8.set(only.bytes, e.ex.rustqs_input(0) + len);
    status = e.ex.rustqs_parse_only(len, only.bytes.length);
  } else {
    status = e.ex.rustqs_parse(len);
  }
  refresh(e);
  return status;
}

/** A view of the tape that is valid until the next call into the engine. */
function liveTape(e: Engine, str: string): Tape {
  return {
    i32: e.i32,
    tp: e.ex.rustqs_tape() >>> 2,
    str,
    inBytes: e.u8,
    inPtr: e.ex.rustqs_input(0),
    scBytes: e.u8,
    scPtr: e.ex.rustqs_scratch(),
  };
}

/** A copy of the tape that outlives later parses. */
function snapshotTape(e: Engine, str: string): Tape {
  const live = liveTape(e, str);
  const { i32, tp } = live;
  const ascii = (i32[tp + T.H_FLAGS] & T.HF_INPUT_ASCII) !== 0;
  return {
    i32: i32.slice(tp, tp + i32[tp + T.H_TAPE_LEN]),
    tp: 0,
    str,
    inBytes: ascii ? new Uint8Array(0) : e.u8.slice(live.inPtr, live.inPtr + str.length * 3),
    inPtr: 0,
    scBytes: e.u8.slice(live.scPtr, live.scPtr + i32[tp + T.H_SCRATCH_LEN]),
    scPtr: 0,
  };
}

export function parseWasm(str: string, o: Options): any {
  const r = withCore(str, o, undefined, (e) => hydrate(liveTape(e, str), o));
  return r === FALLBACK ? undefined : r;
}

/**
 * Turn a tape into qs's result.
 *
 * With `only`, build just `result[only.key]` and return it (or undefined if the
 * result wouldn't have that own property). Values for other keys are never decoded.
 * With KEYS, return the result's top-level keys. Both return FALLBACK when the
 * shortcut can't be taken safely and the caller should do a full parse.
 */
function hydrate(t: Tape, o: Options, only?: Only | typeof KEYS): any {
  // Int32 view: tape words stay small integers in V8 instead of boxed doubles
  // when bit 31 is set. Unsigned values are recovered with `>>> 0`.
  const { i32, tp, str } = t;
  const pairs = i32[tp + T.H_PAIRS];
  const hflags = i32[tp + T.H_FLAGS];
  const asciiInput = (hflags & T.HF_INPUT_ASCII) !== 0;

  const S = (off: number, meta: number): string => {
    const len = meta & T.REF_LEN_MASK;
    if (len === 0) return '';
    if ((meta & T.REF_SCRATCH) !== 0) return bytesToString(t.scBytes, t.scPtr + off, len, (meta & T.REF_ASCII) !== 0);
    if (asciiInput) return str.slice(off, off + len);
    return bytesToString(t.inBytes, t.inPtr + off, len, (meta & T.REF_ASCII) !== 0);
  };
  const keyOf = (rp: number) => S(i32[rp + 3], i32[rp + 4]);

  const arrayLimit = o.arrayLimit;
  const thr = o.throwOnLimitExceeded;
  const plain = o.plainObjects;
  const dupCombine = o.duplicates === 'combine';
  const dupLast = o.duplicates === 'last';
  const entities = o.interpretNumericEntities && (hflags & T.HF_CHARSET_ISO) !== 0;
  const comma = o.comma;
  const nullValue = o.strictNullHandling ? null : '';
  const guardOn = !plain && !o.allowPrototypes;
  const nested = (hflags & T.HF_NESTED) !== 0;
  const wantKey = typeof only === 'object' ? only : undefined;

  // A key that is currently on Object.prototype never ends up in the result.
  if (wantKey && guardOn && has.call(Object.prototype, wantKey.key)) return undefined;

  if (recsBuf.length < pairs) recsBuf = new Int32Array(pairs * 2);
  const recs = recsBuf;
  for (let p = 0, pos = tp + T.HEADER_WORDS; p < pairs; p++) {
    recs[p] = pos;
    pos += T.PAIR_HEADER_WORDS + 2 * ((i32[pos] & T.PAIR_SEG_MASK) + i32[pos + 1]);
  }

  // Groups whose first segment is the requested key. A top-level segment that
  // isn't a plain name (`[0]=x`, `[]=x`) gets spread across the result by merge(),
  // so filtering by name would be wrong; give up and parse everything.
  let wanted: Uint8Array | undefined;
  let wantedNested = false;
  if (only !== undefined) {
    if (wantKey) {
      if (wantedBuf.length < pairs) wantedBuf = new Uint8Array(pairs * 2);
      wanted = wantedBuf;
      wanted.fill(0, 0, pairs);
    }
    let found = false;
    for (let p = 0; p < pairs; p++) {
      const rp = recs[p];
      if (i32[rp + 2] !== p || (i32[rp] & T.PF_DEAD) !== 0) continue;
      const meta = i32[rp + T.PAIR_HEADER_WORDS + 1];
      if (((meta >>> T.REF_KIND_SHIFT) & 7) !== T.KIND_NAMED) return FALLBACK;
      if (wanted && refEquals(t, i32[rp + T.PAIR_HEADER_WORDS], meta, wantKey!.bytes)) {
        wanted[p] = 1;
        found = true;
        if ((i32[rp] & T.PAIR_SEG_MASK) > 1) wantedNested = true;
      }
    }
    if (wanted && !found) {
      // The key might have been dropped by the core's guard for a name that has
      // since been deleted from Object.prototype.
      if (guardOn && (hflags & T.HF_DEAD_SEEN) !== 0 && !objectProtoIsStandard()) return FALLBACK;
      return undefined;
    }
  }

  // The core guards the 12 standard Object.prototype names, while qs checks
  // whatever is on Object.prototype right now. We only need the full comparison
  // when the core dropped something (a standard name might have been deleted
  // since), when the part we're building is nested (the guard runs on every
  // segment), or when dead pairs still count toward limit errors. Flat keys are
  // checked one by one below, the same way qs does it.
  // With allowPrototypes, results are plain objects and nothing is filtered, so an
  // accessor someone added to Object.prototype would run on assignment. qs assigns
  // each value twice (into a chain object, then during merge) and we don't, so in
  // that case let the JS parser do it qs's way.
  const nestedPart = wantKey ? wantedNested : nested;
  const protoMatters = guardOn ? (hflags & T.HF_DEAD_SEEN) !== 0 || nestedPart || thr : !plain;
  if (protoMatters && !objectProtoIsStandard()) return FALLBACK;
  if (inheritedIndexBelow(i32[tp + T.H_ARRAY_BOUND] >>> 0)) return FALLBACK;
  const isLiveGroup = (p: number) => i32[recs[p] + 2] === p && (i32[recs[p]] & T.PF_DEAD) === 0;

  // Phase 1, qs's parseValues. The core already grouped equal keys: pair p
  // belongs to group i32[rec + 2], the ordinal of that key's first occurrence.
  const vals: any[] = new Array(pairs);
  if (only !== KEYS) {
    for (let p = 0; p < pairs; p++) {
      const rp = recs[p];
      const w0 = i32[rp];
      const g = i32[rp + 2];
      if (wanted && wanted[g] === 0) continue;
      const nv = i32[rp + 1];
      const vpos = rp + T.PAIR_HEADER_WORDS + 2 * (w0 & T.PAIR_SEG_MASK);
      const dead = (w0 & T.PF_DEAD) !== 0; // nobody ever sees a dead pair's value
      const emptyBracket = (w0 & T.PF_EMPTY_BRACKET) !== 0;
      const existing = g !== p;

      let val: any;
      if ((w0 & T.PF_NO_VALUE) !== 0) {
        val = nullValue;
      } else if (nv > 1) {
        if (thr && nv - 1 >= arrayLimit) throw arrayLimitError(arrayLimit);
        val = new Array(nv);
        for (let i = 0; i < nv; i++) val[i] = dead ? '' : S(i32[vpos + 2 * i], i32[vpos + 2 * i + 1]);
      } else {
        if (thr && existing) {
          const ex = vals[g];
          const cur = isArray(ex) && (dupCombine || emptyBracket) ? ex.length : 0;
          if (cur >= arrayLimit && cur > 0) throw arrayLimitError(arrayLimit);
        }
        val = dead ? '' : S(i32[vpos], i32[vpos + 1]);
      }

      if (val && entities) val = utils.maybeMap(val, (v: any) => (v ? interpretNumericEntities(String(v)) : v));
      if (emptyBracket) val = isArray(val) ? [val] : val;
      if (comma && isArray(val) && val.length > arrayLimit) val = utils.combine([], val, arrayLimit, plain, thr);

      if (!existing) vals[p] = val;
      else if (dupCombine || emptyBracket) vals[g] = utils.combine(vals[g], val, arrayLimit, plain, thr);
      else if (dupLast) vals[g] = val;
    }
  }

  let result: any = plain ? Object.create(null) : {};

  if (!nested || only === KEYS) {
    // Flat input: each live key is a single plain name and keys are unique per
    // group, so qs's merge() comes down to assignment and compact() does nothing.
    // KEYS mode lands here too, since it only needs the first segment's name.
    for (let p = 0; p < pairs; p++) {
      if (!isLiveGroup(p) || (wanted && wanted[p] === 0)) continue;
      if (wantKey) return vals[p];
      const rp = recs[p];
      const key = only === KEYS ? S(i32[rp + T.PAIR_HEADER_WORDS], i32[rp + T.PAIR_HEADER_WORDS + 1]) : keyOf(rp);
      if (guardOn && !thr && has.call(Object.prototype, key)) continue; // not one of the standard 12
      result[key] = only === KEYS ? true : vals[p];
    }
    return only === KEYS ? Object.keys(result) : result;
  }

  // Phase 2, qs's parseKeys + merge, over groups in the order Object.keys(tempObj)
  // would give: array-index keys ascending, then everything else by first occurrence.
  let order: number[] | undefined;
  for (let p = 0; p < pairs; p++) {
    if (i32[recs[p] + 2] === p && (i32[recs[p]] & T.PF_INDEX_KEY) !== 0) (order ??= []).push(p);
  }
  if (order) {
    order.sort((x, y) => Number(keyOf(recs[x])) - Number(keyOf(recs[y])));
    for (let p = 0; p < pairs; p++) {
      if (i32[recs[p] + 2] === p && (i32[recs[p]] & T.PF_INDEX_KEY) === 0) order.push(p);
    }
  }

  // qs's parseObject: the object chain for segments [from, n) wrapped around `leaf`.
  const buildChain = (rp: number, from: number, n: number, leaf: any): any => {
    for (let i = n - 1; i >= from; --i) {
      const sw0 = i32[rp + T.PAIR_HEADER_WORDS + 2 * i];
      const sw1 = i32[rp + T.PAIR_HEADER_WORDS + 1 + 2 * i];
      const kind = (sw1 >>> T.REF_KIND_SHIFT) & 7;
      let obj: any;
      if (kind === T.KIND_PUSH) {
        if (utils.isOverflow(leaf)) obj = leaf;
        else if (o.allowEmptyArrays && (leaf === '' || (o.strictNullHandling && leaf === null))) obj = [];
        else obj = utils.combine([], leaf, arrayLimit, plain, thr);
      } else if (kind === T.KIND_INDEX) {
        obj = [];
        obj[sw0 >>> 0] = leaf;
      } else {
        obj = plain ? Object.create(null) : {};
        switch (kind) {
          case T.KIND_NAMED:
            obj[S(sw0, sw1)] = leaf;
            break;
          case T.KIND_ZERO:
            obj[0] = leaf;
            break;
          case T.KIND_PROTO:
            break;
          default: {
            // INDEX_STR, OVERFLOW and MAYBE_INDEX are decided numerically, like qs does.
            const name = S(sw0, sw1);
            const index = parseInt(name, 10);
            if (kind === T.KIND_MAYBE_INDEX && String(index) !== name) {
              obj[name] = leaf;
            } else if (kind === T.KIND_INDEX_STR || (kind === T.KIND_MAYBE_INDEX && index < arrayLimit)) {
              obj = [];
              obj[index] = leaf;
            } else if (thr) {
              throw arrayLimitError(arrayLimit);
            } else {
              obj[index] = leaf;
              utils.markOverflow(obj, index);
            }
          }
        }
      }
      leaf = obj;
    }
    return leaf;
  };

  // Does the same as `merge(target, buildChain(rp, i, n, leaf), o)`, but skips
  // building the chain where merge() would only walk down it. When the segment is
  // a plain name and the target is a plain object with no overflow/conflict
  // bookkeeping, merge() either recurses into the existing child or assigns the
  // new sub-chain, so we do that directly. Array indices into an array follow
  // merge()'s array branch. Everything else is handed to merge() at that level.
  // Named levels can't throw, so errors still come out in qs's order.
  const place = (target: any, rp: number, i: number, n: number, leaf: any): any => {
    const sw1 = i32[rp + T.PAIR_HEADER_WORDS + 1 + 2 * i];
    const kind = (sw1 >>> T.REF_KIND_SHIFT) & 7;
    const last = i === n - 1;
    if (kind === T.KIND_INDEX && isArray(target)) {
      // merge()'s array+array branch with a one-element sparse source like `[, , x]`,
      // where forEach only visits `idx`.
      const idx = i32[rp + T.PAIR_HEADER_WORDS + 2 * i] >>> 0;
      if (has.call(target, idx)) {
        const ti = target[idx];
        if (ti && typeof ti === 'object' && (!last || (leaf && typeof leaf === 'object'))) {
          target[idx] = last ? utils.merge(ti, leaf, o) : place(ti, rp, i + 1, n, leaf);
        } else {
          target[target.length] = last ? leaf : buildChain(rp, i + 1, n, leaf);
        }
      } else {
        target[idx] = last ? leaf : buildChain(rp, i + 1, n, leaf);
      }
      if (utils.countElements(target) > arrayLimit) {
        if (thr) throw arrayLimitError(arrayLimit);
        return utils.markOverflow(utils.arrayToObject(target, o), target.length - 1);
      }
      return target;
    }
    if (kind !== T.KIND_NAMED || !utils.isUntrackedPlainObject(target)) {
      return utils.merge(target, buildChain(rp, i, n, leaf), o);
    }
    const name = S(i32[rp + T.PAIR_HEADER_WORDS + 2 * i], sw1);
    if (last) {
      target[name] = has.call(target, name) ? utils.merge(target[name], leaf, o) : leaf;
    } else {
      target[name] = has.call(target, name) ? place(target[name], rp, i + 1, n, leaf) : buildChain(rp, i + 1, n, leaf);
    }
    return target;
  };

  for (let k = 0; k < pairs; k++) {
    let p = k;
    if (order) {
      if (k >= order.length) break;
      p = order[k];
    }
    if (!isLiveGroup(p) || (wanted && wanted[p] === 0)) continue;
    const rp = recs[p];
    const w0 = i32[rp];
    if ((w0 & T.PF_DEPTH_EXCEEDED) !== 0) throw depthError(o.depth);
    result = place(result, rp, 0, w0 & T.PAIR_SEG_MASK, vals[p]);
  }
  if (!o.allowSparse) result = utils.compact(result);
  if (wantKey) return has.call(result, wantKey.key) ? result[wantKey.key] : undefined;
  return result;
}

function refEquals(t: Tape, off: number, meta: number, bytes: Uint8Array): boolean {
  const len = meta & T.REF_LEN_MASK;
  if (len !== bytes.length) return false;
  if ((meta & T.REF_SCRATCH) !== 0) {
    const u = t.scBytes;
    const at = t.scPtr + off;
    for (let i = 0; i < len; i++) if (u[at + i] !== bytes[i]) return false;
    return true;
  }
  if (t.inBytes.length === 0) {
    for (let i = 0; i < len; i++) if (t.str.charCodeAt(off + i) !== bytes[i]) return false;
    return true;
  }
  const u = t.inBytes;
  const at = t.inPtr + off;
  for (let i = 0; i < len; i++) if (u[at + i] !== bytes[i]) return false;
  return true;
}

// ---------------------------------------------------------------- lazy access

const ownValue = (obj: any, key: string) => (has.call(obj, key) ? obj[key] : undefined);

// Scratch arrays reused across calls. They hold only numbers, so keeping them
// around doesn't retain anything from a previous query.
let recsBuf = new Int32Array(64);
let wantedBuf = new Uint8Array(64);

let lastOnly: Only | undefined;
const toOnly = (k: string): Only => {
  const key = String(k);
  if (lastOnly !== undefined && lastOnly.key === key) return lastOnly;
  let bytes: Uint8Array | undefined = new Uint8Array(key.length);
  for (let i = 0; i < key.length; i++) {
    const c = key.charCodeAt(i);
    if (c >= 0x80) {
      bytes = undefined;
      break;
    }
    bytes[i] = c;
  }
  lastOnly = { key, bytes: bytes ?? textEncoder.encode(key) };
  return lastOnly;
};

/**
 * `parse(str, opts)[key]` (own properties only) without building the rest of the
 * result. Only the strings that belong to `key` are created.
 *
 * Errors: the parameter limit is checked up front like parse(). Other errors
 * (array limits, strictDepth) are only raised for the parameter you asked for.
 */
export function getParam(str: any, key: string, opts?: any): any {
  const o = normalizeParseOptions(opts);
  if (typeof str === 'string' && str !== '') {
    const only = toOnly(key);
    const r = withCore(str, o, only, (e) => hydrate(liveTape(e, str), o, only));
    if (r !== FALLBACK) return r;
  }
  return ownValue(parse(str, opts), String(key));
}

/**
 * Scans `str` once and hands back an object you can query key by key. Each
 * `get()` builds only that key's value, so reading two parameters out of fifty
 * costs a fraction of a full parse.
 */
export class LazyQuery {
  private tape: Tape | undefined;
  private full: any;

  /** @internal */
  constructor(private readonly input: any, private readonly opts: any, private readonly o: Options) {
    if (typeof input === 'string' && input !== '') {
      const t = withCore(input, o, undefined, (e) => snapshotTape(e, input));
      if (t !== FALLBACK) this.tape = t;
    }
  }

  /** Same as `parse(str, opts)[key]` for own properties, otherwise undefined. */
  get(key: string): any {
    if (this.tape) {
      const r = hydrate(this.tape, this.o, toOnly(key));
      if (r !== FALLBACK) return r;
    }
    return ownValue(this.toObject(), String(key));
  }

  has(key: string): boolean {
    return this.get(key) !== undefined;
  }

  /** Top-level keys, in the order `Object.keys(parse(str, opts))` returns them. */
  keys(): string[] {
    if (this.tape && this.full === undefined) {
      const r = hydrate(this.tape, this.o, KEYS);
      if (r !== FALLBACK) return r;
    }
    return Object.keys(this.toObject());
  }

  /** The full result, identical to `parse(str, opts)`. Built once and cached. */
  toObject(): any {
    if (this.full === undefined) this.full = parse(this.input, this.opts);
    return this.full;
  }
}

export function parseLazy(str: any, opts?: any): LazyQuery {
  return new LazyQuery(str, opts, normalizeParseOptions(opts));
}

// ---------------------------------------------------------------- entry

export function parse(str: any, opts?: any): any {
  const options = normalizeParseOptions(opts);
  if (str === '' || str === null || typeof str === 'undefined') {
    return options.plainObjects ? Object.create(null) : {};
  }
  if (typeof str === 'string') {
    const r = parseWasm(str, options);
    if (r !== undefined) return r;
  }
  return parseJs(str, options);
}
