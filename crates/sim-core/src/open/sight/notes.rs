use super::super::{Id, Owner, Pos};
use std::collections::{BTreeMap as Map, BTreeSet as Set};

// What may look different since somebody last took these notes: where, and not what it looks
// like now, which the state says. They are no part of the world. The state writes them in the
// few places where it changes something that shows, and only while somebody looks.
#[derive(Default)]
pub struct Notes {
    pub(super) on: bool,
    // Cells something was built on, taken from or set up differently, with whether a pipe
    // was there before any of those changes.
    pub(super) cells: Map<Pos, bool>,
    // Machines that stood there before any of them.
    pub(super) owners: Set<Id>,
    // Machines that were stopped or let run.
    pub(super) machines: Set<Id>,
    // Natural things that are gone, by origin and kind.
    pub(super) gone: Set<(Pos, u16)>,
    // Where the ground changed in any other way.
    pub(super) torn: Set<Pos>,
    // Too much changed to say what.
    pub(super) lost: bool,
}
// More places than any picture holds. Notes nobody takes must not grow for ever.
const MOST: usize = 100_000;
impl Notes {
    // Cells that are about to change, and who is there now.
    pub fn cells(&mut self, cells: &[Pos], owner: impl Fn(Pos) -> Owner) {
        if !self.on {
            return;
        }
        for &at in cells {
            let owner = owner(at);
            *self.cells.entry(at).or_default() |= owner == Owner::Pipe;
            if let Owner::Machine(id) = owner {
                self.owners.insert(id);
            }
        }
        self.limit()
    }
    pub fn machine(&mut self, id: Id) {
        if self.on {
            self.machines.insert(id);
            self.limit()
        }
    }
    // What is left of a natural thing now, or None for all of it.
    pub fn feature(&mut self, origin: Pos, kind: u16, left: Option<u32>) {
        if self.on {
            match left {
                Some(0) => drop(self.gone.insert((origin, kind))),
                Some(_) => {}
                None => drop(self.torn.insert(origin)),
            }
            self.limit()
        }
    }
    pub fn floor(&mut self, at: Pos) {
        if self.on {
            self.torn.insert(at);
            self.limit()
        }
    }
    fn limit(&mut self) {
        let places = self.cells.len() + self.gone.len() + self.torn.len();
        if places + self.owners.len() + self.machines.len() > MOST {
            *self = Self {
                on: true,
                lost: true,
                ..Self::default()
            }
        }
    }
    // What was noted, leaving nothing.
    pub(super) fn take(&mut self) -> Self {
        let rest = Self {
            on: self.on,
            ..Self::default()
        };
        std::mem::replace(self, rest)
    }
    pub(super) fn is_empty(&self) -> bool {
        let built = self.cells.is_empty() && self.machines.is_empty();
        built && self.gone.is_empty() && self.torn.is_empty() && !self.lost
    }
}
