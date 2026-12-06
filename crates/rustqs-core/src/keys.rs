//! Splitting keys into segment chains. A byte-level port of qs 6.17's `topLevelDotsToBrackets`,
//! `splitKeyIntoSegments` and the root classification in `parseObject`.
//!
//! All structural bytes (`[ ] .`) are ASCII, and UTF-8 continuation/lead bytes are
//! >= 0x80, so scanning bytes is equivalent to qs scanning UTF-16 code units.

use crate::tape::*;
use alloc::vec::Vec;

/// One root of the chain, as a byte range into the (possibly rewritten) key.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Seg {
    /// Name range = the root after qs `stripWrappingBrackets`.
    start: u32,
    end: u32,
    /// Root was `[ ... ]` (qs: `root !== cleanRoot`, a precondition for array indices).
    wrapped: bool,
    /// Root is exactly `[]`.
    empty_root: bool,
}

pub(crate) enum Outcome {
    /// Empty key, or a prototype-guarded segment: qs `parseKeys` returns undefined.
    Dead,
    /// `extent`: one past the largest array index in the chain (u64::MAX if it
    /// can't be bounded), 0 if none.
    Live { count: u32, depth_exceeded: bool, flat: bool, extent: u64 },
}

/// The own property names of `Object.prototype` (Node 24 / V8). qs guards with
/// `has.call(Object.prototype, name)`, so compatibility needs this exact list rather
/// than a hand-picked `__proto__`/`constructor`/`prototype` set.
/// (`prototype` is deliberately absent: qs lets it through.)
const OBJECT_PROTO_KEYS: [&[u8]; 12] = [
    b"constructor",
    b"__defineGetter__",
    b"__defineSetter__",
    b"hasOwnProperty",
    b"__lookupGetter__",
    b"__lookupSetter__",
    b"isPrototypeOf",
    b"propertyIsEnumerable",
    b"toString",
    b"valueOf",
    b"__proto__",
    b"toLocaleString",
];

#[inline]
fn is_proto_key(name: &[u8]) -> bool {
    // Every guarded name is 7..=20 bytes, which rejects almost everything up front.
    (7..=20).contains(&name.len()) && OBJECT_PROTO_KEYS.contains(&name)
}

#[inline]
fn strip(root: &[u8]) -> (usize, usize, bool) {
    let n = root.len();
    if n >= 2 && root[0] == b'[' && root[n - 1] == b']' { (1, n - 1, true) } else { (0, n, false) }
}

/// qs's `topLevelDotsToBrackets`. Turns `a.b[c.d].e` into `a[b][c.d][e]`.
fn dots_to_brackets(k: &[u8], out: &mut Vec<u8>) {
    let n = k.len();
    let mut depth = 0u32;
    let mut i = 0;
    while i < n {
        let c = k[i];
        match c {
            b'[' => {
                depth += 1;
                out.push(c);
            }
            b']' => {
                depth = depth.saturating_sub(1);
                out.push(c);
            }
            b'.' if depth == 0 && i + 1 < n && k[i + 1] != b'.' && k[i + 1] != b'[' => {
                let start = i + 1;
                let mut j = start;
                while j < n && k[j] != b'.' && k[j] != b'[' {
                    j += 1;
                }
                out.push(b'[');
                out.extend_from_slice(&k[start..j]);
                out.push(b']');
                i = j;
                continue;
            }
            _ => out.push(c),
        }
        i += 1;
    }
}

/// qs's `splitKeyIntoSegments`, run after the dots rewrite. Returns `None` when the
/// prototype guard drops the key, and `Some(true)` when strictDepth is violated.
fn split(k: &[u8], o: &Options, segs: &mut Vec<Seg>) -> Option<bool> {
    let guard = o.flags & (OPT_PLAIN_OBJECTS | OPT_ALLOW_PROTOTYPES) == 0;
    let n = k.len();
    let push = |segs: &mut Vec<Seg>, s: usize, e: usize, wrapped: bool, empty_root: bool| {
        segs.push(Seg { start: s as u32, end: e as u32, wrapped, empty_root })
    };

    if o.depth == 0 {
        let (s, e, wrapped) = strip(k);
        if guard && is_proto_key(&k[s..e]) {
            return None;
        }
        push(segs, s, e, wrapped, k == b"[]");
        return Some(false);
    }

    let first = k.iter().position(|&b| b == b'[');
    let parent_end = first.unwrap_or(n);
    if parent_end > 0 {
        if guard && is_proto_key(&k[..parent_end]) {
            return None;
        }
        push(segs, 0, parent_end, false, false);
    }

    let mut open = first;
    let mut collected = 0u32;
    while let Some(op) = open {
        if collected >= o.depth {
            break;
        }
        let mut level = 1u32;
        let mut close = None;
        for (i, &b) in k.iter().enumerate().skip(op + 1) {
            if b == b'[' {
                level += 1;
            } else if b == b']' {
                level -= 1;
                if level == 0 {
                    close = Some(i);
                    break;
                }
            }
        }
        let Some(cl) = close else {
            // Unterminated group: root is '[' + rest + ']', so its name is the rest.
            push(segs, op, n, true, false);
            return Some(false);
        };
        if guard && is_proto_key(&k[op + 1..cl]) {
            return None;
        }
        push(segs, op + 1, cl, true, cl == op + 1);
        collected += 1;
        open = k[cl + 1..].iter().position(|&b| b == b'[').map(|p| p + cl + 1);
    }

    if let Some(op) = open {
        // Remainder root '[' + key.slice(open) + ']' (not prototype-guarded in qs).
        push(segs, op, n, true, false);
        return Some(o.flags & OPT_STRICT_DEPTH != 0);
    }
    Some(false)
}

enum Idx {
    Exact(u64),
    /// Digits-only, > 2^53: whether `String(parseInt(s)) === s` depends on JS's
    /// shortest-round-trip float printing. Deferred to JS (KIND_MAYBE_INDEX) rather
    /// than pulling ~20 KB of float formatting into the WASM binary.
    Maybe,
}

/// qs treats a name as an array index when `String(parseInt(s, 10)) === s && index >= 0`.
fn canonical_index(s: &[u8]) -> Option<Idx> {
    if s.is_empty() || s.len() > 21 {
        return None; // 22+ digits stringify with an exponent
    }
    if s[0] == b'0' {
        return if s.len() == 1 { Some(Idx::Exact(0)) } else { None };
    }
    let mut v: u128 = 0;
    for &b in s {
        if !b.is_ascii_digit() {
            return None;
        }
        v = v * 10 + (b - b'0') as u128;
    }
    // Every integer <= 2^53 is a double and prints as itself.
    if v <= 1 << 53 { Some(Idx::Exact(v as u64)) } else { Some(Idx::Maybe) }
}

enum Class {
    Kind(u32),
    Index(u32),
    /// Named, but decodeDotInKeys has to rewrite `%2E` to `.` in scratch.
    NamedDot,
}

fn has_pct2e(name: &[u8]) -> bool {
    name.windows(3).any(|w| w[0] == b'%' && w[1] == b'2' && (w[2] | 0x20) == b'e')
}

fn classify(s: Seg, name: &[u8], o: &Options) -> Class {
    let parse_arrays = o.flags & OPT_PARSE_ARRAYS != 0;
    if s.empty_root && parse_arrays {
        return Class::Kind(KIND_PUSH);
    }
    if o.flags & OPT_DECODE_DOT_IN_KEYS != 0 && has_pct2e(name) {
        // The decoded name contains '.', so it cannot be '', an index, or '__proto__'.
        return Class::NamedDot;
    }
    if !parse_arrays && name.is_empty() {
        return Class::Kind(KIND_ZERO);
    }
    if parse_arrays && s.wrapped
        && let Some(ix) = canonical_index(name)
    {
        let Idx::Exact(ix) = ix else { return Class::Kind(KIND_MAYBE_INDEX) };
        let infinite = o.array_limit == UNLIMITED;
        return if infinite || ix < o.array_limit as u64 {
            if ix < u32::MAX as u64 { Class::Index(ix as u32) } else { Class::Kind(KIND_INDEX_STR) }
        } else {
            Class::Kind(KIND_OVERFLOW)
        };
    }
    if name == b"__proto__" {
        return Class::Kind(KIND_PROTO);
    }
    Class::Kind(KIND_NAMED)
}

/// Could this raw (undecoded) key end up under `result[name]`? `false` only when
/// that is certain. When the raw key has no `%`/`+` (so decoding is a no-op),
/// doesn't start with `[`, and has no dots to rewrite, its top-level name is the
/// text before the first `[` (or, with depth 0, the whole key).
pub(crate) fn may_have_top_name(raw: &[u8], name: &[u8], o: &Options) -> bool {
    if raw.first() == Some(&b'[')
        || crate::simd::find_byte2(raw, b'%', b'+').is_some()
        || (o.flags & OPT_ALLOW_DOTS != 0 && raw.contains(&b'.'))
    {
        return true;
    }
    if o.depth == 0 {
        return raw == name;
    }
    let parent = crate::simd::find_byte(raw, b'[').map_or(raw, |i| &raw[..i]);
    parent == name
}

/// Segment `key` and append its SegRefs to `tape`.
pub(crate) fn emit(
    input: &[u8],
    scratch: &mut Vec<u8>,
    tmp: &mut Vec<u8>,
    segs: &mut Vec<Seg>,
    tape: &mut Vec<u32>,
    key: Ref,
    o: &Options,
) -> Outcome {
    if key.is_empty() {
        return Outcome::Dead;
    }
    let (mut in_scratch, mut base, mut len) = (key.in_scratch(), key.offset(), key.len());
    let key_ascii = key.ascii();

    if o.flags & OPT_ALLOW_DOTS != 0 {
        let kb = key.bytes(input, scratch);
        if kb.contains(&b'.') {
            tmp.clear();
            dots_to_brackets(kb, tmp);
            if tmp.len() != len {
                // Every rewrite adds one byte, so an unchanged length means nothing was rewritten.
                (in_scratch, base, len) = (true, scratch.len(), tmp.len());
                scratch.extend_from_slice(tmp);
            }
        }
    }

    segs.clear();
    let depth_exceeded = {
        let kb = if in_scratch { &scratch[base..base + len] } else { &input[base..base + len] };
        match split(kb, o, segs) {
            None => return Outcome::Dead,
            Some(d) => d,
        }
    };

    let mut flat = false;
    let mut extent = 0u64;
    for &s in segs.iter() {
        let kb = if in_scratch { &scratch[base..base + len] } else { &input[base..base + len] };
        let name = &kb[s.start as usize..s.end as usize];
        let ascii = key_ascii || name.is_ascii();
        let r = match classify(s, name, o) {
            Class::Index(ix) => Ref { w0: ix, w1: (KIND_INDEX << REF_KIND_SHIFT) | REF_ASCII },
            Class::Kind(kind) => Ref::new(in_scratch, base + s.start as usize, name.len(), ascii, kind),
            Class::NamedDot => {
                tmp.clear();
                let mut i = 0;
                while i < name.len() {
                    if i + 2 < name.len() && name[i] == b'%' && name[i + 1] == b'2' && (name[i + 2] | 0x20) == b'e' {
                        tmp.push(b'.');
                        i += 3;
                    } else {
                        tmp.push(name[i]);
                        i += 1;
                    }
                }
                let off = scratch.len();
                scratch.extend_from_slice(tmp);
                Ref::new(true, off, tmp.len(), ascii, KIND_NAMED)
            }
        };
        match r.kind() {
            KIND_INDEX => extent = extent.max(r.w0 as u64 + 1),
            KIND_INDEX_STR | KIND_MAYBE_INDEX => extent = u64::MAX,
            _ => {}
        }
        if segs.len() == 1 && r == key {
            flat = true;
        }
        tape.push(r.w0);
        tape.push(r.w1);
    }
    Outcome::Live { count: segs.len() as u32, depth_exceeded, flat, extent }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn index_canonicalisation() {
        let c = |x: &[u8]| match canonical_index(x) {
            None => "none".into(),
            Some(Idx::Maybe) => "maybe".into(),
            Some(Idx::Exact(v)) => alloc::format!("{v}"),
        };
        assert_eq!(c(b"0"), "0");
        assert_eq!(c(b"20"), "20");
        assert_eq!(c(b"007"), "none");
        assert_eq!(c(b"-1"), "none");
        assert_eq!(c(b"1e3"), "none");
        assert_eq!(c(b"9007199254740992"), "9007199254740992");
        assert_eq!(c(b"9007199254740993"), "maybe");
        assert_eq!(c(b"1000000000000000000000"), "none");
    }

    #[test]
    fn dots() {
        let r = |s: &str| {
            let mut v = Vec::new();
            dots_to_brackets(s.as_bytes(), &mut v);
            alloc::string::String::from_utf8(v).unwrap()
        };
        assert_eq!(r("a.b.c"), "a[b][c]");
        assert_eq!(r("a[b.c].d"), "a[b.c][d]");
        assert_eq!(r("a..b"), "a.[b]");
        assert_eq!(r("a.[b]"), "a.[b]");
        assert_eq!(r("a."), "a.");
        assert_eq!(r("a.b]c.d"), "a[b]c][d]");
    }
}
