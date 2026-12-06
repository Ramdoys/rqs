//! Token tape layout. This file defines the contract between the Rust core and the JS side.
//!
//! Mirrored by `js/src/tape.ts`. Any change here must bump [`MAGIC`] and the
//! mirror. Full prose spec: `docs/TAPE.md`.
//!
//! ```text
//! tape: [u32]
//! ┌──────────────── header (HEADER_WORDS) ────────────────┐
//! │ MAGIC │ STATUS │ PAIRS │ FLAGS │ TAPE_LEN │ SCRATCH_LEN │ 0 │ 0 │
//! └───────────────────────────────────────────────────────┘
//! then PAIRS records, in input order, each:
//!   w0      seg_count (bits 0..16) | PF_* flags (bits 16..32)
//!   w1      value_count
//!   w2      group: ordinal of the first pair with the same full key (own ordinal if first)
//!   w3,w4   full decoded key            (StrRef)
//!   seg_count   * 2 words               (SegRef: StrRef + KIND_* or INDEX)
//!   value_count * 2 words               (StrRef)
//! ```
//!
//! A *StrRef* is two words `[offset, meta]`:
//!   meta bits 0..27  byte length
//!   meta bit  27     REF_ASCII   – every byte < 0x80
//!   meta bits 28..31 KIND_*      – segment kind (0 for keys/values)
//!   meta bit  31     REF_SCRATCH – bytes live in the scratch arena, else in the input
//!
//! For `KIND_INDEX` the offset word holds the numeric array index and the length is 0.

/// "RSTQ" little-endian. Bump the digit on any layout change.
pub const MAGIC: u32 = u32::from_le_bytes(*b"RSTQ");

pub const HEADER_WORDS: usize = 8;
pub const H_MAGIC: usize = 0;
pub const H_STATUS: usize = 1;
pub const H_PAIRS: usize = 2;
pub const H_FLAGS: usize = 3;
pub const H_TAPE_LEN: usize = 4;
pub const H_SCRATCH_LEN: usize = 5;
/// Upper bound on the length of any array either qs or rustqs creates for this input,
/// results and internal bookkeeping alike: largest explicit index plus one, plus
/// every value, segment and pair, plus 2. u32::MAX when unbounded (huge indices
/// under `arrayLimit: Infinity`). JS uses it to check for inherited index
/// properties those arrays could run into.
pub const H_ARRAY_BOUND: usize = 6;

// ---- header flags (H_FLAGS) ----
/// At least one live pair is not "flat" (single NAMED segment == full key).
/// When clear, JS may skip segment handling entirely and assign `obj[key] = val`.
pub const HF_NESTED: u32 = 1 << 0;
/// Effective charset after `charsetSentinel` processing is iso-8859-1.
pub const HF_CHARSET_ISO: u32 = 1 << 1;
/// The whole input is ASCII, so input byte offsets equal UTF-16 indices and JS can
/// materialise input-backed refs with `str.slice()` instead of decoding bytes.
pub const HF_INPUT_ASCII: u32 = 1 << 2;
/// At least one pair was dropped or marked dead (empty key or prototype guard).
/// JS uses it to know when the guard's name list mattered.
pub const HF_DEAD_SEEN: u32 = 1 << 3;

// ---- pair flags (pair w0, high half) ----
pub const PAIR_SEG_MASK: u32 = 0xFFFF;
/// The two (cleaned) chars before the split `=` are `[]` (qs `isEmptyBracketKey`).
pub const PF_EMPTY_BRACKET: u32 = 1 << 16;
/// Part had no `=`: value is `null` (strictNullHandling) or `''`. value_count = 0.
pub const PF_NO_VALUE: u32 = 1 << 17;
/// Pair contributes to duplicate grouping only (empty key or prototype-guarded).
/// seg_count is 0 and its value refs point at raw, undecoded input. Don't read them.
/// Emitted only with OPT_THROW_ON_LIMIT (they can still trip array-limit errors).
pub const PF_DEAD: u32 = 1 << 18;
/// Key exceeded `depth` with `strictDepth`; JS must throw when it reaches this pair
/// in phase 2. Segments are still emitted (with the remainder segment).
pub const PF_DEPTH_EXCEEDED: u32 = 1 << 19;
/// Full key is a canonical array index (0..=2^32-2). qs's phase 2 walks
/// `Object.keys(tempObj)`, which lists these first in ascending numeric order.
pub const PF_INDEX_KEY: u32 = 1 << 20;

/// Words before a pair's segment refs.
pub const PAIR_HEADER_WORDS: usize = 5;

// ---- StrRef meta ----
pub const REF_LEN_MASK: u32 = (1 << 27) - 1;
pub const REF_ASCII: u32 = 1 << 27;
pub const REF_KIND_SHIFT: u32 = 28;
pub const REF_KIND_MASK: u32 = 0b111 << REF_KIND_SHIFT;
pub const REF_SCRATCH: u32 = 1 << 31;

// ---- segment kinds: the outcome of qs `parseObject`'s branch for that root ----
/// `obj[name] = leaf`
pub const KIND_NAMED: u32 = 0;
/// root `[]` with parseArrays: `combine([], leaf)` (or `[]` under allowEmptyArrays)
pub const KIND_PUSH: u32 = 1;
/// valid index < arrayLimit, fits u32: `obj = []; obj[index] = leaf`. offset word = index.
pub const KIND_INDEX: u32 = 2;
/// Valid index below an infinite arrayLimit but at least 2^32-1. Like INDEX, with index = Number(name).
pub const KIND_INDEX_STR: u32 = 3;
/// Valid index at or above arrayLimit. Throws under throwOnLimitExceeded, otherwise `obj[index] = leaf` plus markOverflow.
pub const KIND_OVERFLOW: u32 = 4;
/// `[]` with parseArrays=false: `obj[0] = leaf`.
pub const KIND_ZERO: u32 = 5;
/// name is `__proto__` (only reachable with allowPrototypes/plainObjects): `obj = {}`, leaf dropped.
pub const KIND_PROTO: u32 = 6;
/// wrapped all-digit name > 2^53: JS decides `String(parseInt(n)) === n`, then
/// INDEX/OVERFLOW by arrayLimit, else NAMED.
pub const KIND_MAYBE_INDEX: u32 = 7;

// ---- option flags ----
pub const OPT_ALLOW_DOTS: u32 = 1 << 0;
pub const OPT_ALLOW_PROTOTYPES: u32 = 1 << 1;
pub const OPT_PLAIN_OBJECTS: u32 = 1 << 2;
pub const OPT_COMMA: u32 = 1 << 3;
pub const OPT_DECODE_DOT_IN_KEYS: u32 = 1 << 4;
pub const OPT_IGNORE_QUERY_PREFIX: u32 = 1 << 5;
pub const OPT_PARSE_ARRAYS: u32 = 1 << 6;
pub const OPT_STRICT_DEPTH: u32 = 1 << 7;
pub const OPT_THROW_ON_LIMIT: u32 = 1 << 8;
pub const OPT_CHARSET_ISO: u32 = 1 << 9;
pub const OPT_CHARSET_SENTINEL: u32 = 1 << 10;

/// Means "no limit" for `throw_above`, and "Infinity" for `array_limit`.
pub const UNLIMITED: u32 = u32::MAX;

/// Options as the core sees them. JS normalises qs options into this shape
/// (ToUint32 / ceil / Infinity mapping happens there, see docs/TAPE.md).
/// `#[repr(C)]` so the WASM wrapper can expose it as a writable `Uint32Array`.
#[repr(C)]
#[derive(Clone, Copy, Debug)]
pub struct Options {
    pub flags: u32,
    /// 0 means qs's `depth <= 0` mode, where the whole key is one segment. UNLIMITED for Infinity.
    pub depth: u32,
    /// Max parts to take: the `limit` argument qs passes to `String#split`, after ToUint32.
    pub split_limit: u32,
    /// Fail with `ParameterLimitExceeded` if more than this many parts were taken.
    pub throw_above: u32,
    /// Index must be `< array_limit` to be an array index. UNLIMITED = Infinity.
    pub array_limit: u32,
    pub delimiter_len: u32,
    pub delimiter: [u8; 8],
}

impl Default for Options {
    /// qs 6.17 defaults.
    fn default() -> Self {
        Options {
            flags: OPT_PARSE_ARRAYS,
            depth: 5,
            split_limit: 1000,
            throw_above: UNLIMITED,
            array_limit: 20,
            delimiter_len: 1,
            delimiter: *b"&\0\0\0\0\0\0\0",
        }
    }
}

#[repr(u32)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Status {
    Ok = 0,
    /// qs: RangeError "Parameter limit exceeded…"
    ParameterLimitExceeded = 1,
    /// Input longer than REF_LEN_MASK bytes.
    InputTooLarge = 2,
    /// Option combination the core does not handle (e.g. a delimiter that interacts
    /// with `%5B`/`%5D` cleaning). JS must use its pure-JS path.
    Unsupported = 3,
}

/// A two-word string reference.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Ref {
    pub w0: u32,
    pub w1: u32,
}

impl Ref {
    #[inline]
    pub(crate) fn new(scratch: bool, off: usize, len: usize, ascii: bool, kind: u32) -> Ref {
        debug_assert!(len <= REF_LEN_MASK as usize);
        Ref {
            w0: off as u32,
            w1: len as u32
                | if ascii { REF_ASCII } else { 0 }
                | (kind << REF_KIND_SHIFT)
                | if scratch { REF_SCRATCH } else { 0 },
        }
    }
    #[inline]
    pub fn offset(self) -> usize {
        self.w0 as usize
    }
    #[inline]
    pub fn len(self) -> usize {
        (self.w1 & REF_LEN_MASK) as usize
    }
    #[inline]
    pub fn is_empty(self) -> bool {
        self.len() == 0
    }
    #[inline]
    pub fn ascii(self) -> bool {
        self.w1 & REF_ASCII != 0
    }
    #[inline]
    pub fn kind(self) -> u32 {
        (self.w1 & REF_KIND_MASK) >> REF_KIND_SHIFT
    }
    #[inline]
    pub fn in_scratch(self) -> bool {
        self.w1 & REF_SCRATCH != 0
    }
    /// Resolve to bytes. Not meaningful for `KIND_INDEX`.
    #[inline]
    pub fn bytes<'a>(self, input: &'a [u8], scratch: &'a [u8]) -> &'a [u8] {
        let src = if self.in_scratch() { scratch } else { input };
        &src[self.offset()..self.offset() + self.len()]
    }
}

/// Borrowed view of one pair record.
#[derive(Clone, Copy, Debug)]
pub struct Pair<'a> {
    pub flags: u32,
    pub group: u32,
    pub key: Ref,
    segs: &'a [u32],
    vals: &'a [u32],
}

impl<'a> Pair<'a> {
    pub fn has(&self, flag: u32) -> bool {
        self.flags & flag != 0
    }
    pub fn segments(&self) -> impl ExactSizeIterator<Item = Ref> + 'a {
        self.segs.as_chunks::<2>().0.iter().map(|c| Ref { w0: c[0], w1: c[1] })
    }
    pub fn values(&self) -> impl ExactSizeIterator<Item = Ref> + 'a {
        self.vals.as_chunks::<2>().0.iter().map(|c| Ref { w0: c[0], w1: c[1] })
    }
}

/// Iterate the pair records of a finished tape (reference reader; JS has its own).
pub fn pairs(tape: &[u32]) -> impl Iterator<Item = Pair<'_>> {
    let n = tape.get(H_PAIRS).copied().unwrap_or(0) as usize;
    let mut pos = HEADER_WORDS;
    (0..n).map(move |_| {
        let w0 = tape[pos];
        let segs = (w0 & PAIR_SEG_MASK) as usize;
        let vals = tape[pos + 1] as usize;
        let group = tape[pos + 2];
        let key = Ref { w0: tape[pos + 3], w1: tape[pos + 4] };
        let s = pos + PAIR_HEADER_WORDS;
        let v = s + 2 * segs;
        pos = v + 2 * vals;
        Pair { flags: w0 & !PAIR_SEG_MASK, group, key, segs: &tape[s..v], vals: &tape[v..pos] }
    })
}

/// Size of [`Options`] in u32 words (mirrored as `OPTIONS_WORDS` in js/src/tape.ts).
pub const OPTIONS_WORDS: usize = 8;
const _: () = assert!(core::mem::size_of::<Options>() == OPTIONS_WORDS * 4);
