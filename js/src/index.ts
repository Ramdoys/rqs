// rustqs: a drop-in replacement for qs 6.17.
//
// `export =` keeps this a plain CommonJS object like qs's, without the
// `__esModule` marker TypeScript adds to ES-style exports. With that marker,
// `import qs from 'rustqs'` compiled by TypeScript or Babel would look for
// `.default` and get undefined.
import formats = require('./formats');
import parseModule = require('./parse');
import stringifyModule = require('./stringify');

const { parse, getParam, parseLazy, LazyQuery } = parseModule;
const { stringify } = stringifyModule;

export = { formats, parse, stringify, getParam, parseLazy, LazyQuery };
