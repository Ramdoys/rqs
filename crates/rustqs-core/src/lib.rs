//! rustqs-core: a single pass over a UTF-8 query string that emits a flat `u32`
//! token tape (see [`tape`]) describing every pair's decoded key, segment chain
//! and values. It does the qs work that is pure string processing (split,
//! `]=` detection, percent-decoding, dot rewriting, bracket segmentation, depth and
//! prototype guards, array-index classification). The JS side does only what
//! needs JS objects: duplicate grouping, `merge`, `compact`.
//!
//! Allocation: `Parser` owns its buffers and reuses their capacity, so steady-state
//! parsing performs no allocation once buffers have grown to the working-set size.
//!
//! Byte searches go through `simd`, which has scalar fallbacks and is tested
//! against plain iterator versions.

#![no_std]
#![deny(unsafe_code)] // only `simd` opts out

extern crate alloc;

mod decode;
mod dedup;
mod keys;
mod scan;
mod simd;
pub mod tape;

use alloc::vec::Vec;
pub use tape::{Options, Ref, Status};
use tape::*;

const UTF8_SENTINEL: &[u8] = b"utf8=%E2%9C%93"; // encodeURIComponent('✓')
const ISO_SENTINEL: &[u8] = b"utf8=%26%2310003%3B"; // encodeURIComponent('&#10003;')

#[derive(Default)]
pub struct Parser {
    /// Decoded / rewritten bytes referenced by `REF_SCRATCH` refs.
    pub scratch: Vec<u8>,
    /// The token tape. Valid after `parse` returns.
    pub tape: Vec<u32>,
    tmp: Vec<u8>,
    segs: Vec<keys::Seg>,
    dedup: dedup::Dedup,
    /// Tape offset of each emitted pair record.
    recs: Vec<u32>,
    pairs: u32,
    hflags: u32,
    /// Running parts of H_ARRAY_BOUND.
    max_extent: u64,
    total_values: u64,
    total_segments: u64,
}

impl Parser {
    pub fn new() -> Self {
        Self::default()
    }

    /// Seed for the duplicate-key hash (set once from a random source).
    pub fn set_seed(&mut self, seed: u64) {
        self.dedup.seed = seed;
    }

    pub fn parse(&mut self, input: &[u8], o: &Options) -> Status {
        self.parse_filtered(input, o, None)
    }

    /// Like `parse`, but pairs whose top-level key definitely isn't `only` are
    /// skipped before any decoding. Pairs the cheap check can't rule out are
    /// processed normally, so the tape holds every pair that could contribute to
    /// `result[only]` (plus maybe a few that don't). Used by `getParam`.
    pub fn parse_filtered(&mut self, input: &[u8], o: &Options, only: Option<&[u8]>) -> Status {
        self.scratch.clear();
        self.tape.clear();
        self.tape.resize(HEADER_WORDS, 0);
        self.pairs = 0;
        self.hflags = 0;
        self.max_extent = 0;
        self.total_values = 0;
        self.total_segments = 0;
        self.recs.clear();

        let status = self.run(input, o, only);
        if status != Status::Ok {
            self.tape.truncate(HEADER_WORDS);
            self.scratch.clear();
            self.pairs = 0;
        }
        let t = &mut self.tape;
        t[H_MAGIC] = MAGIC;
        t[H_STATUS] = status as u32;
        t[H_PAIRS] = self.pairs;
        t[H_FLAGS] = self.hflags;
        t[H_TAPE_LEN] = t.len() as u32;
        t[H_SCRATCH_LEN] = self.scratch.len() as u32;
        let bound = self
            .max_extent
            .saturating_add(self.total_values)
            .saturating_add(self.total_segments)
            .saturating_add(self.pairs as u64 + 2);
        t[H_ARRAY_BOUND] = bound.min(u32::MAX as u64) as u32;
        status
    }

    fn run(&mut self, input: &[u8], o: &Options, only: Option<&[u8]>) -> Status {
        if input.len() > REF_LEN_MASK as usize {
            return Status::InputTooLarge;
        }
        let dl = o.delimiter_len as usize;
        if dl == 0 || dl > o.delimiter.len() {
            return Status::Unsupported;
        }
        let delim = &o.delimiter[..dl];
        // qs splits the cleaned string (with %5B and %5D already turned into brackets). Splitting raw bytes is equivalent
        // only if the delimiter cannot overlap or produce one of those triples.
        if delim.iter().any(|b| b"%[]5BbDd".contains(b)) {
            return Status::Unsupported;
        }

        let start = usize::from(o.flags & OPT_IGNORE_QUERY_PREFIX != 0 && input.first() == Some(&b'?'));
        let mut iso = o.flags & OPT_CHARSET_ISO != 0;
        let mut skip = usize::MAX;
        let sentinel = o.flags & OPT_CHARSET_SENTINEL != 0;

        // Pre-pass only when needed: the sentinel can appear after parts it affects,
        // and the parameter-limit error must fire before any other work.
        if sentinel || o.throw_above != UNLIMITED {
            let mut count: u64 = 0;
            for (i, (a, b)) in scan::Parts::new(input, start, delim, o.split_limit).enumerate() {
                count += 1;
                let p = &input[a..b];
                if sentinel && skip == usize::MAX && p.starts_with(b"utf8=") {
                    skip = i;
                    if p == UTF8_SENTINEL {
                        iso = false;
                    } else if p == ISO_SENTINEL {
                        iso = true;
                    }
                }
            }
            if count > o.throw_above as u64 {
                return Status::ParameterLimitExceeded;
            }
        }

        if iso {
            self.hflags |= HF_CHARSET_ISO;
        }
        if input.is_ascii() {
            self.hflags |= HF_INPUT_ASCII;
        }

        for (i, (a, b)) in scan::Parts::new(input, start, delim, o.split_limit).enumerate() {
            if i != skip {
                self.part(input, a, b, o, iso, only);
            }
        }
        self.dedup.assign(input, &self.scratch, &mut self.tape, &self.recs);
        Status::Ok
    }

    fn part(&mut self, input: &[u8], a: usize, b: usize, o: &Options, iso: bool, only: Option<&[u8]>) {
        let split = scan::find_split(&input[a..b]);
        let (key_end, val) = match split.pos {
            Some(q) => (a + q, Some((a + q + 1, b))),
            None => (b, None),
        };
        if let Some(f) = only {
            if !keys::may_have_top_name(&input[a..key_end], f, o) {
                return;
            }
        }

        let scratch_mark = self.scratch.len();
        let rec = self.tape.len();
        let key = decode::decode(&input[a..key_end], a, iso, &mut self.scratch);
        self.tape.extend_from_slice(&[0, 0, 0, key.w0, key.w1]);

        let mut flags = 0;
        if split.empty_bracket {
            flags |= PF_EMPTY_BRACKET;
        }
        if val.is_none() {
            flags |= PF_NO_VALUE;
        }

        let outcome = keys::emit(input, &mut self.scratch, &mut self.tmp, &mut self.segs, &mut self.tape, key, o);
        let (seg_count, dead) = match outcome {
            keys::Outcome::Dead => {
                self.hflags |= HF_DEAD_SEEN;
                if o.flags & OPT_THROW_ON_LIMIT == 0 {
                    // Never observable: drop it without decoding its value.
                    self.tape.truncate(rec);
                    self.scratch.truncate(scratch_mark);
                    return;
                }
                flags |= PF_DEAD;
                (0, true)
            }
            keys::Outcome::Live { count, depth_exceeded, flat, extent } => {
                self.max_extent = self.max_extent.max(extent);
                self.total_segments += count as u64;
                if depth_exceeded {
                    flags |= PF_DEPTH_EXCEEDED;
                }
                if !flat {
                    self.hflags |= HF_NESTED;
                }
                (count, false)
            }
        };

        let mut n_vals = 0u32;
        if let Some((va, vb)) = val {
            let v = &input[va..vb];
            let mut emit = |s: usize, e: usize, scratch: &mut Vec<u8>, tape: &mut Vec<u32>| {
                let r = if dead {
                    Ref::new(false, s, e - s, false, 0) // raw, never read
                } else {
                    decode::decode(&input[s..e], s, iso, scratch)
                };
                tape.push(r.w0);
                tape.push(r.w1);
                n_vals += 1;
            };
            // qs parseArrayValue: split on raw ',' *before* decoding, so %2C stays put.
            if o.flags & OPT_COMMA != 0 && !v.is_empty() && v.contains(&b',') {
                let mut s = va;
                for (i, &c) in v.iter().enumerate() {
                    if c == b',' {
                        emit(s, va + i, &mut self.scratch, &mut self.tape);
                        s = va + i + 1;
                    }
                }
                emit(s, vb, &mut self.scratch, &mut self.tape);
            } else {
                emit(va, vb, &mut self.scratch, &mut self.tape);
            }
        }

        if dedup::is_array_index(key.bytes(input, &self.scratch)) {
            flags |= PF_INDEX_KEY;
        }
        self.total_values += n_vals as u64;
        self.tape[rec] = seg_count | flags;
        self.tape[rec + 1] = n_vals;
        self.recs.push(rec as u32);
        self.pairs += 1;
    }
}
