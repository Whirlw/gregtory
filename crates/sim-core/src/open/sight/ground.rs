// What a block and a summary of a region show of the ground.
use super::super::{land::Now, Block, Found, Ground, Owner, Plot, Pos, Sim, Terrain, BLOCK};
use super::wire::{FLOOR_RIM, ROCK_RIM};
use crate::offsets;
use std::collections::{BTreeMap as Map, BTreeSet as Set};

// No floor: past the coordinates or the edge of the land, or no floor rule holds.
pub const NONE: u8 = 255;
// In the way of what lies next to it, and nothing to be seen: a spot that is buried, or the
// end of the world.
const SOLID: u8 = 255;

// The ground has not been loaded.
pub struct Unloaded;

// The ground around one block at hand, and everything else further away.
pub struct Near<'a, T: ?Sized> {
    plot: Option<Plot>,
    far: &'a T,
}
impl<'a, T: Terrain + ?Sized> Near<'a, T> {
    pub fn new(far: &'a T, b: Block) -> Self {
        let plot = far.plot(b);
        Self { plot, far }
    }
}
impl<T: Terrain + ?Sized> Terrain for Near<'_, T> {
    fn at(&self, at: Pos) -> Ground {
        match self.plot.as_ref().map(|p| p.at(at)) {
            None | Some(Ground::Unloaded) => self.far.at(at),
            Some(ground) => ground,
        }
    }
    fn found(&self, at: Pos) -> Option<Found> {
        match &self.plot {
            Some(p) if p.at(at) != Ground::Unloaded => p.found(at),
            _ => self.far.found(at),
        }
    }
    fn roof(&self, at: Pos, height: u32) -> u32 {
        match &self.plot {
            Some(p) if p.at(at) != Ground::Unloaded => p.roof(at, height),
            _ => self.far.roof(at, height),
        }
    }
}

// Which spots can be seen, each worked out once. It is the rule gathering goes by: what is
// not hidden from the player's hand is not hidden from the eye.
struct Shown<'a, T: Terrain> {
    sim: &'a Sim,
    land: &'a Now<'a, T>,
    known: Map<(Pos, u16), bool>,
}
impl<T: Terrain> Shown<'_, T> {
    fn ask(&mut self, kind: u16, origin: Pos) -> Result<bool, Unloaded> {
        if let Some(&bare) = self.known.get(&(origin, kind)) {
            return Ok(bare);
        }
        let mut unknown = Set::new();
        let bare = self.sim.bare(self.land, kind, origin, &mut unknown);
        if !bare && !unknown.is_empty() {
            return Err(Unloaded);
        }
        self.known.insert((origin, kind), bare);
        Ok(bare)
    }
}

// The cell `x`, `y` from the north-west corner of a block. None where there is no such place.
fn cell(b: Block, x: i32, y: i32) -> Option<Pos> {
    let at = |b: i32, v: i32| i32::try_from(b as i64 * BLOCK as i64 + v as i64).ok();
    Some(Pos::new(at(b.x, x)?, at(b.y, y)?, 0))
}
fn layers(at: Pos, n: u32) -> impl DoubleEndedIterator<Item = Pos> {
    (0..n).map(move |z| Pos { z, ..at })
}

pub struct Soil {
    pub floors: Vec<u8>,
    // One more than the kind of rock, and how many layers from the bottom up.
    pub kinds: Vec<u8>,
    pub tops: Vec<u8>,
    // Where these two are wrong: index, layer and what is there.
    pub odd: Vec<(u16, u8, u8)>,
    pub spots: Vec<(Pos, u16, bool)>,
}
impl Soil {
    pub fn of<T: Terrain + ?Sized>(sim: &Sim, terrain: &T, b: Block) -> Result<Self, Unloaded> {
        let (c, height) = (&sim.state.content, sim.state.world().height);
        let near = Near::new(terrain, b);
        let land = Now(&near, sim.state.land());
        let mut shown = Shown {
            sim,
            land: &land,
            known: Map::new(),
        };
        let ring = |v: i32| (-ROCK_RIM..BLOCK + ROCK_RIM).contains(&v);
        let wide = (BLOCK + 2 * ROCK_RIM) as usize;
        let mut soil = Self {
            floors: vec![],
            kinds: vec![0; wide * wide],
            tops: vec![0; wide * wide],
            odd: vec![],
            spots: vec![],
        };
        // Cells there is no going to, which hide what lies next to them.
        let mut beyond = vec![];
        let mut highest = 1;
        for y in -FLOOR_RIM..BLOCK + FLOOR_RIM {
            for x in -FLOOR_RIM..BLOCK + FLOOR_RIM {
                let i = (x + ROCK_RIM) + wide as i32 * (y + ROCK_RIM);
                let at = cell(b, x, y);
                let edge = at.is_none_or(|at| land.at(at) == Ground::Edge);
                if edge && ring(x) && ring(y) {
                    beyond.push(i as u16)
                }
                let Some(at) = at.filter(|_| !edge) else {
                    soil.floors.push(NONE);
                    continue;
                };
                let floor = land.floor(at).map_err(|_| Unloaded)?;
                soil.floors.push(floor.map_or(NONE, |f| f as u8));
                let roof = land.roof(at, height);
                if roof == 0 || !ring(x) || !ring(y) {
                    continue;
                }
                let i = i as usize;
                // The column as it was before anything was taken from it.
                let was = layers(at, roof).filter_map(|at| Some((at.z, near.found(at)?.kind)));
                if let Some((z, kind)) = was.filter(|w| c.rock(w.1)).last() {
                    soil.kinds[i] = kind as u8 + 1;
                    soil.tops[i] = (z + 1).min(255) as u8;
                    highest = highest.max(soil.tops[i])
                }
                for at in layers(at, roof.min(255)) {
                    let what = match (land.at(at), land.found(at)) {
                        (Ground::Blocked, None) => SOLID,
                        (Ground::Blocked, Some(f)) if c.rock(f.kind) => f.kind as u8 + 1,
                        (Ground::Blocked, Some(f)) => {
                            let bare = shown.ask(f.kind, f.origin)?;
                            let own = |v: i32| (0..BLOCK).contains(&v);
                            if own(x) && own(y) {
                                soil.spots.push((f.origin, f.kind, bare))
                            }
                            if bare {
                                0
                            } else {
                                SOLID
                            }
                        }
                        _ => 0,
                    };
                    let said = if at.z < soil.tops[i] as u32 {
                        soil.kinds[i]
                    } else {
                        0
                    };
                    if what != said {
                        soil.odd.push((i as u16, at.z as u8, what))
                    }
                }
            }
        }
        for i in beyond {
            soil.odd.extend((0..highest).map(|z| (i, z, SOLID)))
        }
        soil.odd.sort_unstable();
        soil.spots.sort_unstable();
        soil.spots.dedup();
        Ok(soil)
    }
}

// Samples on one side of a summary, and blocks on one side of the piece of it that is
// worked out in one go when nothing there has ever been touched.
pub const SIDE: usize = 64;
const PIECE: i32 = 2;
// What can stand on top, the most important last.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Rank {
    Spot,
    Pipe,
    Machine,
}
// What stands on top of one column: how important it is, its highest cell there, the layer
// it stands in, and what it is called.
type Top = (Rank, u32, u32, u8);

// A summary being made, a piece at a time.
pub struct Survey {
    level: u32,
    corner: [i64; 2],
    // Blocks done.
    done: usize,
    pub samples: Vec<u8>,
}
impl Survey {
    pub fn new([level, x, y]: [i32; 3]) -> Self {
        let blocks = (PIECE as i64) << level;
        Self {
            level: level as u32,
            corner: [x as i64 * blocks, y as i64 * blocks],
            done: 0,
            samples: vec![0; 4 * SIDE * SIDE],
        }
    }
    // Do a part of it that takes a bounded time. Returns whether that was the last.
    pub fn step<T: Terrain + ?Sized>(&mut self, sim: &Sim, terrain: &T) -> Result<bool, Unloaded> {
        let pieces = 1 << self.level;
        let (piece, part) = (self.done / 4, self.done % 4);
        let [x, y] = [piece % pieces, piece / pieces].map(|v| v as i64 * PIECE as i64);
        let at = |v: i64| i32::try_from(v * BLOCK as i64).map(|_| v as i32);
        let first = match (at(self.corner[0] + x), at(self.corner[1] + y)) {
            (Ok(x), Ok(y)) => Block { x, y },
            // Nothing is there. All summaries end where the coordinates do.
            _ => {
                self.samples.fill(0);
                self.samples.iter_mut().step_by(4).for_each(|s| *s = NONE);
                return Ok(true);
            }
        };
        if part == 0 && self.untouched(sim, terrain, first)? {
            self.done += 4
        } else {
            let b = Block {
                x: first.x + part as i32 % PIECE,
                y: first.y + part as i32 / PIECE,
            };
            self.block(sim, terrain, b)?;
            self.done += 1
        }
        Ok(self.done == 4 * pieces * pieces)
    }
    fn put(&mut self, at: Pos, bytes: [u8; 4], keep: usize) {
        let k = |v: i32, corner: i64| ((v as i64 - corner * BLOCK as i64) >> self.level) as usize;
        let i = 4 * (k(at.x, self.corner[0]) + SIDE * k(at.y, self.corner[1]));
        self.samples[i + keep..i + 4].copy_from_slice(&bytes[keep..])
    }
    // The ground in the north-west cell of a sample speaks for all of it, and of everything
    // else in it the most important.
    fn ground<T: Terrain>(
        &mut self,
        land: &Now<T>,
        at: Pos,
        rock: Option<(u32, u16)>,
    ) -> Result<(), Unloaded> {
        let floor = match land.at(at) {
            Ground::Edge => None,
            _ => land.floor(at).map_err(|_| Unloaded)?,
        };
        let floor = floor.map_or(NONE, |f| f as u8);
        let (z, kind) = rock.map_or((0, 0), |(z, kind)| (z.min(255) as u8, kind as u8 + 1));
        self.put(at, [floor, kind, z, 0], 0);
        Ok(())
    }
    fn tops(&mut self, tops: Map<(i32, i32), Top>) {
        for ((x, y), (_, _, z, what)) in tops {
            let at = Pos::new(x << self.level, y << self.level, 0);
            self.put(at, [0, 0, z.min(255) as u8, what], 2)
        }
    }
    // A piece as it was generated, where nothing is built and nothing was ever taken. Only
    // the cells that count are worked out. Returns whether that could be done.
    fn untouched<T: Terrain + ?Sized>(
        &mut self,
        sim: &Sim,
        terrain: &T,
        first: Block,
    ) -> Result<bool, Unloaded> {
        let state = &sim.state;
        let block = |x: i32, y: i32| Block {
            x: first.x + x,
            y: first.y + y,
        };
        let mut blocks = (0..PIECE).flat_map(|y| (0..PIECE).map(move |x| block(x, y)));
        let built = blocks.any(|b| state.space().built(b));
        if built || state.land().touched(block(-1, -1), block(PIECE, PIECE)) {
            return Ok(false);
        }
        let corner = cell(first, 0, 0).unwrap();
        let side = PIECE * BLOCK;
        let Some(rough) = terrain.rough(corner.x, corner.y, side as u32) else {
            return Ok(false);
        };
        let (c, height) = (&state.content, state.world().height);
        let land = Now(&rough, state.land());
        for y in (0..side).step_by(1 << self.level) {
            for x in (0..side).step_by(1 << self.level) {
                let at = cell(first, x, y).unwrap();
                self.ground(&land, at, rock(sim, &land, at))?
            }
        }
        let mut shown = Shown {
            sim,
            land: &land,
            known: Map::new(),
        };
        let mut tops = Map::new();
        for (kind, origin) in rough.spots() {
            if !shown.ask(kind, origin)? {
                continue;
            }
            let [w, h, d] = c.spot_size(kind);
            let z = (origin.z + d).min(height) - 1;
            for o in offsets([w, h, 1]) {
                let at = origin.shift(o.map(i64::from)).unwrap();
                let inside =
                    |v: i32, from: i32| (0..side as i64).contains(&(v as i64 - from as i64));
                if inside(at.x, corner.x)
                    && inside(at.y, corner.y)
                    && rock(sim, &land, at).is_none_or(|r| r.0 < z)
                {
                    self.top(&mut tops, at, (Rank::Spot, z, origin.z, spot(kind)))
                }
            }
        }
        self.tops(tops);
        Ok(true)
    }
    fn top(&self, tops: &mut Map<(i32, i32), Top>, at: Pos, top: Top) {
        let place = (at.x >> self.level, at.y >> self.level);
        let best = tops.entry(place).or_insert(top);
        *best = top.max(*best)
    }
    // One block as it stands, every cell of it looked at.
    fn block<T: Terrain + ?Sized>(
        &mut self,
        sim: &Sim,
        terrain: &T,
        b: Block,
    ) -> Result<(), Unloaded> {
        let state = &sim.state;
        let (c, height) = (&state.content, state.world().height);
        let near = Near::new(terrain, b);
        let land = Now(&near, state.land());
        let mut shown = Shown {
            sim,
            land: &land,
            known: Map::new(),
        };
        let mut tops = Map::new();
        let step = 1 << self.level;
        for y in 0..BLOCK {
            for x in 0..BLOCK {
                let at = cell(b, x, y).unwrap();
                let rock = rock(sim, &land, at);
                if x % step == 0 && y % step == 0 {
                    self.ground(&land, at, rock)?
                }
                let over = |at: &Pos| rock.is_none_or(|r| r.0 < at.z);
                let above = layers(at, land.roof(at, height)).rev().take_while(over);
                let mut spots = above.filter_map(|at| Some((at.z, land.found(at)?)));
                if let Some((z, f)) = spots.next() {
                    if shown.ask(f.kind, f.origin)? {
                        self.top(&mut tops, at, (Rank::Spot, z, f.origin.z, spot(f.kind)))
                    }
                }
            }
        }
        for (at, owner) in state.space().tops(b) {
            if rock(sim, &land, at).is_some_and(|r| r.0 > at.z) {
                continue;
            }
            let top = match owner {
                Owner::Machine(id) => {
                    let z = state.machines()[&id].anchor.z;
                    (Rank::Machine, at.z, z, 1)
                }
                _ => {
                    let kind = state.space().tube(at).unwrap().kind;
                    let fluid = c.machines[kind as usize].pipe.unwrap().0 == super::Carrier::Fluid;
                    (Rank::Pipe, at.z, at.z, 2 + fluid as u8)
                }
            };
            self.top(&mut tops, at, top)
        }
        self.tops(tops);
        Ok(())
    }
}
fn spot(kind: u16) -> u8 {
    (16 + kind).min(255) as u8
}
// The highest rock of a column: its layer and kind.
fn rock<T: Terrain>(sim: &Sim, land: &Now<T>, at: Pos) -> Option<(u32, u16)> {
    let state = &sim.state;
    let cells = layers(at, land.roof(at, state.world().height)).rev();
    let mut found = cells.filter_map(|at| Some((at.z, land.found(at)?.kind)));
    found.find(|f| state.content.rock(f.1))
}
