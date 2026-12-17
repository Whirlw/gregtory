use super::{Feature, CLIFF, HILL, NATURALS};
use crate::open::Pos;
use serde::Deserialize;

// The template lies over -32..32, four whole blocks, with the start in the middle.
pub const NEAR: i64 = -32;
pub const SIDE: i64 = 64;

// The start map as it was when version 1 of the generator was fixed. It is a copy on
// purpose: `public/start.json` may go on changing, worlds made from this one may not.
pub struct Template {
    floors: Vec<u8>,
    // Layers of rock, and whether they are sandstone.
    rocks: Vec<(u8, bool)>,
    pub spots: Vec<Feature>,
}
#[derive(Deserialize)]
struct File {
    floor: Vec<String>,
    relief: Vec<String>,
    spots: Vec<(i32, i32, String)>,
}
impl Template {
    pub fn start() -> Self {
        let file: File = serde_json::from_str(include_str!("start-1.json")).unwrap();
        let floor = |c| b";.#:~".iter().position(|&f| f == c).unwrap() as u8;
        let rock = |c: u8| match c {
            b'.' => (0, false),
            b'a' | b'b' => (c - b'a' + 1, true),
            _ => (c - b'0', false),
        };
        let spot = |(x, y, id): (i32, i32, String)| Feature {
            origin: Pos::new(x + NEAR as i32, y + NEAR as i32, 0),
            kind: NATURALS.iter().position(|n| n.id == id).unwrap() as u8,
        };
        Self {
            floors: file
                .floor
                .iter()
                .flat_map(|r| r.bytes())
                .map(floor)
                .collect(),
            rocks: file
                .relief
                .iter()
                .flat_map(|r| r.bytes())
                .map(rock)
                .collect(),
            spots: file.spots.into_iter().map(spot).collect(),
        }
    }
    // Floor, layers of rock and the kind of that rock.
    pub fn at(&self, x: i64, y: i64) -> (u8, u8, u8) {
        let i = ((x - NEAR) + SIDE * (y - NEAR)) as usize;
        let (top, sand) = self.rocks[i];
        (self.floors[i], top, if sand { HILL } else { CLIFF })
    }
    // The floor of the cell on the edge nearest to one outside.
    pub fn edge(&self, x: i64, y: i64) -> u8 {
        let [x, y] = [x, y].map(|v| v.clamp(NEAR, NEAR + SIDE - 1));
        self.at(x, y).0
    }
}
// How far a cell is outside the template as the crow flies, << 8, 0 in it. Beyond 1000 cells,
// where the squares would in the end overflow, it is the longer of the two ways.
pub fn outside(x: i64, y: i64) -> i64 {
    let [x, y] = [x, y].map(|v| (NEAR - v).max(v - (NEAR + SIDE - 1)).max(0));
    if x.max(y) > 1000 {
        return x.max(y) << 8;
    }
    ((x * x + y * y) << 16).isqrt()
}
