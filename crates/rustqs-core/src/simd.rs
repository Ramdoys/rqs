//! Byte search 16 bytes at a time: WASM simd128 (`v128`), SSE2 on x86_64, NEON on
//! aarch64. Other targets, and the tail of every buffer, use plain loops. The test
//! at the bottom checks every function against `iter().position()`.
#![allow(unsafe_code)]

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
mod imp {
    use core::arch::wasm32::*;
    pub const LANE_BITS: u32 = 1;
    #[inline(always)]
    fn load(c: &[u8; 16]) -> v128 {
        // SAFETY: 16 readable bytes; wasm loads have no alignment requirement.
        unsafe { core::ptr::read_unaligned(c.as_ptr() as *const v128) }
    }
    #[inline(always)]
    pub fn eq1(c: &[u8; 16], a: u8) -> u64 {
        u8x16_bitmask(u8x16_eq(load(c), u8x16_splat(a))) as u64
    }
    #[inline(always)]
    pub fn eq2(c: &[u8; 16], a: u8, b: u8) -> u64 {
        let v = load(c);
        u8x16_bitmask(v128_or(u8x16_eq(v, u8x16_splat(a)), u8x16_eq(v, u8x16_splat(b)))) as u64
    }
}

#[cfg(target_arch = "x86_64")]
mod imp {
    use core::arch::x86_64::*;
    pub const LANE_BITS: u32 = 1;
    // SAFETY (all): SSE2 is part of the x86_64 baseline; loadu has no alignment requirement.
    #[inline(always)]
    pub fn eq1(c: &[u8; 16], a: u8) -> u64 {
        unsafe {
            let v = _mm_loadu_si128(c.as_ptr() as *const __m128i);
            _mm_movemask_epi8(_mm_cmpeq_epi8(v, _mm_set1_epi8(a as i8))) as u32 as u64
        }
    }
    #[inline(always)]
    pub fn eq2(c: &[u8; 16], a: u8, b: u8) -> u64 {
        unsafe {
            let v = _mm_loadu_si128(c.as_ptr() as *const __m128i);
            let m = _mm_or_si128(_mm_cmpeq_epi8(v, _mm_set1_epi8(a as i8)), _mm_cmpeq_epi8(v, _mm_set1_epi8(b as i8)));
            _mm_movemask_epi8(m) as u32 as u64
        }
    }
}

#[cfg(target_arch = "aarch64")]
mod imp {
    use core::arch::aarch64::*;
    /// NEON has no movemask: narrow each 0x00/0xFF lane to a nibble (shrn #4).
    pub const LANE_BITS: u32 = 4;
    #[inline(always)]
    fn nibbles(m: uint8x16_t) -> u64 {
        unsafe { vget_lane_u64(vreinterpret_u64_u8(vshrn_n_u16(vreinterpretq_u16_u8(m), 4)), 0) }
    }
    // SAFETY (all): NEON is part of the aarch64 baseline; vld1q_u8 is unaligned.
    #[inline(always)]
    pub fn eq1(c: &[u8; 16], a: u8) -> u64 {
        unsafe { nibbles(vceqq_u8(vld1q_u8(c.as_ptr()), vdupq_n_u8(a))) }
    }
    #[inline(always)]
    pub fn eq2(c: &[u8; 16], a: u8, b: u8) -> u64 {
        unsafe {
            let v = vld1q_u8(c.as_ptr());
            nibbles(vorrq_u8(vceqq_u8(v, vdupq_n_u8(a)), vceqq_u8(v, vdupq_n_u8(b))))
        }
    }
}

macro_rules! simd_blocks {
    ($h:expr, $i:ident, |$c:ident| $mask:expr) => {
        #[cfg(any(all(target_arch = "wasm32", target_feature = "simd128"), target_arch = "x86_64", target_arch = "aarch64"))]
        while $i + 16 <= $h.len() {
            let $c: &[u8; 16] = $h[$i..$i + 16].try_into().unwrap();
            let m: u64 = $mask;
            if m != 0 {
                return Some($i + (m.trailing_zeros() / imp::LANE_BITS) as usize);
            }
            $i += 16;
        }
    };
}

/// First index of `b` in `h`.
#[inline]
pub(crate) fn find_byte(h: &[u8], b: u8) -> Option<usize> {
    let mut i = 0;
    simd_blocks!(h, i, |c| imp::eq1(c, b));
    h[i..].iter().position(|&x| x == b).map(|p| p + i)
}

/// First index of `a` or `b` in `h`.
#[inline]
pub(crate) fn find_byte2(h: &[u8], a: u8, b: u8) -> Option<usize> {
    let mut i = 0;
    simd_blocks!(h, i, |c| imp::eq2(c, a, b));
    h[i..].iter().position(|&x| x == a || x == b).map(|p| p + i)
}

#[cfg(test)]
mod tests {
    use super::*;
    use alloc::vec::Vec;

    #[test]
    fn matches_scalar() {
        // xorshift-driven random haystacks over a tiny alphabet so hits land in
        // every lane position, block boundary and tail.
        let mut x: u32 = 0x9E37_79B9;
        let mut rnd = || {
            x ^= x << 13;
            x ^= x >> 17;
            x ^= x << 5;
            x
        };
        let alpha = b"ab%+&=[]\xC3\xA9";
        for _ in 0..20_000 {
            let n = (rnd() % 70) as usize;
            let h: Vec<u8> = (0..n).map(|_| alpha[(rnd() as usize) % alpha.len()]).collect();
            for &b in b"&%=+\xA9z" {
                assert_eq!(find_byte(&h, b), h.iter().position(|&y| y == b), "{h:?} {b}");
            }
            assert_eq!(find_byte2(&h, b'%', b'+'), h.iter().position(|&y| y == b'%' || y == b'+'));
        }
    }
}
