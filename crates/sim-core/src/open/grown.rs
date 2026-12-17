use super::{
    Block, Content, Found, Generator, Ground, Land, Palette, Pos, Rough, Terrain, Wild, BLOCK,
};
use std::{cell::RefCell, collections::BTreeMap as Map, rc::Rc};

// Cells around a block that come with it. The picture needs three for its floors, and
// whether a spot that reaches one cell out of the block is hidden shows one cell beyond it.
pub const RIM: i32 = 4;
// How many blocks are kept, at about 9 KB each. A picture asks for some hundred at once and
// holds 320 at most, so what it comes back to, and what is built or gathered in its sight,
// is still here.
pub const KEPT: usize = 512;

// The ground of a block and RIM cells around it, already generated.
#[derive(Clone)]
pub struct Plot {
    land: Rc<Land>,
    palette: Rc<Palette>,
}
// Where it does not reach, nothing is loaded.
impl Terrain for Plot {
    fn at(&self, at: Pos) -> Ground {
        self.land.ground(at, &self.palette)
    }
    fn found(&self, at: Pos) -> Option<Found> {
        self.land.found(at, &self.palette)
    }
    fn roof(&self, at: Pos, height: u32) -> u32 {
        self.land.roof(at).min(height)
    }
}

// The blocks asked for last.
#[derive(Default)]
struct Recent {
    // With when it was last asked for.
    blocks: Map<Block, (u64, Rc<Land>)>,
    order: Map<u64, Block>,
    clock: u64,
    // Cells are asked about one after another, so most of the time it is this one.
    last: Option<(Block, Rc<Land>)>,
}
impl Recent {
    fn get(&mut self, b: Block, make: impl FnOnce() -> Land) -> &Rc<Land> {
        if self.last.as_ref().is_none_or(|l| l.0 != b) {
            self.clock += 1;
            let entry = self.blocks.entry(b);
            let (when, land) = entry.or_insert_with(|| (0, Rc::new(make())));
            self.order.remove(when);
            self.order.insert(self.clock, b);
            *when = self.clock;
            self.last = Some((b, land.clone()));
            if self.blocks.len() > KEPT {
                let (_, oldest) = self.order.pop_first().unwrap();
                self.blocks.remove(&oldest);
            }
        }
        &self.last.as_ref().unwrap().1
    }
}

// The land a world's record says it was generated on. Blocks are generated when somebody
// asks about them. The last ones are kept; any other comes out the same the next time.
pub struct Grown {
    generator: Generator,
    wild: Wild,
    palette: Rc<Palette>,
    recent: RefCell<Recent>,
}
impl Grown {
    // Refused where this build does not know the generator just as it is described, or the
    // packs do not have what it makes. Nothing else may stand in for it.
    pub fn new(content: &Content, generator: &Generator) -> Result<Self, &'static str> {
        let g = generator;
        Ok(Self {
            generator: g.clone(),
            wild: Wild::new(g.id(), g.version(), g.seed(), g.params())?,
            palette: Rc::new(Palette::of(content).ok_or("content")?),
            recent: RefCell::default(),
        })
    }
    // How many blocks are kept just now.
    pub fn kept(&self) -> usize {
        self.recent.borrow().blocks.len()
    }
    fn on<T>(&self, b: Block, look: impl FnOnce(&Rc<Land>) -> T) -> T {
        look(self.recent.borrow_mut().get(b, || self.around(b)))
    }
    // Every cell there is lies in a block there is. At the end of the coordinates the rim is
    // cut off.
    fn around(&self, b: Block) -> Land {
        let side = |v: i32| {
            let from = v as i64 * BLOCK as i64;
            let low = (from - RIM as i64).max(i32::MIN as i64);
            let high = (from + (BLOCK + RIM) as i64).min(i32::MAX as i64 + 1);
            (low as i32, (high - low) as u32)
        };
        let ((x, w), (y, h)) = (side(b.x), side(b.y));
        self.wild.area(x, y, w, h).unwrap()
    }
}
impl Terrain for Grown {
    fn at(&self, at: Pos) -> Ground {
        self.on(at.block(), |land| land.ground(at, &self.palette))
    }
    fn found(&self, at: Pos) -> Option<Found> {
        self.on(at.block(), |land| land.found(at, &self.palette))
    }
    fn roof(&self, at: Pos, height: u32) -> u32 {
        self.on(at.block(), |land| land.roof(at)).min(height)
    }
    fn plot(&self, b: Block) -> Option<Plot> {
        Some(Plot {
            land: self.on(b, Rc::clone),
            palette: self.palette.clone(),
        })
    }
    fn rough(&self, x: i32, y: i32, side: u32) -> Option<Rough<'_>> {
        self.wild.rough(x, y, side, &self.palette)
    }
    fn generator(&self) -> Option<&Generator> {
        Some(&self.generator)
    }
}
