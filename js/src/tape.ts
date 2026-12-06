// Mirror of crates/rustqs-core/src/tape.rs. Keep in lockstep; MAGIC guards drift.

export const MAGIC = 0x51545352; // "RSTQ" little-endian

export const HEADER_WORDS = 8;
export const H_MAGIC = 0;
export const H_STATUS = 1;
export const H_PAIRS = 2;
export const H_FLAGS = 3;
export const H_TAPE_LEN = 4;
export const H_SCRATCH_LEN = 5;
export const H_ARRAY_BOUND = 6;

export const HF_NESTED = 1 << 0;
export const HF_CHARSET_ISO = 1 << 1;
export const HF_INPUT_ASCII = 1 << 2;
export const HF_DEAD_SEEN = 1 << 3;

export const PAIR_SEG_MASK = 0xffff;
export const PF_EMPTY_BRACKET = 1 << 16;
export const PF_NO_VALUE = 1 << 17;
export const PF_DEAD = 1 << 18;
export const PF_DEPTH_EXCEEDED = 1 << 19;
export const PF_INDEX_KEY = 1 << 20;
export const PAIR_HEADER_WORDS = 5;

export const REF_LEN_MASK = (1 << 27) - 1;
export const REF_ASCII = 1 << 27;
export const REF_KIND_SHIFT = 28;
export const REF_KIND_MASK = 0b111 << REF_KIND_SHIFT;
export const REF_SCRATCH = 1 << 31; // read meta with `>>> 0` or test via `meta < 0`

export const KIND_NAMED = 0;
export const KIND_PUSH = 1;
export const KIND_INDEX = 2;
export const KIND_INDEX_STR = 3;
export const KIND_OVERFLOW = 4;
export const KIND_ZERO = 5;
export const KIND_PROTO = 6;
export const KIND_MAYBE_INDEX = 7;

export const OPT_ALLOW_DOTS = 1 << 0;
export const OPT_ALLOW_PROTOTYPES = 1 << 1;
export const OPT_PLAIN_OBJECTS = 1 << 2;
export const OPT_COMMA = 1 << 3;
export const OPT_DECODE_DOT_IN_KEYS = 1 << 4;
export const OPT_IGNORE_QUERY_PREFIX = 1 << 5;
export const OPT_PARSE_ARRAYS = 1 << 6;
export const OPT_STRICT_DEPTH = 1 << 7;
export const OPT_THROW_ON_LIMIT = 1 << 8;
export const OPT_CHARSET_ISO = 1 << 9;
export const OPT_CHARSET_SENTINEL = 1 << 10;

export const UNLIMITED = 0xffffffff;

/** Word offsets inside the `Options` struct (`#[repr(C)]`, OPTIONS_WORDS words). */
export const OPTIONS_WORDS = 8;
export const O_FLAGS = 0;
export const O_DEPTH = 1;
export const O_SPLIT_LIMIT = 2;
export const O_THROW_ABOVE = 3;
export const O_ARRAY_LIMIT = 4;
export const O_DELIM_LEN = 5;
export const O_DELIM_BYTES = 6; // 8 bytes = words 6..7

export const enum Status {
  Ok = 0,
  ParameterLimitExceeded = 1,
  InputTooLarge = 2,
  Unsupported = 3,
}
