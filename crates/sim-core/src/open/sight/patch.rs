// What a change to the world changes in the blocks and summaries a client has.
use super::super::{land::Now, Block, Found, Ground, Id, Owner, Pos, Sim, Terrain, BLOCK};
use super::ground::{Near, Unloaded};
use super::wire::{Part, Row, FLOOR_RIM, ROCK_RIM};
use super::{lone, row, Notes, Tile, Viewer};
use crate::offsets;
use serde_json::{json, Value};
use std::collections::BTreeSet as Set;

// A patch longer than this is not worth it: the client gets the blocks anew.
const LONG: usize = 64 << 10;

impl Viewer {
    pub(super) fn patch<T: Terrain + ?Sized>(
        &mut self,
        sim: &Sim,
        land: &T,
        now: f64,
        notes: Notes,
        parts: &mut Vec<Part>,
    ) {
        if self.held.is_empty() && self.sheets.is_empty() && self.draft.is_none() {
            return;
        }
        let (state, space) = (&sim.state, sim.state.space());
        // Blocks that look different, and those that had better be fetched again.
        let mut blocks: Set<Block> = notes.cells.keys().map(|at| at.block()).collect();
        let mut stale = Set::new();
        let Bared { air, bare } = match uncovered(sim, land, &notes.gone) {
            Ok(bared) => bared,
            // What the client has was loaded once. If it is not any more, it has to ask.
            Err(Unloaded) => {
                stale.extend(notes.gone.iter().flat_map(|g| around(g.0, BLOCK)));
                Bared::default()
            }
        };
        blocks.extend(air.iter().flat_map(|&at| around(at, ROCK_RIM)));
        stale.extend(notes.torn.iter().flat_map(|&at| around(at, FLOOR_RIM)));
        let mut set = notes.machines.clone();
        let mut pipes = vec![];
        for (&at, &piped) in &notes.cells {
            let Pos { x, y, z } = at;
            match space.owner(at) {
                Owner::Machine(id) => drop(set.insert(id)),
                Owner::Pipe => {
                    let t = space.tube(at).unwrap();
                    pipes.push((at, json!([x, y, z, t.kind, t.links])))
                }
                Owner::Nobody if piped => pipes.push((at, json!([x, y, z, null, 0]))),
                Owner::Nobody => {}
            }
            // A machine of one cell shows what it is connected to.
            for next in (0..6).filter_map(|d| at.step(d)) {
                if let Owner::Machine(id) = space.owner(next) {
                    if lone(sim, &state.machines()[&id]) {
                        set.insert(id);
                    }
                }
            }
        }
        let stands = |id: &Id| state.machines().contains_key(id);
        let gone: Vec<&Id> = notes.owners.iter().filter(|id| !stands(id)).collect();
        let mut rows = vec![];
        for id in set.into_iter().filter(stands) {
            let cells = state.cells(&state.machines()[&id]);
            let on: Set<Block> = cells.into_iter().map(Pos::block).collect();
            if on.iter().any(|b| self.held.contains_key(b)) {
                rows.push(row(sim, id));
                blocks.extend(on)
            }
        }
        self.wear(&notes, &air);
        if notes.lost {
            stale.extend(self.held.keys())
        }
        stale.retain(|b| self.held.contains_key(b));
        blocks.retain(|b| self.held.contains_key(b) && !stale.contains(b));
        if blocks.is_empty() && stale.is_empty() {
            return;
        }
        self.rev += 1;
        let to = self.rev;
        if !blocks.is_empty() {
            let held = |b: Block| self.held.contains_key(&b);
            let cell = |at: &Pos| json!([at.x, at.y, at.z]);
            let name = |b: &Block| json!([b.x, b.y, self.held[b].hold, self.held[b].rev]);
            let list: Vec<Value> = blocks.iter().map(name).collect();
            let mut patch = json!({"type":"patch","to":to,"blocks":list});
            let pipes = pipes.into_iter().filter(|p| held(p.0.block()));
            let air = air.iter().filter(|&&at| around(at, ROCK_RIM).any(held));
            for (name, list) in [
                ("set", rows.iter().map(Row::json).collect::<Vec<_>>()),
                ("gone", gone.iter().map(|id| json!(id)).collect()),
                ("pipes", pipes.map(|p| p.1).collect()),
                ("air", air.map(cell).collect()),
                ("bare", bare.iter().map(cell).collect()),
            ] {
                if !list.is_empty() {
                    patch[name] = list.into()
                }
            }
            let part = self.say(patch);
            if part.bytes.len() > LONG {
                stale.append(&mut blocks)
            } else {
                self.told_of(&rows);
                if let Some(running) = &mut self.running {
                    running.retain(|id| !gone.contains(&id))
                }
                parts.push(part)
            }
        }
        if !stale.is_empty() {
            let list = stale.iter().map(|b| json!([b.x, b.y, self.held[b].hold]));
            let list: Vec<Value> = list.collect();
            parts.push(self.say(json!({"type":"stale","list":list})))
        }
        for b in blocks.iter().chain(&stale) {
            let h = self.held.get_mut(b).unwrap();
            (h.rev, h.at) = (to, now)
        }
    }
    // The summaries with a changed cell in them are worn. Each is told of once.
    fn wear(&mut self, notes: &Notes, air: &Set<Pos>) {
        let mut wear = |key: Tile| {
            if let Some(s) = self.sheets.get_mut(&key).filter(|s| !s.worn) {
                s.worn = true;
                self.worn.insert(key);
            }
            if let Some(d) = self.draft.as_mut().filter(|d| d.ask.key == key) {
                d.worn = true
            }
        };
        let cells = notes.cells.keys().chain(air).chain(&notes.torn);
        let mut last = None;
        for at in cells {
            let first = [at.x >> 6, at.y >> 6];
            if last.replace(first) != Some(first) {
                (0..3).for_each(|l| wear([l, first[0] >> l, first[1] >> l]))
            }
        }
        if notes.lost {
            let mut all: Vec<Tile> = self.sheets.keys().copied().collect();
            all.extend(self.draft.iter().map(|d| d.ask.key));
            for key in all {
                if let Some(s) = self.sheets.get_mut(&key).filter(|s| !s.worn) {
                    s.worn = true;
                    self.worn.insert(key);
                }
            }
            self.draft.iter_mut().for_each(|d| d.worn = true)
        }
    }
}

// The blocks that have a cell at most `reach` cells beside this one.
fn around(at: Pos, reach: i32) -> impl Iterator<Item = Block> {
    let side = move |v: i32| {
        let end = |by: i32| v.saturating_add(by).div_euclid(BLOCK);
        end(-reach)..=end(reach)
    };
    let (x, y) = (side(at.x), side(at.y));
    y.flat_map(move |y| x.clone().map(move |x| Block { x, y }))
}

// What came to light where natural things were taken away.
#[derive(Default)]
struct Bared {
    // Cells that hide nothing any more: theirs, and those of the spots that can be seen now.
    air: Set<Pos>,
    // The origins of these spots.
    bare: Set<Pos>,
}
// The ground with some of its cells taken for what they were before, as far as hiding goes.
struct Before<'a, T: ?Sized>(&'a T, &'a Set<Pos>);
impl<T: Terrain + ?Sized> Terrain for Before<'_, T> {
    fn at(&self, at: Pos) -> Ground {
        match self.1.contains(&at) {
            true => Ground::Blocked,
            false => self.0.at(at),
        }
    }
    fn found(&self, at: Pos) -> Option<Found> {
        self.0.found(at)
    }
}
fn uncovered<T: Terrain + ?Sized>(
    sim: &Sim,
    land: &T,
    gone: &Set<(Pos, u16)>,
) -> Result<Bared, Unloaded> {
    let c = &sim.state.content;
    let cells = |origin: Pos, kind: u16| {
        let all = offsets(c.spot_size(kind));
        all.filter_map(move |o| origin.shift(o.map(i64::from)))
    };
    let free: Set<Pos> = gone.iter().flat_map(|&(at, k)| cells(at, k)).collect();
    let mut bared = Bared::default();
    let mut seen = Set::new();
    for &at in &free {
        let near = Near::new(land, at.block());
        let land = Now(&near, sim.state.land());
        for next in (0..6).filter_map(|d| at.step(d)) {
            let Some(f) = land.found(next).filter(|f| !c.rock(f.kind)) else {
                continue;
            };
            if !seen.insert((f.origin, f.kind)) {
                continue;
            }
            let mut unknown = Set::new();
            let mut bare = |land: &dyn Terrain| sim.bare(land, f.kind, f.origin, &mut unknown);
            let shown = bare(&land) && !bare(&Before(&land, &free));
            if !unknown.is_empty() {
                return Err(Unloaded);
            }
            if shown {
                bared.bare.insert(f.origin);
                bared.air.extend(cells(f.origin, f.kind))
            }
        }
    }
    bared.air.extend(free);
    Ok(bared)
}
