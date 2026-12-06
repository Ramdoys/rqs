// Type definitions for rustqs.
//
// The names and shapes match @types/qs on purpose, so code typed against qs
// compiles unchanged when it switches to rustqs (and values pass freely between the
// two). Additions: the WHATWG format, `formats`, and the lazy API
// (`getParam`, `parseLazy`, `LazyQuery`).

export = QueryString;
export as namespace rustqs;

declare namespace QueryString {
  type defaultEncoder = (str: unknown, defaultEncoder?: unknown, charset?: string) => string;
  type defaultDecoder = (str: string, decoder?: unknown, charset?: string) => string;

  type BooleanOptional = boolean | undefined;

  interface IStringifyBaseOptions {
    delimiter?: string | undefined;
    strictNullHandling?: boolean | undefined;
    skipNulls?: boolean | undefined;
    encode?: boolean | undefined;
    encoder?:
      | ((str: any, defaultEncoder: defaultEncoder, charset: string, type: 'key' | 'value') => string)
      | undefined;
    filter?: Array<string | number> | ((prefix: string, value: any) => any) | undefined;
    arrayFormat?: 'indices' | 'brackets' | 'repeat' | 'comma' | undefined;
    indices?: boolean | undefined;
    sort?: ((a: string, b: string) => number) | undefined;
    serializeDate?: ((d: Date) => string) | undefined;
    format?: 'RFC1738' | 'RFC3986' | 'WHATWG' | undefined;
    encodeValuesOnly?: boolean | undefined;
    addQueryPrefix?: boolean | undefined;
    charset?: 'utf-8' | 'iso-8859-1' | undefined;
    charsetSentinel?: boolean | undefined;
    allowEmptyArrays?: boolean | undefined;
    commaRoundTrip?: boolean | undefined;
  }

  type IStringifyDynamicOptions<AllowDots extends BooleanOptional> = AllowDots extends true
    ? { allowDots?: AllowDots; encodeDotInKeys?: boolean }
    : { allowDots?: boolean; encodeDotInKeys?: false };

  type IStringifyOptions<AllowDots extends BooleanOptional = undefined> =
    & IStringifyBaseOptions
    & IStringifyDynamicOptions<AllowDots>;

  interface IParseBaseOptions {
    comma?: boolean | undefined;
    delimiter?: string | RegExp | undefined;
    depth?: number | false | undefined;
    decoder?:
      | ((str: string, defaultDecoder: defaultDecoder, charset: string, type: 'key' | 'value') => any)
      | undefined;
    arrayLimit?: number | undefined;
    parseArrays?: boolean | undefined;
    plainObjects?: boolean | undefined;
    allowPrototypes?: boolean | undefined;
    allowSparse?: boolean | undefined;
    parameterLimit?: number | undefined;
    strictNullHandling?: boolean | undefined;
    ignoreQueryPrefix?: boolean | undefined;
    charset?: 'utf-8' | 'iso-8859-1' | undefined;
    charsetSentinel?: boolean | undefined;
    interpretNumericEntities?: boolean | undefined;
    allowEmptyArrays?: boolean | undefined;
    duplicates?: 'combine' | 'first' | 'last' | undefined;
    strictDepth?: boolean | undefined;
    strictMerge?: boolean | undefined;
    throwOnLimitExceeded?: boolean | undefined;
  }

  type IParseDynamicOptions<AllowDots extends BooleanOptional> = AllowDots extends true
    ? { allowDots?: AllowDots; decodeDotInKeys?: boolean }
    : { allowDots?: boolean; decodeDotInKeys?: false };

  type IParseOptions<AllowDots extends BooleanOptional = undefined> =
    & IParseBaseOptions
    & IParseDynamicOptions<AllowDots>;

  interface ParsedQs {
    [key: string]: undefined | string | ParsedQs | (string | ParsedQs)[];
  }

  /** One top-level value of a parse result. */
  type ParsedValue = ParsedQs[string];

  function stringify(obj: any, options?: IStringifyOptions<BooleanOptional>): string;

  function parse(str: string, options?: IParseOptions<BooleanOptional> & { decoder?: never | undefined }): ParsedQs;
  function parse(
    str: string | Record<string, string>,
    options?: IParseOptions<BooleanOptional>,
  ): { [key: string]: unknown };

  /**
   * Read one top-level parameter without building the rest of the result.
   *
   * Returns what `parse(str, options)[key]` would be, counting only own
   * properties (so `getParam(str, 'toString')` is undefined unless the query
   * really has a `toString` key that qs would keep). Only the strings that make
   * up that one value are created.
   *
   * The parameter limit is enforced like in `parse`. Other errors (array limits,
   * `strictDepth`) are only raised for the key you asked for.
   */
  function getParam(
    str: string,
    key: string,
    options?: IParseOptions<BooleanOptional> & { decoder?: never | undefined },
  ): ParsedValue;
  function getParam(
    str: string | Record<string, string>,
    key: string,
    options?: IParseOptions<BooleanOptional>,
  ): unknown;

  /**
   * A query string scanned once and read key by key. `get()` builds only the
   * value you ask for. Holds a copy of the scan, so it stays valid after other
   * parses.
   */
  interface LazyQuery<T = ParsedQs> {
    /** `parse(str, options)[key]` for own properties, otherwise undefined. */
    get(key: string): T[keyof T] | undefined;
    has(key: string): boolean;
    /** Same as `Object.keys(parse(str, options))`. Doesn't throw for errors inside values. */
    keys(): string[];
    /** The full result, identical to `parse(str, options)`. Built once, then cached. */
    toObject(): T;
  }

  function parseLazy(
    str: string,
    options?: IParseOptions<BooleanOptional> & { decoder?: never | undefined },
  ): LazyQuery<ParsedQs>;
  function parseLazy(
    str: string | Record<string, string>,
    options?: IParseOptions<BooleanOptional>,
  ): LazyQuery<{ [key: string]: unknown }>;

  const formats: {
    default: 'RFC3986';
    formatters: {
      RFC1738: (value: string) => string;
      RFC3986: (value: string) => string;
      WHATWG: (value: string) => string;
    };
    RFC1738: 'RFC1738';
    RFC3986: 'RFC3986';
    WHATWG: 'WHATWG';
  };
}
