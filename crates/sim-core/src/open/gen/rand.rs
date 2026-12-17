use super::super::hash;
use serde_json::json;

// Everything here is integer arithmetic on fixed widths. Products wrap, shifts of signed
// values round down, and bytes are read little-endian, so a native build and a WASM build
// cannot part ways.

fn mix(mut h: u64) -> u64 {
    h ^= h >> 33;
    h = h.wrapping_mul(0xff51afd7ed558ccd);
    h ^= h >> 33;
    h = h.wrapping_mul(0xc4ceb9fe1a85ec53);
    h ^ (h >> 33)
}

// A source of numbers that depend only on who asks and where. Streams split off one root
// for different purposes have nothing to do with each other, so a change in what one of
// them is used for never moves what the others make.
#[derive(Clone, Copy)]
pub struct Stream(u64);
impl Stream {
    // The first eight bytes of the hash of what a world is generated from.
    pub fn root(id: &str, version: u32, params_hash: &str, seed: u64) -> Self {
        let text = json!([id, version, params_hash, seed.to_string()]).to_string();
        let digest = u64::from_str_radix(&hash(text.as_bytes())[..16], 16).unwrap();
        Self(digest.swap_bytes())
    }
    pub fn split(self, purpose: u64) -> Self {
        Self(mix(self.0 ^ purpose.wrapping_mul(0x9e3779b97f4a7c15)))
    }
    pub fn at(self, x: i64, y: i64) -> Dice {
        let h = mix(self.0 ^ (x as u64).wrapping_mul(0xa0761d6478bd642f));
        Dice(mix(h ^ (y as u64).wrapping_mul(0xe7037ed1a0b428db)))
    }
}
// The numbers of one place, one after another.
#[derive(Clone)]
pub struct Dice(u64);
impl Dice {
    pub fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e3779b97f4a7c15);
        mix(self.0)
    }
    // 0..n
    pub fn below(&mut self, n: u32) -> i64 {
        ((self.next() >> 32) * n as u64 >> 32) as i64
    }
    // from..=to
    pub fn within(&mut self, from: i64, to: i64) -> i64 {
        from + self.below((to - from + 1) as u32)
    }
    pub fn permille(&mut self, p: i64) -> bool {
        self.below(1000) < p
    }
}

// A smooth field over the plane: random values at the nodes of a square lattice, blended
// with quadratic B-splines. It lies within ±2^15 and mostly within ±2^14. The lattice is
// turned by a Pythagorean triple so that its axes do not show in the shapes drawn from it.
// Between nodes the field is a polynomial, and neighbouring cells mostly share theirs, so it
// is kept between calls.
#[derive(Clone)]
pub struct Field {
    stream: Stream,
    turn: [i64; 2],
    pitch: i64,
    // From a place between two nodes to 2^32.
    step: i64,
    // Where the square the polynomial holds for begins, and its coefficients over 2^6, by
    // power of the way south and east through it.
    base: [i64; 2],
    poly: [[i64; 3]; 3],
}
impl Field {
    pub fn new(stream: Stream, [a, b, c]: [i64; 3], pitch: i64) -> Self {
        let pitch = pitch * c;
        Self {
            stream,
            turn: [a, b],
            pitch,
            step: (1 << 32) / pitch,
            // Nowhere near any cell.
            base: [i64::MIN / 2; 2],
            poly: [[0; 3]; 3],
        }
    }
    #[inline]
    pub fn at(&mut self, x: i64, y: i64) -> i64 {
        let [a, b] = self.turn;
        let [u, v] = [a * x + b * y, a * y - b * x];
        let mut p = u - self.base[0];
        let mut q = v - self.base[1];
        if p < 0 || p >= self.pitch || q < 0 || q >= self.pitch {
            self.enter(u, v);
            p = u - self.base[0];
            q = v - self.base[1];
        }
        let (p, q) = ((p * self.step) >> 20, (q * self.step) >> 20);
        let [c, d, e] = &self.poly;
        let c = ((((c[2] * p) >> 12) + c[1]) * p >> 12) + c[0];
        let d = ((((d[2] * p) >> 12) + d[1]) * p >> 12) + d[0];
        let e = ((((e[2] * p) >> 12) + e[1]) * p >> 12) + e[0];
        ((((e * q) >> 12) + d) * q >> 12) + c >> 8
    }
    #[inline(never)]
    fn enter(&mut self, u: i64, v: i64) {
        let node = [u, v].map(|v| v.div_euclid(self.pitch));
        self.base = node.map(|n| n * self.pitch);
        let value = |i: i64, j: i64| {
            let mut dice = self.stream.at(node[0] + i, node[1] + j);
            ((dice.next() >> 48) as i64 - (1 << 15)) << 6
        };
        // Twice the spline through three values, by power of the way from the first.
        let spline = |[a, b, c]: [i64; 3]| [a + b, 2 * (b - a), a - 2 * b + c];
        let rows = [0, 1, 2].map(|j| spline([0, 1, 2].map(|i| value(i, j))));
        for i in 0..3 {
            let column = spline(rows.map(|r| r[i]));
            for j in 0..3 {
                self.poly[j][i] = column[j]
            }
        }
    }
}

// The sine of a quarter turn in eight steps, over 2^12.
const SINE: [i64; 9] = [0, 799, 1567, 2276, 2896, 3406, 3784, 4017, 4096];
// The unit vector of one of 32 directions, over 2^12.
pub fn direction(k: i64) -> [i64; 2] {
    let sine = |k: i64| {
        let (half, k) = (k.rem_euclid(32) / 16, k.rem_euclid(16) as usize);
        SINE[k.min(16 - k)] * (1 - 2 * half)
    };
    [sine(k + 8), sine(k)]
}
