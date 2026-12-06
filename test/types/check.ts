// Compile-only checks for types/index.d.ts: `npm run test:types`.
import rustqs from 'rustqs';
import * as rustqsNs from 'rustqs';
import { getParam, parse, parseLazy, stringify, type ParsedQs, type IParseOptions } from 'rustqs';
import qs from 'qs';

// Results flow both ways between qs and rustqs types.
const a: qs.ParsedQs = rustqs.parse('a=1');
const b: rustqs.ParsedQs = qs.parse('a=1');
const c: ParsedQs = rustqsNs.parse('x[y]=1');

// Options objects typed for qs work with rustqs, and plain ones work with both.
const qsParseOptions: qs.IParseOptions = { depth: 3, arrayLimit: 10, duplicates: 'last' };
const qsStringifyOptions: qs.IStringifyOptions = { arrayFormat: 'brackets', encodeValuesOnly: true };
rustqs.parse('a=1', qsParseOptions);
rustqs.stringify({ a: [1] }, qsStringifyOptions);
const shared: IParseOptions = { ignoreQueryPrefix: true, strictNullHandling: true };
qs.parse('?a', shared);

// Same constraints as @types/qs.
// @ts-expect-error decodeDotInKeys needs allowDots: true
parse('a.b=1', { allowDots: false, decodeDotInKeys: true });
parse('a.b=1', { allowDots: true, decodeDotInKeys: true });
// @ts-expect-error unknown charset
parse('a=1', { charset: 'latin1' });
const custom: { [key: string]: unknown } = parse('a=1', { decoder: (s) => s.toUpperCase() });

// rustqs additions.
stringify({ a: 'b c' }, { format: 'WHATWG' });
const fmt: 'RFC3986' = rustqs.formats.default;

const page = getParam('page=2&q=x', 'page');
if (typeof page === 'string') page.toUpperCase();
// @ts-expect-error may be undefined, an object, or an array
page.toUpperCase();

const q = parseLazy('a[b]=1&c=2');
const user = q.get('a');
const keys: string[] = q.keys();
const whole: ParsedQs = q.toObject();
const present: boolean = q.has('c');

void [a, b, c, custom, fmt, user, keys, whole, present];
