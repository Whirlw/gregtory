use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, VecDeque};

pub type Size = [u32; 3];
// Flat index, registry id, link mask. Zero id means empty.
// Links are six direction bits owned by the cell (east, south, west, north, up, down).
// The world stores and versions them; what they connect is up to the simulation.
pub type Edit = (u32, u16, u8);
fn zero(r: &i64) -> bool {
    *r == 0
}
#[derive(Deserialize, Serialize, Clone, Copy, Debug, PartialEq)]
pub struct Placement(
    pub u32,
    pub u16,
    pub u8,
    #[serde(default, skip_serializing_if = "zero")] pub i64,
);
impl PartialEq<Edit> for Placement {
    fn eq(&self, &(i, k, m): &Edit) -> bool {
        *self == Self(i, k, m, 0)
    }
}
pub fn rotated(mut size: Size, r: i64) -> Size {
    if r % 2 != 0 {
        size.swap(0, 1)
    }
    size
}
fn offsets([w, h, n]: Size) -> impl Iterator<Item = Size> {
    (0..n).flat_map(move |z| (0..h).flat_map(move |y| (0..w).map(move |x| [x, y, z])))
}
fn flat([w, h, _]: Size, [x, y, z]: Size) -> u32 {
    x + w * (y + h * z)
}
#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
pub enum Command {
    Init {
        size: Size,
        kinds: u16,
        #[serde(default)]
        sizes: Vec<Size>,
        #[serde(default)]
        pipes: BTreeSet<u16>,
        edits: Vec<Placement>,
    },
    Snapshot,
    // Keep the native triple constructor for existing callers.
    #[serde(skip)]
    Edit {
        base: u32,
        edits: Vec<Edit>,
    },
    #[serde(rename = "edit")]
    Place {
        base: u32,
        edits: Vec<Placement>,
    },
    Undo {
        base: u32,
    },
}
impl Command {
    fn normalize(self) -> Self {
        match self {
            Self::Edit { base, edits } => Self::Place {
                base,
                edits: edits
                    .into_iter()
                    .map(|(i, k, m)| Placement(i, k, m, 0))
                    .collect(),
            },
            cmd => cmd,
        }
    }
}
#[derive(Serialize, Debug)]
pub struct Update {
    pub size: Size,
    pub version: u32,
    pub base: Option<u32>,
    pub edits: Vec<Placement>,
    pub undo: bool,
}
#[derive(Default)]
pub struct World {
    size: Size,
    kinds: u16,
    cells: Vec<u16>,
    links: Vec<u8>,
    version: u32,
    history: VecDeque<Vec<Placement>>,
    sizes: Vec<Size>,
    pipes: BTreeSet<u16>,
    owners: Vec<u32>,
    rotations: Vec<u8>,
    // Cells nothing can be built on, such as the resource spots of a factory world.
    blocked: BTreeSet<u32>,
    // The ground: the floor under every cell of the bottom layer as a number from 1,
    // which of those floors are not solid, and the floor a kind asks for. Empty in a
    // world without ground, where none of this is checked.
    floors: Vec<u8>,
    soft: BTreeSet<u8>,
    needs: BTreeMap<u16, u8>,
}
impl World {
    pub fn anchor(&self, i: usize) -> Option<usize> {
        (*self.cells.get(i)? != 0).then(|| self.owners[i] as usize)
    }
    fn extent(&self, k: u16, r: i64) -> Size {
        if k == 0 {
            [1; 3]
        } else {
            rotated(self.sizes[k as usize - 1], r)
        }
    }
    fn footprint(&self, i: usize) -> impl Iterator<Item = usize> {
        let size = self.size;
        offsets(self.extent(self.cells[i], self.rotations[i] as i64))
            .map(move |o| i + flat(size, o) as usize)
    }
    // Keep a cell free of anything built. It has to be empty and stays blocked until the
    // next Init.
    pub fn block(&mut self, i: u32) -> Result<(), &'static str> {
        if self.cells.get(i as usize) != Some(&0) || !self.blocked.insert(i) {
            return Err("spot");
        }
        Ok(())
    }
    // Lay the ground under a world. Whatever already stands has to be allowed where it
    // is, and the ground stays until the next Init.
    pub fn pave(
        &mut self,
        floors: Vec<u8>,
        soft: BTreeSet<u8>,
        needs: BTreeMap<u16, u8>,
    ) -> Result<(), &'static str> {
        let [w, h, _] = self.size;
        if floors.len() != (w * h) as usize || floors.contains(&0) {
            return Err("floor");
        }
        (self.floors, self.soft, self.needs) = (floors, soft, needs);
        for i in 0..self.cells.len() {
            if self.cells[i] != 0 && self.owners[i] as usize == i {
                let extent = self.extent(self.cells[i], self.rotations[i] as i64);
                self.grounded(i as u32, self.cells[i], extent)?;
            }
        }
        Ok(())
    }
    // Whether a kind may stand with this footprint: none of its bottom cells over a
    // floor that is not solid, unless it is the floor the kind asks for, and a kind
    // that asks for a floor has at least one cell on it.
    fn grounded(&self, i: u32, k: u16, extent: Size) -> Result<(), &'static str> {
        if self.floors.is_empty() {
            return Ok(());
        }
        let need = self.needs.get(&k).copied();
        let mut met = need.is_none();
        for o in offsets(extent) {
            // Cells above the bottom layer have no floor.
            let Some(&f) = self.floors.get((i + flat(self.size, o)) as usize) else {
                continue;
            };
            if Some(f) == need {
                met = true
            } else if self.soft.contains(&f) {
                return Err("floor");
            }
        }
        if met {
            Ok(())
        } else {
            Err("ground")
        }
    }
    // Free a cell that was kept clear, once what stood there is gone.
    pub fn unblock(&mut self, i: u32) {
        self.blocked.remove(&i);
    }
    fn validate(&self, edits: &[Placement]) -> Result<(), &'static str> {
        let mut seen = BTreeSet::new();
        if edits.is_empty() {
            return Err("empty");
        }
        let [w, h, _] = self.size;
        for &Placement(i, id, links, r) in edits {
            let a = i as usize;
            let old = *self.cells.get(a).ok_or("bounds")?;
            if id > self.kinds {
                return Err("unknown");
            }
            if !(0..=3).contains(&r) || r != 0 && (id == 0 || self.pipes.contains(&id)) {
                return Err("rot");
            }
            if links > 63 || id == 0 && links != 0 {
                return Err("links");
            }
            if id == 0 {
                if old == 0 {
                    return Err("empty");
                }
                if self.owners[a] != i {
                    return Err("anchor");
                }
            }
            let extent = if id == 0 {
                self.extent(old, self.rotations[a] as i64)
            } else {
                self.extent(id, r)
            };
            let origin = [i % w, i / w % h, i / w / h];
            if (0..3).any(|d| origin[d] + extent[d] > self.size[d]) {
                return Err("bounds");
            }
            let relink = old == id
                && extent == [1; 3]
                && links != self.links[a]
                && r == self.rotations[a] as i64;
            for o in offsets(extent) {
                let j = i + flat(self.size, o);
                if !seen.insert(j) || id != 0 && self.cells[j as usize] != 0 && !relink {
                    return Err("occupied");
                }
                if id != 0 && self.blocked.contains(&j) {
                    return Err("spot");
                }
            }
            if id != 0 {
                self.grounded(i, id, extent)?
            }
        }
        Ok(())
    }
    fn apply(&mut self, edits: &[Placement]) -> Vec<Placement> {
        edits
            .iter()
            .map(|&Placement(i, k, m, r)| {
                let a = i as usize;
                let inverse = Placement(i, self.cells[a], self.links[a], self.rotations[a] as i64);
                let extent = if k == 0 {
                    self.extent(inverse.1, inverse.3)
                } else {
                    self.extent(k, r)
                };
                for o in offsets(extent) {
                    let j = a + flat(self.size, o) as usize;
                    self.cells[j] = k;
                    self.owners[j] = i;
                }
                self.links[a] = m;
                self.rotations[a] = r as u8;
                inverse
            })
            .collect()
    }
    pub fn execute(&mut self, cmd: Command) -> Result<Update, &'static str> {
        use Command::*;
        let cmd = cmd.normalize();
        if let Init {
            size,
            kinds,
            edits,
            mut sizes,
            pipes,
        } = cmd
        {
            if sizes.is_empty() {
                sizes.resize(kinds as usize, [1; 3])
            }
            if sizes.len() != kinds as usize
                || sizes.iter().flatten().any(|x| !(1..=4).contains(x))
                || pipes
                    .iter()
                    .any(|&k| k == 0 || sizes.get(k as usize - 1) != Some(&[1; 3]))
            {
                return Err("size");
            }
            let count = size
                .iter()
                .try_fold(1u32, |n, &x| n.checked_mul(x))
                .filter(|n| (1..=16777216).contains(n))
                .ok_or("size")?;
            let mut next = Self {
                size,
                kinds,
                sizes,
                pipes,
                owners: vec![0; count as usize],
                rotations: vec![0; count as usize],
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
                    .filter(|(i, v)| **v != 0 && self.owners[*i] as usize == *i)
                    .map(|(i, &v)| Placement(i as u32, v, self.links[i], self.rotations[i] as i64))
                    .collect(),
            ),
            Place { base, .. } | Undo { base } if base != self.version => return Err("stale"),
            Place { base, edits } => {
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
            Init { .. } | Edit { .. } => unreachable!(),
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
            sizes: vec![],
            pipes: Default::default(),
            edits: vec![super::Placement(0, 1, 0, 0)],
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
pub mod open;
