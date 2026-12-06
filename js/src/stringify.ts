// Port of qs 6.17.1 lib/stringify.js (BSD-3-Clause). It behaves the same; the
// side-channel chain qs uses for cycle detection is a chain of Maps here.
/* eslint-disable @typescript-eslint/no-explicit-any */

import * as utils from './utils';
import formats = require('./formats');

type Format = 'RFC1738' | 'RFC3986' | 'WHATWG';

const has = Object.prototype.hasOwnProperty;
const isArray = Array.isArray;

const arrayPrefixGenerators: Record<string, any> = {
  brackets: (prefix: string) => prefix + '[]',
  comma: 'comma',
  indices: (prefix: string, key: string) => prefix + '[' + key + ']',
  repeat: (prefix: string) => prefix,
};

const pushToArray = (arr: any[], valueOrArray: any) => {
  if (isArray(valueOrArray)) {
    for (let i = 0; i < valueOrArray.length; i++) arr.push(valueOrArray[i]);
  } else {
    arr.push(valueOrArray);
  }
};

const toISO = Date.prototype.toISOString;
const defaultFormat = formats.default;

const defaults = {
  addQueryPrefix: false,
  allowDots: false,
  allowEmptyArrays: false,
  arrayFormat: 'indices',
  charset: 'utf-8',
  charsetSentinel: false,
  commaRoundTrip: false,
  delimiter: '&',
  depth: Infinity,
  encode: true,
  encodeDotInKeys: false,
  encoder: utils.encode,
  encodeValuesOnly: false,
  filter: undefined as any,
  format: defaultFormat,
  formatter: formats.formatters[defaultFormat],
  indices: false,
  serializeDate: (date: Date) => toISO.call(date),
  skipNulls: false,
  strictNullHandling: false,
};

const isNonNullishPrimitive = (v: any) =>
  typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' || typeof v === 'symbol' || typeof v === 'bigint';

const sentinel = {};

const inner = (
  object: any,
  prefix: any,
  generateArrayPrefix: any,
  commaRoundTrip: boolean,
  allowEmptyArrays: boolean,
  strictNullHandling: boolean,
  skipNulls: boolean,
  encodeDotInKeys: boolean,
  encoder: any,
  filter: any,
  sort: any,
  allowDots: boolean,
  serializeDate: any,
  format: any,
  formatter: any,
  encodeValuesOnly: boolean,
  charset: string,
  sideChannel: Map<any, any>,
  depth: number,
  currentDepth: number,
): any => {
  let obj = object;

  if (currentDepth > depth) throw new RangeError('Input depth exceeded depth option of ' + depth);

  let tmpSc: any = sideChannel;
  let step = 0;
  let findFlag = false;
  while ((tmpSc = tmpSc.get(sentinel)) !== undefined && !findFlag) {
    const pos = tmpSc.get(object);
    step += 1;
    if (typeof pos !== 'undefined') {
      if (pos === step) throw new RangeError('Cyclic object value');
      else findFlag = true;
    }
    if (typeof tmpSc.get(sentinel) === 'undefined') step = 0;
  }

  obj = typeof filter === 'function' ? filter(prefix, obj) : obj;

  if (obj instanceof Date) {
    obj = serializeDate(obj);
  } else if (generateArrayPrefix === 'comma' && isArray(obj)) {
    obj = utils.maybeMap(obj, (value: any) => (value instanceof Date ? serializeDate(value) : value));
  }

  if (obj === null) {
    if (strictNullHandling) {
      return formatter(encoder && !encodeValuesOnly ? encoder(prefix, defaults.encoder, charset, 'key', format) : prefix);
    }
    obj = '';
  }

  if (isNonNullishPrimitive(obj) || utils.isBuffer(obj)) {
    if (encoder) {
      const keyValue = encodeValuesOnly ? prefix : encoder(prefix, defaults.encoder, charset, 'key', format);
      return [formatter(keyValue) + '=' + formatter(encoder(obj, defaults.encoder, charset, 'value', format))];
    }
    return [formatter(prefix) + '=' + formatter(String(obj))];
  }

  const values: any[] = [];
  if (typeof obj === 'undefined') return values;

  let objKeys: any[];
  if (generateArrayPrefix === 'comma' && isArray(obj)) {
    if (encodeValuesOnly && encoder) {
      obj = utils.maybeMap(obj, (v: any) => (v == null ? v : encoder(v, defaults.encoder, charset, 'value', format)));
    }
    objKeys = [{ value: obj.length > 0 ? utils.toCoercible(obj).join(',') || null : undefined }];
  } else if (isArray(filter)) {
    objKeys = filter;
  } else {
    const keys = Object.keys(obj);
    objKeys = sort ? keys.sort(sort) : keys;
  }

  const encodedPrefix = String(prefix);
  const adjustedPrefix = commaRoundTrip && isArray(obj) && obj.length === 1 ? encodedPrefix + '[]' : encodedPrefix;

  if (allowEmptyArrays && isArray(obj) && obj.length === 0 && Object.keys(obj).length === 0) {
    return formatter(encoder && !encodeValuesOnly ? encoder(adjustedPrefix, defaults.encoder, charset, 'key', format) : adjustedPrefix) + '[]';
  }

  for (let j = 0; j < objKeys.length; ++j) {
    const key = objKeys[j];
    const value = typeof key === 'object' && key && typeof key.value !== 'undefined' ? key.value : obj[key];

    if (skipNulls && value === null) continue;

    const encodedKey = allowDots && encodeDotInKeys ? String(key).replace(/\./g, '%2E') : String(key);
    const keyPrefix = isArray(obj)
      ? typeof generateArrayPrefix === 'function' ? generateArrayPrefix(adjustedPrefix, encodedKey) : adjustedPrefix
      : adjustedPrefix + (allowDots ? '.' + encodedKey : '[' + encodedKey + ']');

    sideChannel.set(object, step);
    const valueSideChannel = new Map<any, any>();
    valueSideChannel.set(sentinel, sideChannel);
    pushToArray(values, inner(
      value, keyPrefix, generateArrayPrefix, commaRoundTrip, allowEmptyArrays, strictNullHandling, skipNulls,
      encodeDotInKeys,
      generateArrayPrefix === 'comma' && encodeValuesOnly && isArray(obj) ? null : encoder,
      filter, sort, allowDots, serializeDate, format, formatter, encodeValuesOnly, charset, valueSideChannel,
      depth, currentDepth + 1,
    ));
  }

  return values;
};

const normalizeStringifyOptions = (opts: any): any => {
  if (!opts) return defaults;

  if (typeof opts.allowEmptyArrays !== 'undefined' && typeof opts.allowEmptyArrays !== 'boolean') {
    throw new TypeError('`allowEmptyArrays` option can only be `true` or `false`, when provided');
  }
  if (typeof opts.encodeDotInKeys !== 'undefined' && typeof opts.encodeDotInKeys !== 'boolean') {
    throw new TypeError('`encodeDotInKeys` option can only be `true` or `false`, when provided');
  }
  if (opts.encoder !== null && typeof opts.encoder !== 'undefined' && typeof opts.encoder !== 'function') {
    throw new TypeError('Encoder has to be a function.');
  }

  const charset = opts.charset || defaults.charset;
  if (typeof opts.charset !== 'undefined' && opts.charset !== 'utf-8' && opts.charset !== 'iso-8859-1') {
    throw new TypeError('The charset option must be either utf-8, iso-8859-1, or undefined');
  }

  let format: Format = formats.default;
  if (typeof opts.format !== 'undefined') {
    if (!has.call(formats.formatters, opts.format)) throw new TypeError('Unknown format option provided.');
    format = opts.format;
  }
  const formatter = formats.formatters[format];

  let filter = defaults.filter;
  if (typeof opts.filter === 'function' || isArray(opts.filter)) filter = opts.filter;

  let arrayFormat: string;
  if (has.call(arrayPrefixGenerators, opts.arrayFormat)) arrayFormat = opts.arrayFormat;
  else if ('indices' in opts) arrayFormat = opts.indices ? 'indices' : 'repeat';
  else arrayFormat = defaults.arrayFormat;

  if ('commaRoundTrip' in opts && typeof opts.commaRoundTrip !== 'boolean') {
    throw new TypeError('`commaRoundTrip` must be a boolean, or absent');
  }

  const allowDots = typeof opts.allowDots === 'undefined'
    ? opts.encodeDotInKeys === true ? true : defaults.allowDots
    : !!opts.allowDots;

  return {
    addQueryPrefix: typeof opts.addQueryPrefix === 'boolean' ? opts.addQueryPrefix : defaults.addQueryPrefix,
    allowDots,
    allowEmptyArrays: typeof opts.allowEmptyArrays === 'boolean' ? !!opts.allowEmptyArrays : defaults.allowEmptyArrays,
    arrayFormat,
    charset,
    charsetSentinel: typeof opts.charsetSentinel === 'boolean' ? opts.charsetSentinel : defaults.charsetSentinel,
    commaRoundTrip: !!opts.commaRoundTrip,
    delimiter: typeof opts.delimiter === 'undefined' ? defaults.delimiter : opts.delimiter,
    depth: typeof opts.depth === 'number' ? opts.depth : defaults.depth,
    encode: typeof opts.encode === 'boolean' ? opts.encode : defaults.encode,
    encodeDotInKeys: typeof opts.encodeDotInKeys === 'boolean' ? opts.encodeDotInKeys : defaults.encodeDotInKeys,
    encoder: typeof opts.encoder === 'function' ? opts.encoder : defaults.encoder,
    encodeValuesOnly: typeof opts.encodeValuesOnly === 'boolean' ? opts.encodeValuesOnly : defaults.encodeValuesOnly,
    filter,
    format,
    formatter,
    serializeDate: typeof opts.serializeDate === 'function' ? opts.serializeDate : defaults.serializeDate,
    skipNulls: typeof opts.skipNulls === 'boolean' ? opts.skipNulls : defaults.skipNulls,
    sort: typeof opts.sort === 'function' ? opts.sort : null,
    strictNullHandling: typeof opts.strictNullHandling === 'boolean' ? opts.strictNullHandling : defaults.strictNullHandling,
  };
};

export function stringify(object: any, opts?: any): string {
  let obj = object;
  const options = normalizeStringifyOptions(opts);

  let objKeys: any[] | undefined;
  let filter: any;

  if (typeof options.filter === 'function') {
    filter = options.filter;
    obj = filter('', obj);
  } else if (isArray(options.filter)) {
    filter = options.filter.slice();
    objKeys = filter;
  }

  const keys: any[] = [];
  if (typeof obj !== 'object' || obj === null) return '';

  const generateArrayPrefix = arrayPrefixGenerators[options.arrayFormat];
  const commaRoundTrip = generateArrayPrefix === 'comma' && options.commaRoundTrip;

  if (!objKeys) objKeys = Object.keys(obj);
  if (options.sort) objKeys.sort(options.sort);

  const sideChannel = new Map<any, any>();
  for (let i = 0; i < objKeys.length; ++i) {
    const key = objKeys[i];
    if (typeof key === 'undefined' || key === null) continue;
    const value = obj[key];
    if (options.skipNulls && value === null) continue;
    const encodedKey = options.encodeDotInKeys ? String(key).replace(/\./g, '%2E') : String(key);
    pushToArray(keys, inner(
      value, encodedKey, generateArrayPrefix, commaRoundTrip, options.allowEmptyArrays, options.strictNullHandling,
      options.skipNulls, options.encodeDotInKeys, options.encode ? options.encoder : null, filter, options.sort,
      options.allowDots, options.serializeDate, options.format, options.formatter, options.encodeValuesOnly,
      options.charset, sideChannel, options.depth, 0,
    ));
  }

  const joined = keys.join(options.delimiter);
  let prefix = options.addQueryPrefix === true ? '?' : '';
  if (options.charsetSentinel) {
    prefix += options.charset === 'iso-8859-1' ? 'utf8=%26%2310003%3B' + options.delimiter : 'utf8=%E2%9C%93' + options.delimiter;
  }
  return joined.length > 0 ? prefix + joined : '';
}
