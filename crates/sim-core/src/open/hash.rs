use std::fmt::Write;

const C: [u32; 4] = [0x239b961b, 0xab0e9789, 0x38b34ae5, 0xa1e38b93];
const R: [u32; 4] = [15, 16, 17, 18];
const S: [u32; 4] = [19, 17, 15, 13];
const A: [u32; 4] = [0x561ccd1b, 0x0bcaa747, 0x96cd1c35, 0x32ac3b17];

// MurmurHash3 x86 128, seed 0, fed in pieces of any size. It finds damage and tells
// contents apart; it is no defence against someone who picks the contents.
// `src/runtime/store/hash.js` is the same algorithm, held to the same vectors.
#[derive(Clone, Default)]
pub struct Hasher {
    h: [u32; 4],
    tail: [u8; 16],
    // Bytes fed so far. Only the low 32 bits are part of the algorithm.
    len: u64,
}
// What lane `i` of a block is mixed in as.
fn lane(block: &[u8; 16], i: usize) -> u32 {
    u32::from_le_bytes(block[i * 4..i * 4 + 4].try_into().unwrap())
        .wrapping_mul(C[i])
        .rotate_left(R[i])
        .wrapping_mul(C[(i + 1) % 4])
}
impl Hasher {
    fn block(&mut self, block: &[u8; 16]) {
        // In order: a lane adds its neighbour as the block found it, except for the last,
        // which adds the first one finished.
        for i in 0..4 {
            self.h[i] = (self.h[i] ^ lane(block, i))
                .rotate_left(S[i])
                .wrapping_add(self.h[(i + 1) % 4])
                .wrapping_mul(5)
                .wrapping_add(A[i]);
        }
    }
    pub fn update(&mut self, mut bytes: &[u8]) {
        let held = (self.len % 16) as usize;
        self.len += bytes.len() as u64;
        if held > 0 {
            let n = bytes.len().min(16 - held);
            self.tail[held..held + n].copy_from_slice(&bytes[..n]);
            if held + n < 16 {
                return;
            }
            self.block(&self.tail.clone());
            bytes = &bytes[n..];
        }
        let mut blocks = bytes.chunks_exact(16);
        for b in &mut blocks {
            self.block(b.try_into().unwrap());
        }
        let rest = blocks.remainder();
        self.tail[..rest.len()].copy_from_slice(rest);
    }
    // 32 lowercase hexadecimal digits: the 16 bytes of the result, each word little-endian.
    pub fn finish(mut self) -> String {
        let held = (self.len % 16) as usize;
        self.tail[held..].fill(0);
        let mut h = std::array::from_fn(|i| self.h[i] ^ lane(&self.tail, i) ^ self.len as u32);
        mix(&mut h);
        for h in &mut h {
            *h ^= *h >> 16;
            *h = h.wrapping_mul(0x85ebca6b);
            *h ^= *h >> 13;
            *h = h.wrapping_mul(0xc2b2ae35);
            *h ^= *h >> 16;
        }
        mix(&mut h);
        let mut out = String::with_capacity(32);
        for byte in h.iter().flat_map(|h| h.to_le_bytes()) {
            write!(out, "{byte:02x}").unwrap();
        }
        out
    }
}
fn mix(h: &mut [u32; 4]) {
    h[0] = h.iter().fold(0, |a, &b| a.wrapping_add(b));
    for i in 1..4 {
        h[i] = h[i].wrapping_add(h[0]);
    }
}
pub fn hash(bytes: &[u8]) -> String {
    let mut h = Hasher::default();
    h.update(bytes);
    h.finish()
}

// The digest of a whole world: every record in byte order of its key, as the compact JSON
// array of its key and the length of its value in decimal, then the value itself. The
// quotes end the key and the length ends the value, so no two sets of records run
// together into the same bytes.
#[derive(Clone, Default)]
pub struct Digest {
    hash: Hasher,
    last: Option<String>,
}
impl Digest {
    // Keys must come in strictly ascending order; the error leaves the digest as it was.
    pub fn add(&mut self, key: &str, value: &[u8]) -> Result<(), &'static str> {
        if self.last.as_deref().is_some_and(|last| last >= key) {
            return Err("order");
        }
        let head = serde_json::to_vec(&(key, value.len().to_string())).unwrap();
        self.hash.update(&head);
        self.hash.update(value);
        self.last = Some(key.to_owned());
        Ok(())
    }
    pub fn finish(self) -> String {
        self.hash.finish()
    }
}
pub fn digest<'a>(
    records: impl IntoIterator<Item = (&'a str, &'a [u8])>,
) -> Result<String, &'static str> {
    let mut d = Digest::default();
    for (key, value) in records {
        d.add(key, value)?;
    }
    Ok(d.finish())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    #[derive(serde::Deserialize)]
    struct Vectors {
        text: Vec<(String, String)>,
        bytes: Vec<(u32, String)>,
        digest: Vec<(Vec<(String, String)>, String)>,
    }
    fn vectors() -> Vectors {
        serde_json::from_str(include_str!("../../tests/data/open/hash.json")).unwrap()
    }
    fn generated(len: u32) -> Vec<u8> {
        let mut x = len;
        (0..len)
            .map(|_| {
                x = x.wrapping_mul(1103515245).wrapping_add(12345);
                (x >> 16) as u8
            })
            .collect()
    }
    #[test]
    fn hashes_match_the_shared_vectors() {
        let v = vectors();
        assert!(!v.text.is_empty() && !v.bytes.is_empty());
        for (text, want) in v.text {
            assert_eq!(hash(text.as_bytes()), want, "{text:?}");
        }
        for (len, want) in v.bytes {
            assert_eq!(hash(&generated(len)), want, "{len} bytes");
        }
    }
    #[test]
    fn pieces_hash_like_the_whole() {
        let data = generated(255);
        let whole = hash(&data);
        for size in 1..40 {
            let mut h = Hasher::default();
            data.chunks(size).for_each(|c| h.update(c));
            assert_eq!(h.finish(), whole, "pieces of {size}");
        }
    }
    #[test]
    fn digests_match_the_shared_vectors() {
        let v = vectors().digest;
        assert!(!v.is_empty());
        for (records, want) in v {
            let map: BTreeMap<_, _> = records.into_iter().collect();
            let got = digest(map.iter().map(|(k, v)| (k.as_str(), v.as_bytes())));
            assert_eq!(got.unwrap(), want, "{map:?}");
        }
    }
    #[test]
    fn digest_refuses_keys_out_of_order() {
        let mut d = Digest::default();
        d.add("b", b"1").unwrap();
        for key in ["a", "b"] {
            assert_eq!(d.add(key, b"2"), Err("order"));
        }
        d.add("c", b"3").unwrap();
        assert_eq!(d.finish(), digest([("b", &b"1"[..]), ("c", b"3")]).unwrap());
    }
}
