use serde::{Deserialize, Deserializer, Serialize, Serializer};
use std::cmp::Ordering;

// Horizontal side of a block, in cells. Written into every world's format.
pub const BLOCK: i32 = 32;
// Faces are numbered as in `factory::FACES`: east, south, west, north, up, down.
pub const OPP: [u8; 6] = [2, 3, 0, 1, 5, 4];

// A cell of the world. East is +x, south is +y, up is +z.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct Pos {
    pub x: i32,
    pub y: i32,
    pub z: u32,
}
// Cells are ordered by layer, then south, then east: the order every rule walks them in.
impl Ord for Pos {
    fn cmp(&self, o: &Self) -> Ordering {
        (self.z, self.y, self.x).cmp(&(o.z, o.y, o.x))
    }
}
impl PartialOrd for Pos {
    fn partial_cmp(&self, o: &Self) -> Option<Ordering> {
        Some(self.cmp(o))
    }
}
impl Pos {
    pub const fn new(x: i32, y: i32, z: u32) -> Self {
        Self { x, y, z }
    }
    pub fn block(self) -> Block {
        Block {
            x: self.x.div_euclid(BLOCK),
            y: self.y.div_euclid(BLOCK),
        }
    }
    // Column within its block, each 0..BLOCK.
    pub fn local(self) -> [u32; 2] {
        [self.x, self.y].map(|v| v.rem_euclid(BLOCK) as u32)
    }
    // Moved by an offset. None where the result has no coordinates; whether the layer is
    // below the top of the world is for the caller to check.
    pub fn shift(self, [dx, dy, dz]: [i64; 3]) -> Option<Self> {
        Some(Self {
            x: i32::try_from(self.x as i64 + dx).ok()?,
            y: i32::try_from(self.y as i64 + dy).ok()?,
            z: u32::try_from(self.z as i64 + dz).ok()?,
        })
    }
    pub fn step(self, face: u8) -> Option<Self> {
        self.shift(match face {
            0 => [1, 0, 0],
            1 => [0, 1, 0],
            2 => [-1, 0, 0],
            3 => [0, -1, 0],
            4 => [0, 0, 1],
            5 => [0, 0, -1],
            _ => return None,
        })
    }
}

// A BLOCK by BLOCK column of the world, ordered south first like cells.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct Block {
    pub x: i32,
    pub y: i32,
}
impl Ord for Block {
    fn cmp(&self, o: &Self) -> Ordering {
        (self.y, self.x).cmp(&(o.y, o.x))
    }
}
impl PartialOrd for Block {
    fn partial_cmp(&self, o: &Self) -> Option<Ordering> {
        Some(self.cmp(o))
    }
}

// The identity of an entity or a logistics domain, handed out once per world and never
// again. Zero is nobody. JSON carries it as a decimal string, since JS numbers lose
// precision past 2^53.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Id(pub u64);
impl Serialize for Id {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.collect_str(&self.0)
    }
}
impl<'de> Deserialize<'de> for Id {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let s = <std::borrow::Cow<'de, str>>::deserialize(d)?;
        // One spelling per id, or two keys could name the same record.
        let n = s.parse().map_err(serde::de::Error::custom)?;
        if u64::to_string(&n) != s {
            return Err(serde::de::Error::custom("id"));
        }
        Ok(Self(n))
    }
}

// One face of a cell a machine covers, the key sources and destinations are ordered by.
// A cell has one owner, so the id never decides the order; it tells a machine built where
// another stood from the one before it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
pub struct Port {
    pub pos: Pos,
    pub face: u8,
    pub id: Id,
}
