//! Percent-decoding with exact qs `utils.decode` semantics.
//!
//! qs (utf-8):     `decodeURIComponent(s.replace(/\+/g, ' '))`, and on *any* error
//!                 (bad `%XX`, or bytes that are not valid UTF-8) the whole string
//!                 comes back undecoded, with only `+` turned into a space.
//! qs (iso-8859-1): `%XX` becomes the Latin-1 char U+00XX. Never fails.
//!
//! "Undecoded" means the *cleaned* string: qs rewrites `%5B`/`%5D` (any case) to
//! `[`/`]` on the whole input before splitting. That is why the fallback still
//! rewrites those triples.

use crate::tape::Ref;
use alloc::vec::Vec;

/// Nibble value for hex digits, 0xFF otherwise.
pub(crate) static HEX_LUT: [u8; 256] = {
    let mut t = [0xFFu8; 256];
    let mut i = 0;
    while i < 10 {
        t[b'0' as usize + i] = i as u8;
        i += 1;
    }
    let mut i = 0;
    while i < 6 {
        t[b'a' as usize + i] = 10 + i as u8;
        t[b'A' as usize + i] = 10 + i as u8;
        i += 1;
    }
    t
};

#[inline(always)]
fn hex2(hi: u8, lo: u8) -> Option<u8> {
    let (h, l) = (HEX_LUT[hi as usize], HEX_LUT[lo as usize]);
    // Valid nibbles are < 16; 0xFF has the high bits set.
    if (h | l) & 0xF0 == 0 { Some(h << 4 | l) } else { None }
}

/// Decode `src` (located at `off` in the input). Returns a Ref into the input when
/// nothing changes, else into `scratch`.
pub(crate) fn decode(src: &[u8], off: usize, iso: bool, scratch: &mut Vec<u8>) -> Ref {
    if crate::simd::find_byte2(src, b'%', b'+').is_none() {
        return Ref::new(false, off, src.len(), src.is_ascii(), 0);
    }

    let start = scratch.len();
    let n = src.len();
    let mut non_ascii = false; // any output byte >= 0x80
    let mut decoded_high = false; // a %XX produced a byte >= 0x80 (needs UTF-8 validation)
    let mut i = 0;
    while i < n {
        let b = src[i];
        match b {
            b'+' => {
                scratch.push(b' ');
                i += 1;
            }
            b'%' => match if i + 2 < n { hex2(src[i + 1], src[i + 2]) } else { None } {
                Some(v) => {
                    if v >= 0x80 {
                        non_ascii = true;
                        if iso {
                            // U+0080..U+00FF as UTF-8
                            scratch.push(0xC0 | (v >> 6));
                            scratch.push(0x80 | (v & 0x3F));
                        } else {
                            decoded_high = true;
                            scratch.push(v);
                        }
                    } else {
                        scratch.push(v);
                    }
                    i += 3;
                }
                None if iso => {
                    scratch.push(b'%');
                    i += 1;
                }
                None => {
                    scratch.truncate(start);
                    return fallback(src, scratch);
                }
            },
            _ => {
                non_ascii |= b >= 0x80;
                scratch.push(b);
                i += 1;
            }
        }
    }

    // Raw input bytes are valid UTF-8 (the JS side encodes a well-formed string), so
    // only %-decoded high bytes can break validity. When they do, decodeURIComponent
    // throws URIError exactly when Rust's validator rejects (overlongs, surrogates,
    // > U+10FFFF, truncated sequences).
    if decoded_high && core::str::from_utf8(&scratch[start..]).is_err() {
        scratch.truncate(start);
        return fallback(src, scratch);
    }
    Ref::new(true, start, scratch.len() - start, !non_ascii, 0)
}

/// The undecoded but cleaned form: `%5B` and `%5D` (any case) become brackets, `+` becomes a space.
fn fallback(src: &[u8], scratch: &mut Vec<u8>) -> Ref {
    let start = scratch.len();
    let n = src.len();
    let mut i = 0;
    while i < n {
        let b = src[i];
        if b == b'%' && i + 2 < n && src[i + 1] == b'5' {
            match src[i + 2] {
                b'B' | b'b' => {
                    scratch.push(b'[');
                    i += 3;
                    continue;
                }
                b'D' | b'd' => {
                    scratch.push(b']');
                    i += 3;
                    continue;
                }
                _ => {}
            }
        }
        scratch.push(if b == b'+' { b' ' } else { b });
        i += 1;
    }
    Ref::new(true, start, scratch.len() - start, src.is_ascii(), 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn d(s: &str, iso: bool) -> alloc::string::String {
        let mut sc = Vec::new();
        let r = decode(s.as_bytes(), 0, iso, &mut sc);
        alloc::string::String::from_utf8(r.bytes(s.as_bytes(), &sc).to_vec()).unwrap()
    }

    #[test]
    fn lut() {
        assert_eq!(hex2(b'4', b'1'), Some(0x41));
        assert_eq!(hex2(b'f', b'F'), Some(0xFF));
        assert_eq!(hex2(b'g', b'0'), None);
        assert_eq!(hex2(b'0', 0xC3), None);
    }

    #[test]
    fn utf8_semantics() {
        assert_eq!(d("a+b%20c", false), "a b c");
        assert_eq!(d("%C3%A9", false), "é");
        assert_eq!(d("%C3", false), "%C3"); // truncated UTF-8 leaves the whole string raw
        assert_eq!(d("%ZZ%5B+x", false), "%ZZ[ x"); // fallback is cleaned
        assert_eq!(d("%ED%A0%80", false), "%ED%A0%80"); // encoded surrogate, URIError in JS
        assert_eq!(d("%C0%AF", false), "%C0%AF"); // overlong
        assert_eq!(d("%", false), "%");
        assert_eq!(d("ab%4", false), "ab%4");
        assert_eq!(d("%2B", false), "+");
    }

    #[test]
    fn iso_semantics() {
        assert_eq!(d("%E9", true), "é");
        assert_eq!(d("%ZZ%41", true), "%ZZA");
        assert_eq!(d("%C3%A9", true), "Ã©");
    }
}
