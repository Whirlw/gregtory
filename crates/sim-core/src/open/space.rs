use super::{Block, Content, Generator, Id, Kind, Plot, Pos, Rough, BLOCK};
use crate::{rotated, Size};
use std::collections::{BTreeMap as Map, BTreeSet as Set};

// Side of a page of pipes, in cells. A layer of a block has 16 pages.
pub const PAGE: u32 = 8;
const SIDE: u32 = BLOCK as u32 / PAGE;

// Where one record of pipes lies. Pages are numbered east first, then south.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Page {
    pub block: Block,
    pub z: u32,
    pub n: u8,
}
impl Page {
    // The page a cell lies on and the cell's number on it, east first, then south.
    pub fn of(at: Pos) -> (Self, u8) {
        let [x, y] = at.local();
        let page = Self {
            block: at.block(),
            z: at.z,
            n: (x / PAGE + SIDE * (y / PAGE)) as u8,
        };
        (page, (x % PAGE + PAGE * (y % PAGE)) as u8)
    }
    // None where the page or the number does not exist.
    pub fn cell(self, i: u8) -> Option<Pos> {
        let (n, i) = (self.n as u32, i as u32);
        if n >= SIDE * SIDE || i >= PAGE * PAGE {
            return None;
        }
        let along = |block: i32, page: u32, i: u32| {
            i32::try_from(block as i64 * BLOCK as i64 + (page * PAGE + i) as i64).ok()
        };
        Some(Pos {
            x: along(self.block.x, n % SIDE, i % PAGE)?,
            y: along(self.block.y, n / SIDE, i / PAGE)?,
            z: self.z,
        })
    }
}

// A cell and face of a machine's definition once the machine is turned `rot` quarter
// turns clockwise: the cell within the turned footprint, and the side of the world.
pub fn turn([w, h, _]: Size, [x, y, z]: Size, face: u8, rot: u8) -> (Size, u8) {
    let cell = match rot {
        1 => [h - 1 - y, x, z],
        2 => [w - 1 - x, h - 1 - y, z],
        3 => [y, w - 1 - x, z],
        _ => [x, y, z],
    };
    (cell, if face < 4 { (face + rot) % 4 } else { face })
}
// Every cell a thing of this size covers when turned, in the order of `Pos`. None where
// any of them has no coordinates or lies above the top of a world `height` layers high.
pub fn footprint(at: Pos, size: Size, rot: u8, height: u32) -> Option<Vec<Pos>> {
    let last = rotated(size, rot as i64).map(|d| d as i64 - 1);
    if at.shift(last)?.z >= height {
        return None;
    }
    let cells = crate::offsets(rotated(size, rot as i64));
    cells.map(|o| at.shift(o.map(i64::from))).collect()
}

// What a cell offers to something built on it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Ground {
    // Nobody knows yet. It must never be taken for free.
    Unloaded,
    // Something natural stands here.
    Blocked,
    // Past the edge of a land that has one.
    Edge,
    // Nothing in the way, and no floor rule holds.
    Open,
    // Nothing in the way, above the ground of a world that has floors.
    Air,
    // The bottom layer of such a world, by `Content::floor`.
    Floor(u16),
}
// Something natural. Within a world its kind and origin are its whole identity.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Found {
    // By `Content::spot`, which also knows how many cells it covers.
    pub kind: u16,
    // The cell of it furthest north, west and down.
    pub origin: Pos,
    // What the cell that was asked about offers without it.
    pub under: Ground,
}
// The natural world under and around what is built, as nobody has touched it yet. What was
// taken from it is the world's to remember.
pub trait Terrain {
    fn at(&self, at: Pos) -> Ground;
    // What stands where `at` answers `Blocked`. Where that is not known, nothing can be
    // gathered from it and it is in the way for good.
    fn found(&self, _: Pos) -> Option<Found> {
        None
    }
    // How many of the lowest `height` layers of a column something natural may stand in:
    // whoever goes over it needs to look no higher.
    fn roof(&self, at: Pos, height: u32) -> u32 {
        let free = |&z: &u32| self.at(Pos { z, ..at }) != Ground::Blocked;
        (0..height).find(free).unwrap_or(height)
    }
    // The ground of one block and RIM cells around it, for whoever reads all of it at once.
    // None where asking cell by cell is as good.
    fn plot(&self, _: Block) -> Option<Plot> {
        None
    }
    // A square of ground for whoever looks at few cells of it.
    fn rough(&self, _x: i32, _y: i32, _side: u32) -> Option<Rough<'_>> {
        None
    }
    // What this land comes from. A world that came from something else is not loaded onto
    // it; without an answer nobody checks.
    fn generator(&self) -> Option<&Generator> {
        None
    }
}
// Level, solid and empty in every direction.
pub struct Bare;
impl Terrain for Bare {
    fn at(&self, _: Pos) -> Ground {
        Ground::Open
    }
}
// Whether a machine may stand on these cells. Over a floor that is not solid only a
// machine that asks for that floor may stand, and one that asks for a floor needs at least
// one cell on it. Blocks whose ground is not loaded are added to `missing`; the answer is
// only final when there are none.
pub(super) fn grounded<T: Terrain + ?Sized>(
    content: &Content,
    terrain: &T,
    kind: Kind,
    cells: &[Pos],
    missing: &mut Set<Block>,
) -> Result<(), &'static str> {
    let need = content.machines[kind as usize].floor;
    let mut met = need.is_none();
    for &c in cells {
        match terrain.at(c) {
            Ground::Unloaded => {
                missing.insert(c.block());
                met = true
            }
            Ground::Blocked => return Err("spot"),
            Ground::Edge => return Err("bounds"),
            Ground::Open => met = true,
            Ground::Air => {}
            Ground::Floor(f) if Some(f) == need => met = true,
            Ground::Floor(f) if !content.solid(f) => return Err("floor"),
            Ground::Floor(_) => {}
        }
    }
    if met {
        Ok(())
    } else {
        Err("ground")
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Owner {
    Nobody,
    Pipe,
    Machine(Id),
}
// One pipe. Its identity is the cell it lies in.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Tube {
    pub kind: Kind,
    pub links: u8,
    pub credit: u64,
}
const CELLS: usize = (BLOCK * BLOCK) as usize;
const PIPE: u64 = u64::MAX;
// One layer of one block, there only while something is built on it.
#[derive(Clone)]
struct Layer {
    used: u32,
    // Zero for nobody, the id of a machine, or PIPE.
    owners: Box<[u64; CELLS]>,
    pages: [Option<Box<Tubes>>; (SIDE * SIDE) as usize],
}
#[derive(Clone)]
struct Tubes {
    used: u32,
    cells: [Option<Tube>; (PAGE * PAGE) as usize],
}
// What is built where, and the pipes themselves. Layers are found through one ordered map
// and cells by index, so a lookup is cheap and nothing is ever walked in hash order.
#[derive(Clone, Default)]
pub struct Space {
    layers: Map<(Block, u32), Layer>,
}
fn index(at: Pos) -> usize {
    let [x, y] = at.local();
    (x + BLOCK as u32 * y) as usize
}
impl Space {
    pub fn owner(&self, at: Pos) -> Owner {
        match self
            .layers
            .get(&(at.block(), at.z))
            .map_or(0, |l| l.owners[index(at)])
        {
            0 => Owner::Nobody,
            PIPE => Owner::Pipe,
            id => Owner::Machine(Id(id)),
        }
    }
    pub fn tube(&self, at: Pos) -> Option<Tube> {
        let (page, i) = Page::of(at);
        let layer = self.layers.get(&(page.block, page.z))?;
        layer.pages[page.n as usize].as_ref()?.cells[i as usize]
    }
    // Whether anything is built on a block.
    pub(super) fn built(&self, b: Block) -> bool {
        self.columns(b).next().is_some()
    }
    fn columns(&self, b: Block) -> impl DoubleEndedIterator<Item = (u32, &Layer)> {
        let all = self.layers.range((b, 0)..=(b, u32::MAX));
        all.map(|(&(_, z), l)| (z, l))
    }
    // What is built on a block: the machines with at least one cell on it, by id, and its
    // pipes in order.
    pub(super) fn standing(&self, b: Block) -> (Set<Id>, Vec<(Pos, Tube)>) {
        let (mut machines, mut pipes) = (Set::new(), vec![]);
        for (z, layer) in self.columns(b) {
            let ids = layer.owners.iter().filter(|&&id| id != 0 && id != PIPE);
            let mut last = 0;
            for &id in ids {
                if id != last {
                    machines.insert(Id(id));
                    last = id
                }
            }
            let pages = (0..).zip(&layer.pages).filter(|(_, p)| p.is_some());
            let from = pipes.len();
            for (n, _) in pages {
                let page = Page { block: b, z, n };
                pipes.extend(self.tubes(page).map(|(i, t)| (page.cell(i).unwrap(), t)))
            }
            pipes[from..].sort_unstable_by_key(|p| p.0)
        }
        (machines, pipes)
    }
    // The highest cell of a machine and the highest pipe in every column of a block, with
    // who is there.
    pub(super) fn tops(&self, b: Block) -> Vec<(Pos, Owner)> {
        let mut seen = [[false; 2]; CELLS];
        let mut tops = vec![];
        let [x, y] = [b.x, b.y].map(|v| v as i64 * BLOCK as i64);
        for (z, layer) in self.columns(b).rev() {
            for (i, &id) in layer.owners.iter().enumerate() {
                if id != 0 && !std::mem::replace(&mut seen[i][(id == PIPE) as usize], true) {
                    let i = i as i64;
                    let at = Pos {
                        x: (x + i % BLOCK as i64) as i32,
                        y: (y + i / BLOCK as i64) as i32,
                        z,
                    };
                    let owner = match id {
                        PIPE => Owner::Pipe,
                        id => Owner::Machine(Id(id)),
                    };
                    tops.push((at, owner))
                }
            }
        }
        tops
    }
    // How many layers of blocks take up memory.
    pub fn layers(&self) -> usize {
        self.layers.len()
    }
    pub fn pages(&self) -> impl Iterator<Item = Page> + '_ {
        self.layers.iter().flat_map(|(&(block, z), l)| {
            let pages = l.pages.iter().enumerate().filter(|(_, p)| p.is_some());
            pages.map(move |(n, _)| Page {
                block,
                z,
                n: n as u8,
            })
        })
    }
    // The pipes of one page with their numbers on it, in order.
    pub fn tubes(&self, page: Page) -> impl Iterator<Item = (u8, Tube)> + '_ {
        let layer = self.layers.get(&(page.block, page.z));
        let tubes = layer.and_then(|l| l.pages.get(page.n as usize)?.as_ref());
        let cells = tubes.into_iter().flat_map(|t| t.cells.iter().enumerate());
        cells.filter_map(|(i, t)| Some((i as u8, (*t)?)))
    }
    fn set(&mut self, at: Pos, owner: u64) {
        let layer = self
            .layers
            .entry((at.block(), at.z))
            .or_insert_with(|| Layer {
                used: 0,
                owners: Box::new([0; CELLS]),
                pages: Default::default(),
            });
        let was = std::mem::replace(&mut layer.owners[index(at)], owner);
        layer.used = layer.used + (owner != 0) as u32 - (was != 0) as u32;
        if layer.used == 0 {
            self.layers.remove(&(at.block(), at.z));
        }
    }
    pub(super) fn claim(&mut self, at: Pos, id: Id) {
        self.set(at, id.0)
    }
    pub(super) fn free(&mut self, at: Pos) {
        self.set(at, 0)
    }
    // Lay, change or take up the pipe of one cell.
    pub(super) fn put(&mut self, at: Pos, tube: Option<Tube>) {
        if tube.is_some() {
            self.set(at, PIPE)
        }
        let (page, i) = Page::of(at);
        if let Some(layer) = self.layers.get_mut(&(page.block, page.z)) {
            let slot = &mut layer.pages[page.n as usize];
            let tubes = slot.get_or_insert_with(|| {
                Box::new(Tubes {
                    used: 0,
                    cells: [None; (PAGE * PAGE) as usize],
                })
            });
            let was = std::mem::replace(&mut tubes.cells[i as usize], tube);
            tubes.used = tubes.used + tube.is_some() as u32 - was.is_some() as u32;
            if tubes.used == 0 {
                *slot = None
            }
        }
        if tube.is_none() {
            self.set(at, 0)
        }
    }
}
