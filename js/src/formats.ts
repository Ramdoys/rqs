// Port of qs 6.17.1 lib/formats.js (BSD-3-Clause). A plain object with the same
// keys in the same order, since it's part of the public API.

const percentTwenties = /%20/g;
const replace = String.prototype.replace as (this: unknown, re: RegExp, by: string) => string;

const formats = {
  default: 'RFC3986' as 'RFC1738' | 'RFC3986' | 'WHATWG',
  formatters: {
    RFC1738: (value: string) => replace.call(value, percentTwenties, '+'),
    RFC3986: (value: string) => String(value),
    WHATWG: (value: string) => replace.call(value, percentTwenties, '+'),
  },
  RFC1738: 'RFC1738' as const,
  RFC3986: 'RFC3986' as const,
  WHATWG: 'WHATWG' as const,
};

export = formats;
