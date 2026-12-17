// The natural world as it stands: what was generated or drawn, and what became of it.
use super::{content::canonical, hash, Block, Content, Found, Generator, Ground, Pos, Terrain};
use crate::{
    factory::{self, Relief},
    offsets, Size,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::BTreeMap as Map;

// How one block differs from untouched ground: what is left of natural things that have
// their origin in it, and floors laid over others. Kept in the order records list them.
#[derive(Clone, Default)]
pub(super) struct Change {
    // By layer, y and x in the block, and kind.
    pub features: Map<(u32, u8, u8, u16), u32>,
    pub floors: Map<(u32, u8, u8), u16>,
}
// Every block that differs from untouched ground, and no other.
#[derive(Clone, Default)]
pub(super) struct Land(Map<Block, Change>);
fn within(at: Pos) -> (u32, u8, u8) {
    let [x, y] = at.local();
    (at.z, y as u8, x as u8)
}
impl Land {
    pub fn blocks(&self) -> impl Iterator<Item = Block> + '_ {
        self.0.keys().copied()
    }
    pub fn change(&self, b: Block) -> Option<&Change> {
        self.0.get(&b)
    }
    // Whether any block from one corner to the other, both included, has changed.
    pub fn touched(&self, from: Block, to: Block) -> bool {
        let row = |y| self.0.range(Block { x: from.x, y }..=Block { x: to.x, y });
        (from.y..=to.y).any(|y| row(y).next().is_some())
    }
    // Change one block; it is forgotten when that brings it back to how it was.
    fn edit(&mut self, b: Block, f: impl FnOnce(&mut Change)) {
        let c = self.0.entry(b).or_default();
        f(c);
        if c.features.is_empty() && c.floors.is_empty() {
            self.0.remove(&b);
        }
    }
    // What is left of a natural thing, nothing of one that is gone, or None for all of it.
    pub fn set_feature(&mut self, origin: Pos, kind: u16, left: Option<u32>) {
        let (z, y, x) = within(origin);
        self.edit(origin.block(), |c| match left {
            Some(n) => drop(c.features.insert((z, y, x, kind), n)),
            None => drop(c.features.remove(&(z, y, x, kind))),
        })
    }
    // Another floor, or None for the one that was there.
    pub fn set_floor(&mut self, at: Pos, floor: Option<u16>) {
        self.edit(at.block(), |c| match floor {
            Some(f) => drop(c.floors.insert(within(at), f)),
            None => drop(c.floors.remove(&within(at))),
        })
    }
    fn gone(&self, f: &Found) -> bool {
        let (z, y, x) = within(f.origin);
        let change = self.0.get(&f.origin.block());
        change.is_some_and(|c| c.features.get(&(z, y, x, f.kind)) == Some(&0))
    }
}
// Untouched ground with the changes laid over it.
pub(super) struct Now<'a, T: ?Sized>(pub &'a T, pub &'a Land);
impl<T: Terrain + ?Sized> Now<'_, T> {
    // The floor of the bottom layer, whatever stands on it. An error where that is not
    // loaded, and None where no floor rule holds.
    pub fn floor(&self, at: Pos) -> Result<Option<u16>, ()> {
        let under = match self.at(at) {
            Ground::Unloaded => return Err(()),
            Ground::Blocked => self.found(at).map_or(Ground::Open, |f| f.under),
            ground => ground,
        };
        let Ground::Floor(floor) = under else {
            return Ok(None);
        };
        let over = self.1.change(at.block());
        let over = over.and_then(|c| c.floors.get(&within(at)));
        Ok(Some(*over.unwrap_or(&floor)))
    }
}
impl<T: Terrain + ?Sized> Terrain for Now<'_, T> {
    fn at(&self, at: Pos) -> Ground {
        let ground = match self.0.at(at) {
            Ground::Blocked => match self.0.found(at) {
                Some(f) if self.1.gone(&f) => f.under,
                _ => Ground::Blocked,
            },
            ground => ground,
        };
        let floor = || self.1.change(at.block())?.floors.get(&within(at));
        match ground {
            Ground::Floor(_) => floor().map_or(ground, |&f| Ground::Floor(f)),
            _ => ground,
        }
    }
    fn found(&self, at: Pos) -> Option<Found> {
        self.0.found(at).filter(|f| !self.1.gone(f))
    }
    // As it was before anything was taken, so never too low.
    fn roof(&self, at: Pos, height: u32) -> u32 {
        self.0.roof(at, height)
    }
}

// A land drawn by hand, with an edge: the floor, mountains and spots of a scenario file
// such as `public/start.json`.
pub struct Template {
    generator: Generator,
    corner: [i32; 2],
    size: Size,
    // By cell, east first, then south. Empty where no floor rule holds.
    floors: Vec<u16>,
    // Every cell something natural covers, with its kind and origin.
    things: Map<Pos, (u16, Pos)>,
    // By cell like the floors: the layers up to the highest of them.
    roofs: Vec<u32>,
}
#[derive(Deserialize)]
struct Drawing {
    size: Size,
    floor: Option<factory::Ground>,
    relief: Option<Relief>,
    #[serde(default)]
    spots: Vec<(u32, String)>,
}
impl Template {
    // `corner` is where the north-west cell of the drawing lies. A world made on it goes by
    // `name` and a digest of what was drawn, so that it is never taken for another one.
    pub fn new(
        content: &Content,
        name: &str,
        scenario: &Value,
        corner: [i32; 2],
    ) -> Result<Self, &'static str> {
        if name == super::GENERATOR {
            return Err("generator");
        }
        let drawn =
            ["size", "floor", "relief", "spots"].map(|k| (k.to_owned(), scenario[k].clone()));
        let drawn = canonical(&Value::Object(drawn.into_iter().collect()));
        let params = json!({"corner":corner,"hash":hash(drawn.as_bytes())});
        let d: Drawing = Deserialize::deserialize(scenario).map_err(|_| "format")?;
        let [w, h, n] = d.size;
        let cells = d.size.iter().try_fold(1u32, |n, &d| n.checked_mul(d));
        let cells = cells.filter(|n| (1..=1 << 24).contains(n));
        // Room for a spot on the last cell to reach past it before it is refused.
        let room = |v: i32, len: u32| v.checked_add(len as i32 + 8).is_some();
        if cells.is_none() || !room(corner[0], w) || !room(corner[1], h) {
            return Err("size");
        }
        let mut land = Self {
            generator: Generator::new(name, 1, 0, params).ok_or("generator")?,
            corner,
            size: d.size,
            floors: vec![],
            things: Map::new(),
            roofs: vec![0; (w * h) as usize],
        };
        if let Some(g) = &d.floor {
            for c in rows(&g.rows, [w, h]).ok_or("floor")? {
                let id = g.legend.get(c.encode_utf8(&mut [0; 4])).ok_or("floor")?;
                land.floors.push(content.floor(id).ok_or("floor")?)
            }
        }
        let mut spots = d.spots;
        if let Some(r) = &d.relief {
            for (i, c) in (0..).zip(rows(&r.rows, [w, h]).ok_or("relief")?) {
                let column = r.legend.get(c.encode_utf8(&mut [0; 4])).ok_or("relief")?;
                let rock = |id| content.spot(id).is_some_and(|k| content.rock(k));
                if column.len() > n as usize || !column.iter().all(|id| rock(id)) {
                    return Err("relief");
                }
                let rocks = (0..).zip(column);
                spots.extend(rocks.map(|(z, id)| (i + w * h * z, id.clone())))
            }
        }
        for (i, id) in spots {
            let kind = content.spot(&id).ok_or("spot")?;
            let [x, y, z] = [i % w, i / w % h, i / w / h];
            let size = content.spot_size(kind);
            if x + size[0] > w || y + size[1] > h || z >= n {
                return Err("spot");
            }
            let origin = Pos::new(corner[0] + x as i32, corner[1] + y as i32, z);
            for o in offsets(size) {
                let at = origin.shift(o.map(i64::from)).unwrap();
                if land.things.insert(at, (kind, origin)).is_some() {
                    return Err("spot");
                }
                let roof = &mut land.roofs[(x + o[0] + w * (y + o[1])) as usize];
                *roof = (at.z + 1).max(*roof)
            }
        }
        Ok(land)
    }
    // None past the edge.
    fn index(&self, at: Pos) -> Option<usize> {
        let [x, y] = [(at.x, 0), (at.y, 1)].map(|(v, k)| v as i64 - self.corner[k] as i64);
        let [w, h, _] = self.size.map(i64::from);
        ((0..w).contains(&x) && (0..h).contains(&y)).then(|| (x + w * y) as usize)
    }
    fn bare(&self, at: Pos) -> Option<Ground> {
        Some(match self.floors.get(self.index(at)?) {
            None => Ground::Open,
            Some(_) if at.z > 0 => Ground::Air,
            Some(&f) => Ground::Floor(f),
        })
    }
}
// The characters of a map drawn in text, if it has the size it should.
fn rows(rows: &[String], [w, h]: [u32; 2]) -> Option<Vec<char>> {
    let even = rows.iter().all(|r| r.chars().count() == w as usize);
    (even && rows.len() == h as usize).then(|| rows.iter().flat_map(|r| r.chars()).collect())
}
impl Terrain for Template {
    fn at(&self, at: Pos) -> Ground {
        match self.bare(at) {
            None => Ground::Edge,
            Some(_) if self.things.contains_key(&at) => Ground::Blocked,
            Some(ground) => ground,
        }
    }
    fn found(&self, at: Pos) -> Option<Found> {
        let &(kind, origin) = self.things.get(&at)?;
        let under = self.bare(at)?;
        Some(Found {
            kind,
            origin,
            under,
        })
    }
    fn roof(&self, at: Pos, height: u32) -> u32 {
        self.index(at).map_or(0, |i| self.roofs[i].min(height))
    }
    fn generator(&self) -> Option<&Generator> {
        Some(&self.generator)
    }
}

#[cfg(test)]
mod tests {
    use super::super::{Key, Mode, Player, State, World};
    use super::*;

    // Ground that is back to how it was has no record, like ground nobody touched.
    #[test]
    fn a_change_taken_back_leaves_nothing() {
        let pack = include_str!("../../../../public/mods/base.json");
        let content = Content::load(vec![serde_json::from_str(pack).unwrap()]).unwrap();
        let world = World {
            id: "w".into(),
            scenario: "s".into(),
            mode: Mode::Sandbox,
            height: 2,
            generator: Generator::new("bare", 1, 0, json!({})).unwrap(),
            tick: 0,
            next_id: 1,
        };
        let cliff = content.spot("base:cliff").unwrap();
        let water = content.floor("base:floor_water").unwrap();
        let mut state = State::new(content, world, Player::default());
        let at = Pos::new(-1, 33, 0);
        let key = Key::Terrain(Block { x: -1, y: 1 });
        state.set_feature(at, cliff, Some(0));
        state.set_floor(at, Some(water));
        let text = concat!(
            r#"{"features":[{"kind":"base:cliff","left":0,"lx":31,"ly":1,"z":0}],"#,
            r#""floors":[{"floor":"base:floor_water","lx":31,"ly":1,"z":0}]}"#
        );
        assert_eq!(state.record(&key).as_deref(), Some(text));
        assert_eq!(state.records()[&key], text);
        state.log.take();
        state.set_feature(at, cliff, None);
        assert!(state.record(&key).is_some());
        state.set_floor(at, None);
        assert_eq!(state.record(&key), None);
        assert!(!state.records().contains_key(&key));
        assert!(state.log.dirty().contains(&key));
    }
}
