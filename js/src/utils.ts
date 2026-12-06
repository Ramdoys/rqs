// Port of qs 6.17.1 lib/utils.js (BSD-3-Clause, Copyright (c) 2014, Nathan LaFreniere
// and other contributors). It behaves the same; `side-channel` is replaced with
// WeakMap and Map, and `encode` has a fast path through encodeURIComponent.
/* eslint-disable @typescript-eslint/no-explicit-any */

import formats = require('./formats');

const has = Object.prototype.hasOwnProperty;
const isArray = Array.isArray;

// Overflow and conflict markers. Each maps an object to its current max numeric index.
const overflowChannel = new WeakMap<object, number>();
const conflictChannel = new WeakMap<object, number>();

export const markOverflow = (obj: any, maxIndex: number) => {
  overflowChannel.set(obj, maxIndex);
  return obj;
};
export const isOverflow = (obj: any): boolean =>
  obj !== null && typeof obj === 'object' && overflowChannel.has(obj);
const getMaxIndex = (obj: any) => overflowChannel.get(obj) as number;
const setMaxIndex = (obj: any, i: number) => overflowChannel.set(obj, i);
const markConflict = (obj: any, i: number) => {
  conflictChannel.set(obj, i);
  return obj;
};
const isConflict = (obj: any) => obj !== null && typeof obj === 'object' && conflictChannel.has(obj);
const getConflictIndex = (obj: any) => conflictChannel.get(obj) as number;

/** A non-array object that carries no overflow/conflict bookkeeping. */
export const isUntrackedPlainObject = (obj: any): boolean =>
  obj !== null && typeof obj === 'object' && !isArray(obj) && !overflowChannel.has(obj) && !conflictChannel.has(obj);

const hexTable: string[] = [];
for (let i = 0; i < 256; ++i) hexTable.push('%' + ((i < 16 ? '0' : '') + i.toString(16)).toUpperCase());

const limitError = (arrayLimit: number) =>
  new RangeError('Array limit exceeded. Only ' + arrayLimit + ' element' + (arrayLimit === 1 ? '' : 's') + ' allowed in an array.');

const compactQueue = (queue: { obj: any; prop: string }[]) => {
  while (queue.length > 1) {
    const item = queue.pop()!;
    const obj = item.obj[item.prop];
    if (isArray(obj)) {
      const compacted: any[] = [];
      for (let j = 0; j < obj.length; ++j) {
        if (typeof obj[j] !== 'undefined') compacted[compacted.length] = obj[j];
      }
      item.obj[item.prop] = compacted;
    }
  }
};

export const arrayToObject = (source: any[], options?: { plainObjects?: boolean }) => {
  const obj: any = options && options.plainObjects ? Object.create(null) : {};
  for (let i = 0; i < source.length; ++i) {
    if (typeof source[i] !== 'undefined') obj[i] = source[i];
  }
  return obj;
};

export const setProperty = (obj: any, key: string, value: any) => {
  if (key === '__proto__') {
    Object.defineProperty(obj, key, { configurable: true, enumerable: true, value, writable: true });
  } else {
    obj[key] = value;
  }
};

const maxNumericIndex = (obj: any, min: number) => {
  let max = min;
  const keys = Object.keys(obj);
  for (let i = 0; i < keys.length; ++i) {
    const num = parseInt(keys[i], 10);
    if (String(num) === keys[i] && num > max) max = num;
  }
  return max;
};

export const countElements = (arr: any[]) => {
  let count = 0;
  for (let i = 0; i < arr.length; ++i) if (has.call(arr, i)) count += 1;
  return count;
};

const limitedPair = (first: any, second: any, options: any) => {
  const pair = [first, second];
  if (options && typeof options.arrayLimit === 'number' && pair.length > options.arrayLimit) {
    if (options.throwOnLimitExceeded) throw limitError(options.arrayLimit);
    return markOverflow(arrayToObject(pair, options), 1);
  }
  return pair;
};

export const merge = (target: any, source: any, options?: any): any => {
  if (!source) return target;

  if (typeof source !== 'object' && typeof source !== 'function') {
    if (isArray(target)) {
      const nextIndex = target.length;
      if (options && typeof options.arrayLimit === 'number' && countElements(target) >= options.arrayLimit) {
        if (options.throwOnLimitExceeded) throw limitError(options.arrayLimit);
        return markOverflow(arrayToObject(target.concat(source), options), nextIndex);
      }
      target[nextIndex] = source;
    } else if (target && typeof target === 'object') {
      if (isOverflow(target)) {
        const newIndex = getMaxIndex(target) + 1;
        target[newIndex] = source;
        setMaxIndex(target, newIndex);
      } else if (options && options.strictMerge && isConflict(target)) {
        const nextConflict = getConflictIndex(target) + 1;
        if (options.throwOnLimitExceeded && typeof options.arrayLimit === 'number' && nextConflict >= options.arrayLimit) {
          throw limitError(options.arrayLimit);
        }
        target[nextConflict] = source;
        markConflict(target, nextConflict);
      } else if (options && options.strictMerge) {
        const conflict = limitedPair(target, source, options);
        return isArray(conflict) ? markConflict(conflict, 1) : conflict;
      } else if ((options && (options.plainObjects || options.allowPrototypes)) || !has.call(Object.prototype, source)) {
        target[source] = true;
      }
    } else {
      return limitedPair(target, source, options);
    }
    return target;
  }

  if (!target || typeof target !== 'object') {
    if (isOverflow(source)) {
      const sourceKeys = Object.keys(source);
      const result: any = options && options.plainObjects ? Object.create(null) : {};
      result[0] = target;
      for (let m = 0; m < sourceKeys.length; m++) {
        const oldKey = parseInt(sourceKeys[m], 10);
        result[oldKey + 1] = source[sourceKeys[m]];
      }
      return markOverflow(result, getMaxIndex(source) + 1);
    }
    const combined = [target].concat(source);
    if (options && typeof options.arrayLimit === 'number' && combined.length > options.arrayLimit) {
      if (options.throwOnLimitExceeded) throw limitError(options.arrayLimit);
      return markOverflow(arrayToObject(combined, options), combined.length - 1);
    }
    return combined;
  }

  let mergeTarget = target;
  if (isArray(target) && !isArray(source)) {
    mergeTarget = arrayToObject(target, options);
    if (isConflict(target)) markConflict(mergeTarget, target.length - 1);
  }

  if (isArray(target) && isArray(source)) {
    source.forEach((item: any, i: number) => {
      if (has.call(target, i)) {
        const targetItem = target[i];
        if (targetItem && typeof targetItem === 'object' && item && typeof item === 'object') {
          target[i] = merge(targetItem, item, options);
        } else {
          target[target.length] = item;
        }
      } else {
        target[i] = item;
      }
    });
    if (options && typeof options.arrayLimit === 'number' && countElements(target) > options.arrayLimit) {
      if (options.throwOnLimitExceeded) throw limitError(options.arrayLimit);
      return markOverflow(arrayToObject(target, options), target.length - 1);
    }
    return target;
  }

  return Object.keys(source).reduce((acc, key) => {
    const value = source[key];
    if (has.call(acc, key)) setProperty(acc, key, merge(acc[key], value, options));
    else setProperty(acc, key, value);

    if (isOverflow(source) && !isOverflow(acc)) markOverflow(acc, maxNumericIndex(acc, getMaxIndex(source)));
    if (isOverflow(acc)) {
      const keyNum = parseInt(key, 10);
      if (String(keyNum) === key && keyNum >= 0 && keyNum > getMaxIndex(acc)) setMaxIndex(acc, keyNum);
    }
    if (isConflict(acc)) {
      const conflictKey = parseInt(key, 10);
      if (String(conflictKey) === key && conflictKey > getConflictIndex(acc)) markConflict(acc, conflictKey);
    }
    return acc;
  }, mergeTarget);
};

export const assign = (target: any, source: any) =>
  Object.keys(source).reduce((acc, key) => {
    setProperty(acc, key, source[key]);
    return acc;
  }, target);

const PLUS = /\+/g;
const ISO_ESCAPE = /%[0-9a-f]{2}/gi;

export const decode = (str: any, _defaultDecoder?: any, charset?: string): any => {
  if (typeof str === 'string' && str.indexOf('%') === -1) {
    return str.indexOf('+') === -1 ? str : str.replace(PLUS, ' ');
  }
  const strWithoutPlus = str.replace(PLUS, ' ');
  if (charset === 'iso-8859-1') return strWithoutPlus.replace(ISO_ESCAPE, unescape);
  try {
    return decodeURIComponent(strWithoutPlus);
  } catch {
    return strWithoutPlus;
  }
};

const hasToPrimitive = typeof Symbol === 'function' && typeof Symbol.toPrimitive === 'symbol';
const arrayJoin = Array.prototype.join;
const arrayToString = Array.prototype.toString;
const objectToString = Object.prototype.toString;

export const toCoercible = (value: any, joining?: Set<any>): any => {
  if (!value || (typeof value !== 'object' && typeof value !== 'function')) return value;
  if (hasToPrimitive && value[Symbol.toPrimitive] != null) return value;
  if (isArray(value) && value.toString === arrayToString && value.join === arrayJoin) {
    const ancestors = joining || new Set();
    if (ancestors.has(value)) return '';
    ancestors.add(value);
    let copy: any[] | undefined;
    for (let i = 0; i < value.length; i += 1) {
      const item = value[i];
      const coerced = toCoercible(item, ancestors);
      if (!copy && coerced !== item) {
        copy = [];
        for (let j = 0; j < i; j += 1) copy[j] = value[j];
      }
      if (copy) copy[i] = coerced;
    }
    ancestors.delete(value);
    return copy || value;
  }
  if (typeof value.toString === 'function') return value;
  const valueOf = value.valueOf;
  if (typeof valueOf === 'function') {
    const primitive = valueOf.call(value);
    if (!primitive || (typeof primitive !== 'object' && typeof primitive !== 'function')) return String(primitive);
  }
  return objectToString.call(value);
};

// encodeURIComponent leaves A-Za-z0-9 - _ . ! ~ * ' ( ) unescaped. qs's RFC3986 set is
// A-Za-z0-9 - _ . ~ ; RFC1738 adds ( ) ; WHATWG drops ~ and adds *.
const SAFE_3986 = /^[A-Za-z0-9\-_.~]*$/;
const FIX_3986 = /[!'()*]/g;
const FIX_1738 = /[!'*]/g;
const FIX_WHATWG = /[!'()~]/g;
const fixChar = (c: string) => hexTable[c.charCodeAt(0)];

const slowEncode = (string: string, format: string | undefined) => {
  const limit = 1024;
  let out = '';
  for (let j = 0; j < string.length; j += limit) {
    let segment = string.length >= limit ? string.slice(j, j + limit) : string;
    if (j + limit < string.length) {
      const last = segment.charCodeAt(segment.length - 1);
      if (last >= 0xd800 && last <= 0xdbff) {
        segment = segment.slice(0, -1);
        j -= 1;
      }
    }
    const arr: string[] = [];
    for (let i = 0; i < segment.length; ++i) {
      let c = segment.charCodeAt(i);
      if (
        c === 0x2d || c === 0x2e || c === 0x5f
        || (c === 0x7e && format !== formats.WHATWG)
        || (c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a)
        || (format === formats.RFC1738 && (c === 0x28 || c === 0x29))
        || (format === formats.WHATWG && c === 0x2a)
      ) {
        arr[arr.length] = segment.charAt(i);
        continue;
      }
      if (c < 0x80) {
        arr[arr.length] = hexTable[c];
        continue;
      }
      if (c < 0x800) {
        arr[arr.length] = hexTable[0xc0 | (c >> 6)] + hexTable[0x80 | (c & 0x3f)];
        continue;
      }
      if (c < 0xd800 || c >= 0xe000) {
        arr[arr.length] = hexTable[0xe0 | (c >> 12)] + hexTable[0x80 | ((c >> 6) & 0x3f)] + hexTable[0x80 | (c & 0x3f)];
        continue;
      }
      const next = segment.charCodeAt(i + 1);
      if (c <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
        i += 1;
        c = 0x10000 + (((c & 0x3ff) << 10) | (next & 0x3ff));
        arr[arr.length] = hexTable[0xf0 | (c >> 18)] + hexTable[0x80 | ((c >> 12) & 0x3f)]
          + hexTable[0x80 | ((c >> 6) & 0x3f)] + hexTable[0x80 | (c & 0x3f)];
      } else {
        arr[arr.length] = '%EF%BF%BD';
      }
    }
    out += arr.join('');
  }
  return out;
};

export const encode = (str: any, _defaultEncoder?: any, charset?: string, _kind?: string, format?: string): string => {
  if (str.length === 0) return str;
  let string: string = str;
  if (typeof str === 'symbol') string = Symbol.prototype.toString.call(str);
  else if (typeof str !== 'string') string = String(toCoercible(str));

  if (charset === 'iso-8859-1') {
    return escape(string)
      .replace(/%u[0-9a-f]{4}/gi, ($0) => '%26%23' + parseInt($0.slice(2), 16) + '%3B')
      .replace(/\+/g, '%2B');
  }

  if (format !== formats.WHATWG && SAFE_3986.test(string)) return string;
  let enc: string;
  try {
    enc = encodeURIComponent(string); // native; throws only on lone surrogates
  } catch {
    return slowEncode(string, format);
  }
  if (format === formats.RFC1738) return enc.replace(FIX_1738, fixChar);
  if (format === formats.WHATWG) return enc.replace(FIX_WHATWG, fixChar);
  return enc.replace(FIX_3986, fixChar);
};

export const compact = (value: any) => {
  const queue = [{ obj: { o: value } as any, prop: 'o' }];
  const refs = new Set<any>();
  for (let i = 0; i < queue.length; ++i) {
    const item = queue[i];
    const obj = item.obj[item.prop];
    const keys = Object.keys(obj);
    for (let j = 0; j < keys.length; ++j) {
      const key = keys[j];
      const val = obj[key];
      if (typeof val === 'object' && val !== null && !refs.has(val)) {
        queue[queue.length] = { obj, prop: key };
        refs.add(val);
      }
    }
  }
  compactQueue(queue);
  return value;
};

export const isRegExp = (obj: any) => Object.prototype.toString.call(obj) === '[object RegExp]';

export const isBuffer = (obj: any) => {
  if (!obj || typeof obj !== 'object') return false;
  return !!(obj.constructor && typeof obj.constructor.isBuffer === 'function' && obj.constructor.isBuffer(obj));
};

export const combine = (a: any, b: any, arrayLimit: number, plainObjects?: boolean, throwOnLimitExceeded?: boolean) => {
  if (isOverflow(a)) {
    if (throwOnLimitExceeded) throw limitError(arrayLimit);
    const bValues = isArray(b) ? b : [b];
    let newIndex = getMaxIndex(a);
    for (let i = 0; i < bValues.length; ++i) {
      newIndex += 1;
      a[newIndex] = bValues[i];
    }
    setMaxIndex(a, newIndex);
    return a;
  }
  const result = ([] as any[]).concat(a, b);
  if (result.length > arrayLimit) {
    if (throwOnLimitExceeded) throw limitError(arrayLimit);
    return markOverflow(arrayToObject(result, { plainObjects }), result.length - 1);
  }
  return result;
};

export const maybeMap = (val: any, fn: (v: any) => any) => {
  if (isArray(val)) {
    const mapped: any[] = [];
    for (let i = 0; i < val.length; i += 1) mapped[mapped.length] = fn(val[i]);
    return mapped;
  }
  return fn(val);
};
