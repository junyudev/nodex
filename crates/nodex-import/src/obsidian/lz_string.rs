//! Obsidian Excalidraw stores compressed drawings as LZ-string Base64 over UTF-16.

/// Decodes LZ-string with a limit on the number of UTF-16 code units it can emit.
pub(super) fn decompress(input: &str, limit: usize) -> Option<Vec<u16>> {
    let mut bits = Bits {
        input: input.bytes(),
        current: 0,
        remaining: 0,
    };
    let first = match bits.read(2)? {
        0 => bits.read(8)? as u16,
        1 => bits.read(16)? as u16,
        2 => return Some(Vec::new()),
        _ => return None,
    };
    if limit == 0 {
        return None;
    }

    let literal = |unit| Entry {
        prefix: None,
        unit,
        first: unit,
        len: 1,
    };
    let mut dictionary = vec![literal(0); 3];
    dictionary.push(literal(first));
    let mut output = vec![first];
    let mut previous = 3;
    let mut width = 3;
    let mut until_wider = 4;

    loop {
        let mut code = bits.read(width)?;
        match code {
            0 | 1 => {
                let unit = bits.read(if code == 0 { 8 } else { 16 })? as u16;
                code = dictionary.len();
                dictionary.push(literal(unit));
                consume_slot(&mut width, &mut until_wider);
            }
            2 => return Some(output),
            _ => {}
        }
        let previous_entry = dictionary[previous];
        let first = match code.cmp(&dictionary.len()) {
            std::cmp::Ordering::Equal => previous_entry.first,
            std::cmp::Ordering::Less if code >= 3 => dictionary[code].first,
            _ => return None,
        };
        // A code equal to the next dictionary index denotes the entry we are adding now.
        dictionary.push(Entry {
            prefix: Some(previous),
            unit: first,
            first: previous_entry.first,
            len: previous_entry.len + 1,
        });
        consume_slot(&mut width, &mut until_wider);

        let end = output.len().checked_add(dictionary[code].len)?;
        if end > limit {
            return None;
        }
        let mut at = end;
        output.resize(end, 0);
        let mut next = Some(code);
        while let Some(index) = next {
            let entry = dictionary[index];
            at -= 1;
            output[at] = entry.unit;
            next = entry.prefix;
        }
        previous = code;
    }
}

fn consume_slot(width: &mut usize, until_wider: &mut usize) {
    *until_wider -= 1;
    if *until_wider == 0 {
        *until_wider = 1 << *width;
        *width += 1;
    }
}

#[derive(Clone, Copy)]
struct Entry {
    prefix: Option<usize>,
    unit: u16,
    first: u16,
    len: usize,
}

struct Bits<'a> {
    input: std::str::Bytes<'a>,
    current: u8,
    remaining: u8,
}

impl Bits<'_> {
    fn read(&mut self, width: usize) -> Option<usize> {
        let mut value = 0;
        for bit in 0..width {
            if self.remaining == 0 {
                self.current = match self.input.find(|byte| !byte.is_ascii_whitespace())? {
                    byte @ b'A'..=b'Z' => byte - b'A',
                    byte @ b'a'..=b'z' => byte - b'a' + 26,
                    byte @ b'0'..=b'9' => byte - b'0' + 52,
                    b'+' => 62,
                    b'/' => 63,
                    _ => return None,
                };
                self.remaining = 6;
            }
            self.remaining -= 1;
            value |= usize::from((self.current >> self.remaining) & 1) << bit;
        }
        Some(value)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64_decoding_matches_lz_string_vectors_and_stops_at_limit() {
        // Produced by LZString.compressToBase64, whose bits differ from ordinary Base64.
        let compressed = "BIUwNmD2AEDukCcwBMg=";
        let decoded = decompress(compressed, 11).unwrap();
        assert_eq!(String::from_utf16(&decoded).unwrap(), "Hello world");
        assert!(decompress(compressed, 10).is_none());
        assert!(decompress(&compressed[..5], 100).is_none());
        assert!(decompress("####", 100).is_none());
    }
}
