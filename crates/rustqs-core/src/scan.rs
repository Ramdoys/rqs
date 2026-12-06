//! Splitting the input into parts, and parts into key and value.

/// `String#split(delim, limit)` over the input, yielding `(start, end)` byte ranges.
///
/// Splitting the raw bytes is equivalent to qs splitting the `%5B/%5D`-cleaned string
/// only because the caller rejects delimiters containing any of `%[]5BbDd`.
pub(crate) struct Parts<'a> {
    input: &'a [u8],
    delim: &'a [u8],
    pos: usize,
    remaining: u32,
    done: bool,
}

impl<'a> Parts<'a> {
    pub(crate) fn new(input: &'a [u8], start: usize, delim: &'a [u8], limit: u32) -> Self {
        Parts { input, delim, pos: start, remaining: limit, done: false }
    }
}

impl Iterator for Parts<'_> {
    type Item = (usize, usize);
    #[inline]
    fn next(&mut self) -> Option<(usize, usize)> {
        if self.done || self.remaining == 0 {
            return None;
        }
        self.remaining -= 1;
        let start = self.pos;
        match find(self.input, start, self.delim) {
            Some(d) => {
                self.pos = d + self.delim.len();
                Some((start, d))
            }
            None => {
                self.done = true;
                Some((start, self.input.len()))
            }
        }
    }
}

#[inline]
fn find(h: &[u8], from: usize, needle: &[u8]) -> Option<usize> {
    let (&first, rest) = needle.split_first()?;
    let mut i = from;
    while let Some(p) = crate::simd::find_byte(&h[i..], first) {
        let at = i + p;
        if h[at + 1..].starts_with(rest) {
            return Some(at);
        }
        i = at + 1;
    }
    None
}

/// Where a part splits into key and value, per qs:
/// `pos = part.indexOf(']=') !== -1 ? that + 1 : part.indexOf('=')`, evaluated on the
/// *cleaned* part (so `%5D=` counts as `]=`).
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Split {
    /// Byte index of the `=` in the raw part.
    pub pos: Option<usize>,
    /// qs `isEmptyBracketKey`: the two cleaned chars before `pos` are `[` `]`.
    pub empty_bracket: bool,
}

#[inline]
fn logical(p: &[u8], i: usize) -> (u8, usize) {
    if p[i] == b'%' && i + 2 < p.len() && p[i + 1] == b'5' {
        match p[i + 2] {
            b'B' | b'b' => return (b'[', 3),
            b'D' | b'd' => return (b']', 3),
            _ => {}
        }
    }
    (p[i], 1)
}

pub(crate) fn find_split(p: &[u8]) -> Split {
    let mut first_eq = None;
    let (mut prev2, mut prev1) = (0u8, 0u8);
    let mut i = 0;
    while i < p.len() {
        let (c, w) = logical(p, i);
        if c == b'=' {
            if prev1 == b']' {
                // The first `]=` can't come before the first `=`, and it takes priority.
                return Split { pos: Some(i), empty_bracket: prev2 == b'[' };
            }
            if first_eq.is_none() {
                first_eq = Some(i);
            }
        }
        prev2 = prev1;
        prev1 = c;
        i += w;
    }
    // If the first `=` had a `]` before it, we would have returned above, so it
    // cannot be an empty-bracket key.
    Split { pos: first_eq, empty_bracket: false }
}

#[cfg(test)]
mod tests {
    use super::*;
    use alloc::vec::Vec;

    fn parts<'a>(s: &'a str, d: &str, lim: u32) -> Vec<&'a str> {
        Parts::new(s.as_bytes(), 0, d.as_bytes(), lim).map(|(a, b)| &s[a..b]).collect()
    }

    #[test]
    fn split_semantics() {
        assert_eq!(parts("a&b&&c", "&", 1000), ["a", "b", "", "c"]);
        assert_eq!(parts("", "&", 1000), [""]);
        assert_eq!(parts("a&b&c", "&", 2), ["a", "b"]);
        assert_eq!(parts("a&b", "&", 0), Vec::<&str>::new());
        assert_eq!(parts("a&&b&&", "&&", 9), ["a", "b", ""]);
    }

    #[test]
    fn key_value_split() {
        let s = |x: &str| find_split(x.as_bytes());
        assert_eq!(s("a=b"), Split { pos: Some(1), empty_bracket: false });
        assert_eq!(s("a[b=c]=d"), Split { pos: Some(6), empty_bracket: false });
        assert_eq!(s("a=b]=c"), Split { pos: Some(4), empty_bracket: false });
        assert_eq!(s("a[]=b"), Split { pos: Some(3), empty_bracket: true });
        assert_eq!(s("a%5B%5D=b"), Split { pos: Some(7), empty_bracket: true });
        assert_eq!(s("a%5b%5d=b"), Split { pos: Some(7), empty_bracket: true });
        assert_eq!(s("[]=b"), Split { pos: Some(2), empty_bracket: true });
        assert_eq!(s("ab"), Split { pos: None, empty_bracket: false });
        assert_eq!(s("%5%5D=x"), Split { pos: Some(5), empty_bracket: false });
    }
}
