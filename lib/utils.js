'use strict';

// Like `qs/lib/utils.js`: the same 14 helpers, as a plain object.
var utils = require('../dist/utils.js');

module.exports = {
    arrayToObject: utils.arrayToObject,
    assign: utils.assign,
    combine: utils.combine,
    compact: utils.compact,
    decode: utils.decode,
    encode: utils.encode,
    isBuffer: utils.isBuffer,
    isOverflow: utils.isOverflow,
    isRegExp: utils.isRegExp,
    markOverflow: utils.markOverflow,
    maybeMap: utils.maybeMap,
    merge: utils.merge,
    setProperty: utils.setProperty,
    toCoercible: utils.toCoercible
};
