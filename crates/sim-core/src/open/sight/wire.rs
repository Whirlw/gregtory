// The bytes of docs/architecture/open-world-view.md. All of it little-endian.
use super::super::{Block, Id, Pos, Tube, BLOCK};
use super::ground::Soil;
use serde_json::{json, Value};

const PACKET: u32 = 0x31505647;
// How far the floors and the rock of a block reach past it.
pub const FLOOR_RIM: i32 = 3;
pub const ROCK_RIM: i32 = 1;

pub enum Kind {
    Json = 1,
    Block = 2,
    Tile = 3,
    Flows = 4,
}
pub struct Part {
    pub kind: Kind,
    pub gen: u32,
    pub req: u32,
    pub bytes: Vec<u8>,
}
fn pad(out: &mut Vec<u8>) {
    out.resize(out.len().next_multiple_of(4), 0)
}
fn put(out: &mut Vec<u8>, n: u32) {
    out.extend(n.to_le_bytes())
}
fn short(out: &mut Vec<u8>, n: u32) {
    out.extend((n as u16).to_le_bytes())
}
fn set(out: &mut [u8], at: usize, n: u32) {
    out[at..at + 4].copy_from_slice(&n.to_le_bytes())
}
pub fn packet(session: u32, parts: Vec<Part>) -> Vec<u8> {
    let size = parts.iter().map(|p| 20 + p.bytes.len()).sum::<usize>();
    let mut out = Vec::with_capacity(16 + size);
    for n in [PACKET, session, 0, parts.len() as u32] {
        put(&mut out, n)
    }
    for p in parts {
        for n in [p.kind as u32, p.bytes.len() as u32, p.gen, p.req] {
            put(&mut out, n)
        }
        out.extend(p.bytes);
        pad(&mut out)
    }
    let size = out.len() as u32;
    set(&mut out, 8, size);
    out
}

// A machine the way it is shown.
pub struct Row {
    pub id: Id,
    pub at: Pos,
    pub kind: u16,
    pub rot: u8,
    pub mask: u8,
    pub flags: u8,
    // Cell within the footprint, side, and one more than the hatch and the resource.
    pub faces: Vec<([u8; 4], [u16; 2])>,
}
impl Row {
    pub fn json(&self) -> Value {
        let Pos { x, y, z } = self.at;
        let faces = self
            .faces
            .iter()
            .map(|([a, b, c, f], [h, r])| json!([a, b, c, f, h, r]));
        let faces: Vec<Value> = faces.collect();
        json!([self.id, x, y, z, self.kind, self.rot, self.mask, self.flags, faces])
    }
}

pub fn block(b: Block, rev: u32, soil: &Soil, rows: &[Row], pipes: &[(Pos, Tube)]) -> Vec<u8> {
    let mut out = vec![0; 64];
    set(&mut out, 0, b.x as u32);
    set(&mut out, 4, b.y as u32);
    set(&mut out, 8, rev);
    set(&mut out, 12, 64);
    out.extend(&soil.floors);
    pad(&mut out);
    if soil.kinds.iter().any(|&k| k != 0) {
        let at = out.len() as u32;
        set(&mut out, 16, at);
        out.extend(&soil.kinds);
        out.extend(&soil.tops);
        pad(&mut out)
    }
    let start = |out: &mut Vec<u8>, at: usize, len: usize| {
        pad(out);
        let here = out.len() as u32;
        set(out, at, here);
        set(out, at + 4, len as u32)
    };
    start(&mut out, 20, soil.odd.len());
    for &(i, z, what) in &soil.odd {
        short(&mut out, i as u32);
        out.extend([z, what])
    }
    start(&mut out, 28, soil.spots.len());
    for &(at, kind, bare) in &soil.spots {
        put(&mut out, at.x as u32);
        put(&mut out, at.y as u32);
        short(&mut out, at.z);
        short(&mut out, kind as u32);
        out.extend([bare as u8, 0, 0, 0])
    }
    start(&mut out, 36, rows.len());
    for r in rows {
        put(&mut out, r.id.0 as u32);
        put(&mut out, (r.id.0 >> 32) as u32);
        put(&mut out, r.at.x as u32);
        put(&mut out, r.at.y as u32);
        short(&mut out, r.at.z);
        short(&mut out, r.kind as u32);
        out.extend([r.rot, r.mask, r.flags, r.faces.len() as u8]);
        for (cell, what) in &r.faces {
            out.extend(cell);
            what.iter().for_each(|&n| short(&mut out, n as u32))
        }
    }
    start(&mut out, 44, pipes.len());
    for (at, t) in pipes {
        let [x, y] = at.local();
        short(&mut out, x + BLOCK as u32 * y);
        short(&mut out, at.z);
        short(&mut out, t.kind as u32);
        out.extend([t.links, 0])
    }
    out
}
pub fn tile([level, x, y]: [i32; 3], rev: u32, samples: Vec<u8>) -> Vec<u8> {
    let mut out = Vec::with_capacity(16 + samples.len());
    for n in [x as u32, y as u32, rev, level as u32] {
        put(&mut out, n)
    }
    out.extend(samples);
    out
}
pub fn flows(list: &[(Pos, u32)], cut: bool) -> Vec<u8> {
    let mut out = Vec::with_capacity(8 + 16 * list.len());
    put(&mut out, list.len() as u32);
    put(&mut out, cut as u32);
    for (at, code) in list {
        for n in [at.x as u32, at.y as u32, at.z, *code] {
            put(&mut out, n)
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    // The bytes listed in the document.
    fn written() -> Vec<u8> {
        let text = include_str!("../../../../../docs/architecture/open-world-view.md");
        let list = text.split("```text").nth(1).unwrap();
        let list = list.split("```").next().unwrap();
        let mut out = vec![];
        for line in list.lines().filter(|l| !l.trim().is_empty()) {
            let (at, rest) = line.split_once(' ').unwrap();
            assert_eq!(usize::from_str_radix(at, 16), Ok(out.len()), "{line}");
            let words = rest.split(';').next().unwrap();
            let mut words = words.split_whitespace().peekable();
            while let Some(w) = words.next() {
                let byte = u8::from_str_radix(w, 16).unwrap();
                let mut n = 1;
                if words.next_if_eq(&"×").is_some() {
                    n = words.next().unwrap().parse().unwrap()
                }
                out.extend(std::iter::repeat_n(byte, n))
            }
        }
        out
    }

    #[test]
    fn the_example_in_the_document() {
        let at = |x, y, z| Pos { x, y, z };
        let mut soil = Soil {
            floors: vec![1; 38 * 38],
            kinds: vec![0; 34 * 34],
            tops: vec![0; 34 * 34],
            odd: vec![(244, 1, 0)],
            spots: vec![(at(-22, 10, 0), 0, true)],
        };
        (soil.kinds[244], soil.tops[244]) = (2, 2);
        let miner = Row {
            id: Id(4294967301),
            at: at(-1, -1, 0),
            kind: 2,
            rot: 0,
            mask: 0,
            flags: 1,
            faces: vec![([0, 2, 0, 1], [2, 0])],
        };
        let tube = Tube {
            kind: 1,
            links: 5,
            credit: 0,
        };
        let pipes = [(at(-4, 3, 0), tube)];
        let part = |kind, req, bytes| Part {
            kind,
            gen: 3,
            req,
            bytes,
        };
        let b = Block { x: -1, y: 0 };
        let flow = [(at(-4, 3, 0), 0x2044)];
        let made = packet(
            7,
            vec![
                part(Kind::Block, 41, block(b, 12, &soil, &[miner], &pipes)),
                part(Kind::Flows, 0, flows(&flow, false)),
            ],
        );
        let want = written();
        assert_eq!(want.len(), 3952);
        let off = made.iter().zip(&want).position(|(a, b)| a != b);
        assert_eq!((off, made.len()), (None, want.len()));
    }
}
