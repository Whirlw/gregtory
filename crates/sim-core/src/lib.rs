use serde::{Deserialize, Serialize};
use std::collections::{BTreeSet, VecDeque};

pub type Size = [u32; 3];
// Flat index, registry id, link mask. Zero id means empty.
// Links are six direction bits owned by the cell (east, south, west, north, up, down).
// The world stores and versions them; what they connect is up to the simulation.
pub type Edit = (u32, u16, u8);
#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
pub enum Command {
    Init {
        size: Size,
        kinds: u16,
        edits: Vec<Edit>,
    },
    Snapshot,
    Edit {
        base: u32,
        edits: Vec<Edit>,
    },
    Undo {
        base: u32,
    },
}
#[derive(Serialize, Debug)]
pub struct Update {
    pub size: Size,
    pub version: u32,
    pub base: Option<u32>,
    pub edits: Vec<Edit>,
    pub undo: bool,
}
#[derive(Default)]
pub struct World {
    size: Size,
    kinds: u16,
    cells: Vec<u16>,
    links: Vec<u8>,
    version: u32,
    history: VecDeque<Vec<Edit>>,
}
impl World {
    fn validate(&self, edits: &[Edit]) -> Result<(), &'static str> {
        let mut seen = BTreeSet::new();
        if edits.is_empty() {
            return Err("empty");
        }
        for &(i, id, links) in edits {
            let old = *self.cells.get(i as usize).ok_or("bounds")?;
            if id > self.kinds {
                return Err("unknown");
            }
            if links > 63 || id == 0 && links != 0 {
                return Err("links");
            }
            if !seen.insert(i) {
                return Err("duplicate");
            }
            // Same id with other links relinks the cell in place.
            if id != 0 && old != 0 && (id != old || links == self.links[i as usize]) {
                return Err("occupied");
            }
            if id == 0 && old == 0 {
                return Err("empty");
            }
        }
        Ok(())
    }
    fn apply(&mut self, edits: &[Edit]) -> Vec<Edit> {
        edits
            .iter()
            .map(|&(i, id, links)| {
                let i = i as usize;
                (
                    i as u32,
                    std::mem::replace(&mut self.cells[i], id),
                    std::mem::replace(&mut self.links[i], links),
                )
            })
            .collect()
    }
    pub fn execute(&mut self, cmd: Command) -> Result<Update, &'static str> {
        use Command::*;
        if let Init { size, kinds, edits } = cmd {
            let count = size
                .iter()
                .try_fold(1u32, |n, &x| n.checked_mul(x))
                .filter(|n| (1..=16777216).contains(n))
                .ok_or("size")?;
            let mut next = Self {
                size,
                kinds,
                cells: vec![0; count as usize],
                links: vec![0; count as usize],
                ..Default::default()
            };
            if !edits.is_empty() {
                next.validate(&edits)?;
                next.apply(&edits);
            }
            *self = next;
            return self.execute(Snapshot);
        }
        if self.cells.is_empty() {
            return Err("uninitialized");
        }
        let (base, edits) = match cmd {
            Snapshot => (
                None,
                self.cells
                    .iter()
                    .enumerate()
                    .filter(|(_, v)| **v != 0)
                    .map(|(i, &v)| (i as u32, v, self.links[i]))
                    .collect(),
            ),
            Edit { base, .. } | Undo { base } if base != self.version => return Err("stale"),
            Edit { base, edits } => {
                self.validate(&edits)?;
                let inverse = self.apply(&edits);
                self.history.push_back(inverse);
                if self.history.len() > 64 {
                    self.history.pop_front();
                }
                (Some(base), edits)
            }
            Undo { base } => {
                let edits = self.history.pop_back().ok_or("history")?;
                self.apply(&edits);
                (Some(base), edits)
            }
            Init { .. } => unreachable!(),
        };
        if base.is_some() {
            self.version += 1;
        }
        Ok(Update {
            size: self.size,
            version: self.version,
            base,
            edits,
            undo: !self.history.is_empty(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::{Command::*, World};
    fn world() -> World {
        let mut w = World::default();
        w.execute(Init {
            size: [2, 2, 3],
            kinds: 2,
            edits: vec![(0, 1, 0)],
        })
        .unwrap();
        w
    }
    #[test]
    fn atomic() {
        let mut w = world();
        for bad in [
            vec![(4, 2, 0), (0, 1, 0)],
            vec![(12, 1, 0)],
            vec![(1, 3, 0)],
            vec![(1, 1, 0), (1, 2, 0)],
            vec![(1, 1, 64)],
            vec![(1, 0, 1)],
            vec![(0, 2, 0)],
        ] {
            assert!(w
                .execute(Edit {
                    base: 0,
                    edits: bad
                })
                .is_err());
        }
        assert_eq!(w.execute(Snapshot).unwrap().edits, vec![(0, 1, 0)]);
        assert_eq!(w.version, 0);
    }
    #[test]
    fn layers() {
        let mut w = world();
        let patch = w
            .execute(Edit {
                base: 0,
                edits: vec![(0, 0, 0), (4, 2, 5), (8, 2, 0)],
            })
            .unwrap();
        assert_eq!(patch.version, 1);
        assert_eq!(w.execute(Undo { base: 0 }).unwrap_err(), "stale");
        assert_eq!(
            w.execute(Undo { base: 1 }).unwrap().edits,
            vec![(0, 1, 0), (4, 0, 0), (8, 0, 0)]
        );
        assert_eq!(w.execute(Snapshot).unwrap().edits, vec![(0, 1, 0)]);
    }
    #[test]
    fn relink() {
        let mut w = world();
        let patch = w
            .execute(Edit {
                base: 0,
                edits: vec![(0, 1, 9)],
            })
            .unwrap();
        assert_eq!(patch.edits, vec![(0, 1, 9)]);
        assert_eq!(w.execute(Snapshot).unwrap().edits, vec![(0, 1, 9)]);
        assert_eq!(w.execute(Undo { base: 1 }).unwrap().edits, vec![(0, 1, 0)]);
    }
}

pub mod factory;
