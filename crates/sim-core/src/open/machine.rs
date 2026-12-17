use super::{content, turn, Carrier, Content, Face, Id, Kind, Port, Pos, BURST};
use serde::Deserialize;
use std::collections::BTreeMap as Map;

// One machine as the rules see it, whole: several cells share it by its id. What follows
// from its kind and recipe, such as capacities and reserved room, is looked up or worked
// out and never kept here.
#[derive(Clone, Debug, PartialEq)]
pub(super) struct Machine {
    pub kind: Kind,
    pub anchor: Pos,
    pub rot: u8,
    pub stopped: bool,
    // In the order of the kind's slots.
    pub slots: Vec<Slot>,
    // The recipe it runs or would run next. None on a machine that has none.
    pub recipe: Option<u16>,
    // The tick in which the batch in progress ends; none between batches. A batch is
    // never given up, so nothing about it changes from its first tick to its last.
    pub done: Option<u64>,
    // Since it took up this recipe. A batch counts when it ends, its energy when it starts.
    pub batches: u64,
    pub energy: u64,
    // Configured faces, by cell in the world and side.
    pub ends: Map<(Pos, u8), End>,
    // Sockets, with whatever is mounted in them.
    pub mounts: Map<(Pos, u8), Mount>,
}
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(super) struct Slot {
    pub stock: u32,
    pub produced: u64,
}
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct End {
    // None where the face moves any item its machine has a slot for.
    pub slot: Option<u16>,
    pub mode: u8,
    pub rate: u32,
    pub credit: u64,
    pub served: Option<Port>,
}
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct Mount {
    // Number of the socket among the kind's.
    pub socket: u16,
    pub hatch: Option<u16>,
}
// How a player wants a face set up. Without a resource it moves any item. Bit 1 of the
// mode takes in, bit 2 sends out.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Config {
    pub resource: Option<String>,
    pub mode: u8,
    pub rate: u32,
}

impl Machine {
    // As it stands when just built: empty, on the first of its recipes, with the ports and
    // hatches its kind comes with.
    pub fn new(content: &Content, kind: Kind, anchor: Pos, rot: u8) -> Self {
        let def = &content.machines[kind as usize];
        // Its footprint has been checked, so every cell of it has coordinates.
        let place = |cell, face| {
            let (cell, face) = turn(def.size, cell, face, rot);
            (anchor.shift(cell.map(i64::from)).unwrap(), face)
        };
        let mut m = Self {
            kind,
            anchor,
            rot,
            stopped: false,
            slots: vec![Slot::default(); def.slots.len()],
            recipe: def.recipes.first().copied(),
            done: None,
            batches: 0,
            energy: 0,
            ends: Map::new(),
            mounts: Map::new(),
        };
        for p in &def.ports {
            let end = End {
                slot: p.slot,
                mode: p.mode,
                rate: p.rate,
                credit: 0,
                served: None,
            };
            m.ends.insert(place(p.cell, p.face), end);
        }
        for (k, s) in def.sockets.iter().flatten().enumerate() {
            let at = place(s.cell, s.face);
            let mount = Mount {
                socket: k as u16,
                hatch: s.hatch,
            };
            m.mounts.insert(at, mount);
            if let Some(end) = s.hatch.and_then(|h| m.opened(content, s, h)) {
                m.ends.insert(at, end);
            }
        }
        m
    }
    // The port a hatch opens in a socket by itself: for the socket's resource, or else for
    // the first thing of its kind the current recipe moves that way. None where there is
    // nothing for it to move.
    pub fn opened(&self, content: &Content, socket: &content::Socket, hatch: u16) -> Option<End> {
        let def = &content.machines[self.kind as usize];
        let h = &content.hatches[hatch as usize];
        let slot = socket.slot.or_else(|| {
            let recipe = &content.recipes[self.recipe? as usize];
            let amounts = if h.mode == 1 {
                &recipe.inputs
            } else {
                &recipe.outputs
            };
            let fits = |&&(k, _): &&(u16, u32)| def.goods[k as usize].1 == h.fluid;
            Some(amounts.iter().find(fits)?.0)
        })?;
        Some(End {
            slot: Some(slot),
            mode: h.mode,
            rate: h.rate,
            credit: 0,
            served: None,
        })
    }
    // The port a configuration asks for on an outer face of the machine, without credit.
    pub fn port(&self, content: &Content, at: (Pos, u8), c: &Config) -> Result<End, &'static str> {
        let def = &content.machines[self.kind as usize];
        if c.mode == 0 || c.mode > 3 || c.rate == 0 {
            return Err("port");
        }
        let slot = match &c.resource {
            Some(r) => {
                let r = content.resource(r).ok_or("port")?;
                Some(
                    def.slots
                        .binary_search_by_key(&r, |s| s.0)
                        .map_err(|_| "port")? as u16,
                )
            }
            None if def.goods.iter().any(|(_, fluid)| !fluid) => None,
            None => return Err("port"),
        };
        // A hatch fixes the direction and what kind of thing passes, and caps the rate.
        if def.sockets.is_some() {
            let hatch = self.mounts.get(&at).and_then(|m| m.hatch).ok_or("port")?;
            let h = &content.hatches[hatch as usize];
            let fluid = slot.is_some_and(|k| def.goods[k as usize].1);
            if c.mode != h.mode || c.rate > h.rate || fluid != h.fluid {
                return Err("port");
            }
        }
        Ok(End {
            slot,
            mode: c.mode,
            rate: c.rate,
            credit: 0,
            served: None,
        })
    }
    // Hatches that were put in by hand, with where they are.
    pub fn mounted<'a>(
        &'a self,
        content: &'a Content,
    ) -> impl Iterator<Item = ((Pos, u8), u16)> + 'a {
        let sockets = content.machines[self.kind as usize].sockets.as_deref();
        self.mounts.iter().filter_map(move |(&at, m)| {
            let built_in = sockets.unwrap()[m.socket as usize].hatch.is_some();
            Some((at, m.hatch.filter(|_| !built_in)?))
        })
    }
    // Whether this hatch may be mounted on a face.
    pub fn allows(&self, content: &Content, at: (Pos, u8), hatch: u16) -> bool {
        let def = &content.machines[self.kind as usize];
        self.mounts.get(&at).is_some_and(|m| {
            let s = &def.sockets.as_ref().unwrap()[m.socket as usize];
            let fluid = content.hatches[hatch as usize].fluid;
            s.hatch.is_none()
                && s.accepts.as_ref().is_none_or(|ids| ids.contains(&hatch))
                && s.slot.is_none_or(|k| def.goods[k as usize].1 == fluid)
        })
    }
    pub fn face(&self, content: &Content, at: (Pos, u8)) -> Option<Face> {
        let end = self.ends.get(&at)?;
        let goods = &content.machines[self.kind as usize].goods;
        let fluid = end.slot.is_some_and(|k| goods[k as usize].1);
        Some(Face {
            mode: end.mode,
            carrier: if fluid { Carrier::Fluid } else { Carrier::Item },
        })
    }
    // Room a batch in progress holds for what it will put out.
    pub fn reserved(&self, content: &Content, slot: u16) -> u32 {
        let Some(r) = self.recipe.filter(|_| self.done.is_some()) else {
            return 0;
        };
        let outputs = &content.recipes[r as usize].outputs;
        outputs.iter().find(|o| o.0 == slot).map_or(0, |o| o.1)
    }
    pub fn space(&self, content: &Content, slot: u16) -> u32 {
        let cap = content.machines[self.kind as usize].slots[slot as usize].1;
        cap - self.slots[slot as usize].stock - self.reserved(content, slot)
    }
    // Between batches: whether this recipe could start, with room for every output and
    // every input there.
    fn startable(&self, content: &Content, recipe: u16) -> bool {
        let r = &content.recipes[recipe as usize];
        r.outputs.iter().all(|&(k, n)| self.space(content, k) >= n)
            && r.inputs
                .iter()
                .all(|&(k, n)| self.slots[k as usize].stock >= n)
    }
    // Ticks left of the batch in progress after tick `tick`; zero between batches.
    pub fn remaining(&self, tick: u64) -> u32 {
        self.done.map_or(0, |done| done.saturating_sub(tick) as u32)
    }
    // Whether it would start a batch this tick. Nothing but a change to the machine itself
    // makes this true: what it holds, whether it is stopped, which recipe it is on.
    pub fn works(&self, content: &Content) -> bool {
        let Some(r) = self.recipe else { return false };
        self.done.is_none() && !self.stopped && self.startable(content, r)
    }
    // The recipe a machine with several switches to when it is between batches and cannot
    // start the one it is on: the first that could start.
    pub fn choice(&self, content: &Content) -> Option<u16> {
        let list = &content.machines[self.kind as usize].recipes;
        if list.len() < 2 || self.done.is_some() || self.stopped {
            return None;
        }
        let current = self.recipe?;
        if self.startable(content, current) {
            return None;
        }
        let mut others = list.iter().copied().filter(|&r| r != current);
        others.find(|&r| self.startable(content, r))
    }
    pub fn switch(&mut self, recipe: u16) {
        self.recipe = Some(recipe);
        self.batches = 0;
        self.energy = 0;
    }
    // Start a batch in tick `tick`, on a machine that `works`. Its first tick is this
    // one, so one that takes a single tick is over at once.
    pub fn start(&mut self, content: &Content, tick: u64) {
        let r = &content.recipes[self.recipe.unwrap() as usize];
        for &(k, n) in &r.inputs {
            self.slots[k as usize].stock -= n
        }
        let ticks = r.duration.max(1) as u64;
        self.energy = self.energy.saturating_add(ticks * r.power as u64);
        self.done = Some(tick + ticks - 1);
        if ticks == 1 {
            self.finish(content)
        }
    }
    // End the batch in progress, in the tick `done` names.
    pub fn finish(&mut self, content: &Content) {
        let r = &content.recipes[self.recipe.unwrap() as usize];
        self.done = None;
        self.batches = self.batches.saturating_add(1);
        for &(k, n) in &r.outputs {
            let s = &mut self.slots[k as usize];
            s.stock += n;
            s.produced = s.produced.saturating_add(n as u64)
        }
    }
    // Whether a machine read from a record is one the rules could have left behind.
    // `tick` is the last one the world completed.
    pub fn sound(&self, content: &Content, id: Id, tick: u64) -> Result<(), &'static str> {
        let def = &content.machines[self.kind as usize];
        match self.recipe {
            Some(r) => {
                let d = &content.recipes[r as usize];
                let ticks = d.duration.max(1) as u64;
                // It ends in a tick to come, and no later than one begun in the last.
                let timed = self
                    .done
                    .is_none_or(|done| done > tick && done - tick < ticks);
                let begun = self.batches as u128 + self.done.is_some() as u128;
                if !def.recipes.contains(&r)
                    || !timed
                    || begun * ticks as u128 * d.power as u128 != self.energy as u128
                {
                    return Err("recipe");
                }
            }
            None => {
                let idle = self.done.is_none() && self.batches == 0 && self.energy == 0;
                if !def.recipes.is_empty() || !idle {
                    return Err("recipe");
                }
            }
        }
        for (k, (slot, &(_, cap))) in self.slots.iter().zip(&def.slots).enumerate() {
            if slot.stock as u64 + self.reserved(content, k as u16) as u64 > cap as u64 {
                return Err("stock");
            }
        }
        for end in self.ends.values() {
            let sends = end.mode & 2 != 0;
            if end.credit > end.rate as u64 * BURST
                || end.served.is_some_and(|to| !sends || to.id == id)
            {
                return Err("port");
            }
        }
        Ok(())
    }
}
