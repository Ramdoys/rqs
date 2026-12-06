//! Grouping pairs that share a key. qs's `parseValues` keys its temp object by the
//! full decoded key; doing that here lets JS group by array index instead of
//! looking up freshly sliced strings in a dictionary.
//!
//! It's an open-addressing table over pair indices, filled in one pass after the
//! scan, when the pair count is known. The hash is seeded per instance (JS passes
//! in a random seed) so colliding keys can't be precomputed, and parameterLimit
//! caps the worst case anyway.

use crate::tape::Ref;
use alloc::vec::Vec;

const K1: u64 = 0x9E37_79B9_7F4A_7C15;
const K2: u64 = 0xD6E8_FEB8_6659_FD93;

/// 64x64 to 128-bit multiply, folded. Unlike a plain multiply, the low bits depend on
/// every input bit, which matters because the table is indexed by the low bits.
#[inline]
fn fold(a: u64, b: u64) -> u64 {
    let r = (a as u128) * (b as u128);
    (r as u64) ^ ((r >> 64) as u64)
}

#[inline]
fn hash(b: &[u8], seed: u64) -> u64 {
    let mut h = seed ^ (b.len() as u64);
    let mut chunks = b.chunks_exact(8);
    for c in &mut chunks {
        h = fold(h ^ u64::from_le_bytes(c.try_into().unwrap()), K1);
    }
    let rest = chunks.remainder();
    if !rest.is_empty() {
        let mut w = [0u8; 8];
        w[..rest.len()].copy_from_slice(rest);
        h = fold(h ^ u64::from_le_bytes(w), K1);
    }
    fold(h, K2)
}

#[derive(Default)]
pub(crate) struct Dedup {
    /// 0 = empty, else first-occurrence ordinal + 1.
    slots: Vec<u32>,
    /// Hash of each pair's key, by ordinal.
    hashes: Vec<u64>,
    pub(crate) seed: u64,
}

impl Dedup {
    /// Fill in every record's group word (`tape[rec + 2]`). Runs once per parse,
    /// after scanning, so the table is sized for the real pair count up front:
    /// no rehashing, and no allocation once the buffers have grown.
    pub(crate) fn assign(&mut self, input: &[u8], scratch: &[u8], tape: &mut [u32], recs: &[u32]) {
        let n = recs.len();
        let size = (n * 2).next_power_of_two().max(16);
        self.slots.clear();
        self.slots.resize(size, 0);
        self.hashes.clear();
        let mask = size - 1;
        let key_at = |tape: &[u32], r: u32| Ref { w0: tape[r as usize + 3], w1: tape[r as usize + 4] };

        for (me, &r) in recs.iter().enumerate() {
            let bytes = key_at(tape, r).bytes(input, scratch);
            let h = hash(bytes, self.seed);
            self.hashes.push(h);
            let mut i = h as usize & mask;
            let group = loop {
                match self.slots[i] {
                    0 => {
                        self.slots[i] = me as u32 + 1;
                        break me as u32;
                    }
                    s => {
                        let first = s as usize - 1;
                        if self.hashes[first] == h && key_at(tape, recs[first]).bytes(input, scratch) == bytes {
                            break first as u32;
                        }
                    }
                }
                i = (i + 1) & mask;
            };
            tape[r as usize + 2] = group;
        }
    }
}

/// The key is a canonical array index (`0`..=`4294967294`): such keys enumerate
/// first, ascending, in `Object.keys`, which decides the order of qs's second phase.
pub(crate) fn is_array_index(b: &[u8]) -> bool {
    if b.is_empty() || b.len() > 10 || (b[0] == b'0' && b.len() > 1) {
        return false;
    }
    let mut v: u64 = 0;
    for &c in b {
        if !c.is_ascii_digit() {
            return false;
        }
        v = v * 10 + (c - b'0') as u64;
    }
    v < u32::MAX as u64
}

#[cfg(test)]
mod tests {
    /// Keys that differ only in their last bytes must still spread across the table.
    #[test]
    fn similar_keys_spread() {
        let keys: alloc::vec::Vec<alloc::string::String> = (0..52).map(|i| alloc::format!("field_{i}")).collect();
        let mask = 127usize;
        let mut slots = [false; 128];
        let mut probes = 0;
        for k in &keys {
            let mut i = super::hash(k.as_bytes(), 0) as usize & mask;
            while slots[i] {
                i = (i + 1) & mask;
                probes += 1;
            }
            slots[i] = true;
        }
        // Linear probing at load 0.4 averages well under one extra probe per key.
        assert!(probes < 52, "{probes} extra probes for 52 similar keys");
    }
}
