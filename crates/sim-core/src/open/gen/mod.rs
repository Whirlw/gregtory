// The natural world nobody has touched yet: a pure function of what a world is generated
// from and of where one looks. docs/architecture/open-world-terrain.md has the algorithm
// and the rule for changing it: a version, once worlds may exist from it, stays as it is.
mod rand;
mod template;
mod v1;

use super::{Block, Content, Found, Generator, Ground, Pos, Terrain, BLOCK};
use crate::{offsets, Size};
use serde_json::{json, Value};
use std::{cell::RefCell, collections::BTreeSet as Set};
use v1::Cells;

// What a world made here carries in its record.
pub const GENERATOR: &str = "wild";
pub const GENERATOR_VERSION: u32 = 1;
// Longest side of an area generated in one go.
pub const AREA: u32 = 256;

// Every floor and every natural thing there is, in byte order of their ids. The sizes are
// part of the version: a pack that gives a thing another one cannot use this generator.
pub const FLOORS: [&str; 5] = [
    "base:floor_dirt",
    "base:floor_grass",
    "base:floor_rock",
    "base:floor_sand",
    "base:floor_water",
];
const DIRT: u8 = 0;
const GRASS: u8 = 1;
const STONE: u8 = 2;
const SAND: u8 = 3;
const WATER: u8 = 4;

pub struct Natural {
    pub id: &'static str,
    pub size: Size,
    // One cell of a mountain, gathered once.
    pub rock: bool,
}
const fn thing(id: &'static str, size: Size) -> Natural {
    Natural {
        id,
        size,
        rock: false,
    }
}
const fn rock(id: &'static str) -> Natural {
    Natural {
        id,
        size: [1; 3],
        rock: true,
    }
}
pub const NATURALS: [Natural; 13] = [
    thing("base:claypit", [2, 2, 1]),
    rock("base:cliff"),
    thing("base:coal_seam", [2, 2, 1]),
    thing("base:copper", [2, 2, 1]),
    thing("base:fir", [2, 2, 5]),
    thing("base:gravel", [3, 2, 1]),
    rock("base:hill"),
    thing("base:iron", [2, 2, 1]),
    thing("base:rock", [2, 2, 1]),
    thing("base:rubber_tree", [3, 3, 5]),
    thing("base:sulfur_rock", [2, 2, 1]),
    thing("base:tin", [2, 2, 1]),
    thing("base:tree", [3, 3, 5]),
];
const CLAYPIT: u8 = 0;
const CLIFF: u8 = 1;
const COAL: u8 = 2;
const COPPER: u8 = 3;
const FIR: u8 = 4;
const GRAVEL: u8 = 5;
const HILL: u8 = 6;
const IRON: u8 = 7;
const ROCK: u8 = 8;
const RUBBER: u8 = 9;
const SULFUR: u8 = 10;
const TIN: u8 = 11;
const TREE: u8 = 12;

// One natural thing. Within a world its kind and origin are its whole identity: the same
// version generates it again wherever it is asked from. Ordered as records list them.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Feature {
    // The cell of it furthest north, west and down.
    pub origin: Pos,
    // Into `NATURALS`.
    pub kind: u8,
}
impl Feature {
    pub fn natural(&self) -> &'static Natural {
        &NATURALS[self.kind as usize]
    }
    pub fn id(&self) -> &'static str {
        self.natural().id
    }
    // The cells it keeps free of anything built, in the order of `Pos`.
    pub fn cells(&self) -> impl Iterator<Item = Pos> + '_ {
        // Nothing is generated that would reach past the coordinates.
        offsets(self.natural().size).map(|o| self.origin.shift(o.map(i64::from)).unwrap())
    }
    // The blocks it stands on. A change to it is recorded in the block of its origin, and
    // shows in all of these.
    pub fn blocks(&self) -> Vec<Block> {
        let all: Set<Block> = self.cells().map(Pos::block).collect();
        all.into_iter().collect()
    }
}

// One world's generator. Cheap to keep, and it remembers nothing between calls.
pub struct Wild {
    streams: v1::Streams,
    template: template::Template,
}
impl Wild {
    // What a new world is to be generated from.
    pub fn describe(seed: u64) -> Generator {
        Generator::new(GENERATOR, GENERATOR_VERSION, seed, Self::params()).unwrap()
    }
    // All there is to choose: the only template, by name and version.
    pub fn params() -> Value {
        json!({"template":{"id":"start","version":1}})
    }
    // From what a world's record says. Anything this build would generate differently, or
    // does not know, is refused: another land under an old factory is worse than none.
    pub fn new(id: &str, version: u32, seed: u64, params: &Value) -> Result<Self, &'static str> {
        if id != GENERATOR {
            return Err("generator");
        }
        if version != GENERATOR_VERSION {
            return Err("version");
        }
        if *params != Self::params() {
            return Err("params");
        }
        let params = super::hash(super::content::canonical(params).as_bytes());
        Ok(Self {
            streams: v1::Streams::new(rand::Stream::root(id, version, &params, seed)),
            template: template::Template::start(),
        })
    }
    // None where the block has no coordinates.
    pub fn block(&self, b: Block) -> Option<Land> {
        let [x, y] = [b.x, b.y].map(|v| i32::try_from(v as i64 * BLOCK as i64));
        self.area(x.ok()?, y.ok()?, BLOCK as u32, BLOCK as u32)
    }
    // The same cells whatever rectangle they are asked for in. None where it is empty, longer
    // than AREA on a side or reaches past the coordinates.
    pub fn area(&self, x: i32, y: i32, w: u32, h: u32) -> Option<Land> {
        if ![w, h].iter().all(|n| (1..=AREA).contains(n)) {
            return None;
        }
        x.checked_add(w as i32 - 1)?;
        y.checked_add(h as i32 - 1)?;
        let [from, size] = [[x as i64, y as i64], [w as i64, h as i64]];
        Some(v1::land(&self.streams, &self.template, from, size))
    }
    // The same land as `area` gives, in next to no time for whoever looks at few cells of it.
    pub fn rough<'a>(
        &'a self,
        x: i32,
        y: i32,
        side: u32,
        palette: &'a Palette,
    ) -> Option<Rough<'a>> {
        if !(1..=AREA).contains(&side) {
            return None;
        }
        x.checked_add(side as i32 - 1)?;
        y.checked_add(side as i32 - 1)?;
        let (from, size) = ([x as i64, y as i64], [side as i64; 2]);
        let (cells, spots) = v1::Sparse::new(&self.streams, &self.template, from, size);
        let mut over = vec![0; ((side + 2 * RING) * (side + 2 * RING)) as usize];
        let window = Window { from, side };
        for (n, s) in (1..).zip(&spots) {
            for c in s.cells().take_while(|c| c.z == 0) {
                if let Some(i) = window.index(c, RING) {
                    over[i] = n
                }
            }
        }
        Some(Rough {
            cells: RefCell::new(cells),
            window,
            over,
            spots,
            palette,
        })
    }
}

// How far around its square a `Rough` can be asked. Nothing that stands in the square and
// is hidden by what lies next to it reaches further.
const RING: u32 = 4;
struct Window {
    from: [i64; 2],
    side: u32,
}
impl Window {
    fn index(&self, at: Pos, ring: u32) -> Option<usize> {
        let [x, y] = [at.x as i64 - self.from[0], at.y as i64 - self.from[1]];
        let (r, side) = (ring as i64, (self.side + 2 * ring) as i64);
        let [x, y] = [x + r, y + r];
        ((0..side).contains(&x) && (0..side).contains(&y)).then(|| (x + side * y) as usize)
    }
}
// A square of untouched ground worked out cell by cell as it is asked about.
pub struct Rough<'a> {
    cells: RefCell<v1::Sparse<'a>>,
    window: Window,
    // One more than the number of the spot over the cell, 0 for none, the ring included.
    over: Vec<u16>,
    spots: Vec<Feature>,
    palette: &'a Palette,
}
impl Rough<'_> {
    fn top(&self, at: Pos) -> (u32, u8) {
        let cell = self.cells.borrow_mut().get(at.x as i64, at.y as i64);
        cell.map_or((0, 0), |c| (c.top as u32, c.rock))
    }
    fn feature(&self, at: Pos) -> Option<Feature> {
        let over = self.over[self.window.index(at, RING)?];
        let spot = over.checked_sub(1).map(|n| self.spots[n as usize]);
        if let Some(s) = spot.filter(|s| at.z < s.natural().size[2]) {
            return Some(s);
        }
        let (top, kind) = self.top(at);
        (at.z < top).then_some(Feature { origin: at, kind })
    }
    // The floor of the bottom layer, whatever stands on it.
    fn under(&self, at: Pos) -> Ground {
        if at.z > 0 {
            return Ground::Air;
        }
        let floor = self.cells.borrow_mut().floor(at.x as i64, at.y as i64);
        Ground::Floor(self.palette.floors[floor as usize])
    }
    // Everything but rock that has a cell in the square, in order: its kind by
    // `Content::spot` and its origin.
    pub fn spots(&self) -> Vec<(u16, Pos)> {
        let inside = |s: &&Feature| s.cells().any(|c| self.window.index(c, 0).is_some());
        let all = self.spots.iter().filter(inside);
        all.map(|s| (self.palette.naturals[s.kind as usize], s.origin))
            .collect()
    }
}
// Where it does not reach, nothing is loaded.
impl Terrain for Rough<'_> {
    fn at(&self, at: Pos) -> Ground {
        match self.window.index(at, RING) {
            None => Ground::Unloaded,
            Some(_) if self.feature(at).is_some() => Ground::Blocked,
            Some(_) => self.under(at),
        }
    }
    fn found(&self, at: Pos) -> Option<Found> {
        let f = self.feature(at)?;
        Some(Found {
            kind: self.palette.naturals[f.kind as usize],
            origin: f.origin,
            under: self.under(at),
        })
    }
    fn roof(&self, at: Pos, height: u32) -> u32 {
        let roof = self.window.index(at, RING).map_or(0, |i| {
            let over = self.over[i].checked_sub(1);
            let spot = over.map_or(0, |n| self.spots[n as usize].natural().size[2]);
            spot.max(self.top(at).0)
        });
        roof.min(height)
    }
}

// What the packs a world runs on call the floors and natural things made here.
pub struct Palette {
    floors: [u16; FLOORS.len()],
    naturals: [u16; NATURALS.len()],
}
impl Palette {
    // None where the packs lack one of them, or give a natural thing another size.
    pub fn of(content: &Content) -> Option<Self> {
        let mut all = Self {
            floors: [0; FLOORS.len()],
            naturals: [0; NATURALS.len()],
        };
        for (to, id) in all.floors.iter_mut().zip(FLOORS) {
            *to = content.floor(id)?
        }
        for (to, n) in all.naturals.iter_mut().zip(&NATURALS) {
            *to = content.spot(n.id)?;
            if content.spot_size(*to) != n.size || content.rock(*to) != n.rock {
                return None;
            }
        }
        Some(all)
    }
}

// A rectangle of untouched ground with everything that stands on it, whole things even where
// only a part of them lies inside.
#[derive(Clone, PartialEq, Eq)]
pub struct Land {
    from: Pos,
    size: [u32; 2],
    // By cell, east first, then south.
    floors: Vec<u8>,
    // Layers of rock from the ground up, and the kind of rock.
    tops: Vec<(u8, u8)>,
    // One more than the number of the spot over the cell, 0 for none.
    over: Vec<u16>,
    // Everything but rock, in order.
    spots: Vec<Feature>,
}
impl Land {
    fn index(&self, at: Pos) -> Option<usize> {
        let [x, y] = [
            at.x as i64 - self.from.x as i64,
            at.y as i64 - self.from.y as i64,
        ];
        let [w, h] = self.size.map(i64::from);
        ((0..w).contains(&x) && (0..h).contains(&y)).then(|| (x + w * y) as usize)
    }
    // Into `FLOORS`. None outside the rectangle; the layer does not matter.
    pub fn floor(&self, at: Pos) -> Option<u8> {
        Some(self.floors[self.index(at)?])
    }
    // Into `NATURALS`, and how many layers high the rock stands here. An ore at the foot of
    // the column takes the place of its lowest rocks.
    pub fn rock(&self, at: Pos) -> Option<(u8, u32)> {
        let (top, kind) = self.tops[self.index(at)?];
        (top > 0).then_some((kind, top as u32))
    }
    // What stands in a cell. None where nothing does, and outside the rectangle too.
    pub fn feature(&self, at: Pos) -> Option<Feature> {
        let i = self.index(at)?;
        let spot = self.over[i].checked_sub(1).map(|n| self.spots[n as usize]);
        if let Some(s) = spot.filter(|s| at.z < s.natural().size[2]) {
            return Some(s);
        }
        let (top, kind) = self.tops[i];
        (at.z < top as u32).then_some(Feature { origin: at, kind })
    }
    // Everything but rock that has at least one cell in here, in order.
    pub fn spots(&self) -> &[Feature] {
        &self.spots
    }
    // How many layers up from the ground something stands here.
    pub fn roof(&self, at: Pos) -> u32 {
        self.index(at).map_or(0, |i| {
            let spot = self.over[i].checked_sub(1);
            let spot = spot.map_or(0, |n| self.spots[n as usize].natural().size[2]);
            spot.max(self.tops[i].0 as u32)
        })
    }
    // The blocks whose records say what became of the things in here: those the rectangle
    // lies on, and those where a spot reaching in has its origin. For a single block that is
    // itself and at most its neighbours to the north, west and north-west.
    pub fn origins(&self) -> Vec<Block> {
        let last = Pos::new(
            self.from.x + (self.size[0] - 1) as i32,
            self.from.y + (self.size[1] - 1) as i32,
            0,
        );
        let (a, b) = (self.from.block(), last.block());
        let mut all: Set<Block> = (a.y..=b.y)
            .flat_map(|y| (a.x..=b.x).map(move |x| Block { x, y }))
            .collect();
        all.extend(self.spots.iter().map(|s| s.origin.block()));
        all.into_iter().collect()
    }
    // What untouched ground offers to something built on it, as `Terrain::at` puts it.
    pub fn ground(&self, at: Pos, palette: &Palette) -> Ground {
        match self.index(at) {
            None => Ground::Unloaded,
            Some(_) if self.feature(at).is_some() => Ground::Blocked,
            Some(i) => self.under(i, at, palette),
        }
    }
    // What stands there, as `Terrain::found` puts it.
    pub fn found(&self, at: Pos, palette: &Palette) -> Option<Found> {
        let f = self.feature(at)?;
        Some(Found {
            kind: palette.naturals[f.kind as usize],
            origin: f.origin,
            under: self.under(self.index(at)?, at, palette),
        })
    }
    fn under(&self, i: usize, at: Pos, palette: &Palette) -> Ground {
        if at.z > 0 {
            return Ground::Air;
        }
        Ground::Floor(palette.floors[self.floors[i] as usize])
    }
    // One spelling of all of it: floors, then layers of rock, then kinds of rock, a byte a
    // cell; then the spots, each as a byte for its kind and x, y and z in four bytes,
    // low byte first.
    pub fn bytes(&self) -> Vec<u8> {
        let mut out = self.floors.clone();
        out.extend(self.tops.iter().map(|t| t.0));
        out.extend(self.tops.iter().map(|t| t.1));
        for s in &self.spots {
            out.push(s.kind);
            out.extend(s.origin.x.to_le_bytes());
            out.extend(s.origin.y.to_le_bytes());
            out.extend(s.origin.z.to_le_bytes());
        }
        out
    }

    fn new([x, y]: [i64; 2], size: [i64; 2]) -> Self {
        let cells = (size[0] * size[1]) as usize;
        Self {
            from: Pos::new(x as i32, y as i32, 0),
            size: size.map(|n| n as u32),
            floors: Vec::with_capacity(cells),
            tops: Vec::with_capacity(cells),
            over: vec![0; cells],
            spots: vec![],
        }
    }
    fn lay(&mut self, floor: u8, top: u8, kind: u8) {
        self.floors.push(floor);
        self.tops.push((top, if top > 0 { kind } else { 0 }));
    }
    fn stand(&mut self, spot: Feature) {
        let n = self.spots.len() as u16 + 1;
        let cells = offsets(spot.natural().size).take_while(|o| o[2] == 0);
        let mut inside = false;
        for o in cells {
            if let Some(i) = spot
                .origin
                .shift(o.map(i64::from))
                .and_then(|c| self.index(c))
            {
                self.over[i] = n;
                inside = true
            }
        }
        if inside {
            self.spots.push(spot)
        }
    }
}
