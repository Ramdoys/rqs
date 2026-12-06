//! Locks the exact tape bytes of the worked example in docs/TAPE.md.

use rustqs_core::tape::*;
use rustqs_core::{Options, Parser, Status};

#[test]
fn worked_example() {
    let input = b"a[b][]=1&c=x%20y";
    let mut p = Parser::new();
    assert_eq!(p.parse(input, &Options::default()), Status::Ok);
    #[rustfmt::skip]
    let want: &[u32] = &[
        // header
        MAGIC, 0, 2, HF_NESTED | HF_INPUT_ASCII, 30, 3, 10, 0, // bound: 2 values + 4 segments + 2 pairs + 2
        // pair 0: a[b][]=1
        3 | PF_EMPTY_BRACKET, 1, 0,     // 3 segs, 1 value, group 0 (first)
        0, 0x0800_0006,                 // key   "a[b][]"  input[0..6], ascii
        0, 0x0800_0001,                 // seg   NAMED "a"
        2, 0x0800_0001,                 // seg   NAMED "b"
        5, 0x1800_0000,                 // seg   PUSH (len 0)
        7, 0x0800_0001,                 // value "1"
        // pair 1: c=x%20y
        1, 1, 1,
        9, 0x0800_0001,                 // key   "c"
        9, 0x0800_0001,                 // seg   NAMED "c"  (same as the key, so flat)
        0, 0x8800_0003,                 // value "x y"  scratch[0..3]
    ];
    assert_eq!(p.tape, want);
    assert_eq!(p.scratch, b"x y");
}

#[test]
fn flat_query_clears_nested_flag() {
    let mut p = Parser::new();
    p.parse(b"a=1&b=%C3%A9&c", &Options::default());
    assert_eq!(p.tape[H_FLAGS] & HF_NESTED, 0);
}

#[test]
fn guarded_pairs_are_dropped_before_value_decoding() {
    let mut p = Parser::new();
    p.parse(b"%5F%5Fproto__[x]=%C3%A9&toString=1&a=2", &Options::default());
    assert_eq!(p.tape[H_PAIRS], 1);
    // Only the guarded key was decoded into scratch, then rolled back.
    assert_eq!(p.tape[H_SCRATCH_LEN], 0);
}

#[test]
fn duplicate_keys_share_a_group() {
    let mut p = Parser::new();
    p.parse(b"a=1&b=2&a=3&%61=4&7=x&b", &Options::default());
    let groups: Vec<(u32, bool)> = pairs(&p.tape).map(|x| (x.group, x.has(PF_INDEX_KEY))).collect();
    assert_eq!(groups, [(0, false), (1, false), (0, false), (0, false), (4, true), (1, false)]);
}

#[test]
fn dedup_survives_table_growth() {
    let input: String = (0..500).map(|i| format!("k{}=v&", i % 137)).collect();
    let mut p = Parser::new();
    p.set_seed(0xDEAD_BEEF);
    p.parse(input.as_bytes(), &Options::default());
    for (i, pr) in pairs(&p.tape).enumerate() {
        assert_eq!(pr.group as usize, i % 137);
    }
}

#[test]
fn filtered_parse_keeps_only_possible_matches() {
    let mut p = Parser::new();
    let input = b"a=1&ab=2&a[x]=3&[a]=4&%61=5&b=6&a.c=7";
    p.parse_filtered(input, &Options::default(), Some(b"a"));
    let keys: Vec<String> = pairs(&p.tape).map(|x| String::from_utf8(x.key.bytes(input, &p.scratch).to_vec()).unwrap()).collect();
    // `ab`, `b` and `a.c` (no allowDots) are skipped; `[a]` and `%61` can't be ruled out cheaply.
    assert_eq!(keys, ["a", "a[x]", "[a]", "a"]);
}

#[test]
fn array_bound_covers_explicit_indices() {
    let mut p = Parser::new();
    p.parse(b"a[7]=x&b=1&b=2", &Options::default());
    // index 7, 3 values, 4 segments, 3 pairs, plus 2
    assert_eq!(p.tape[H_ARRAY_BOUND], 8 + 3 + 4 + 3 + 2);
    let o = Options { array_limit: UNLIMITED, ..Options::default() };
    p.parse(b"a[99999999999999999999]=x", &o);
    assert_eq!(p.tape[H_ARRAY_BOUND], u32::MAX);
}
