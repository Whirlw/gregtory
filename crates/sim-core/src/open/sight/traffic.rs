// How much passes the pipes in sight, for drawing it: worked out from the rounds as they
// run and kept nowhere else.
use super::super::{Block, Carrier, Id, Node, Pos, Round, Sim, COST, PERIOD};
use std::collections::{BTreeMap as Map, BTreeSet as Set};

// Ticks in a window, and how many finished ones add up to a picture. Machines hand over
// whole batches, so a pipe in use may well be empty for a second.
pub const WINDOW: u64 = 20;
const SPAN: u64 = 4;
pub const MOST: usize = 4096;

#[derive(Clone, Copy)]
struct Flow {
    window: u64,
    ins: u8,
    outs: u8,
    qty: u64,
}
#[derive(Default)]
pub struct Traffic {
    // The blocks in sight, each with the tick it came into it.
    blocks: Map<Block, u64>,
    // The domains with a pipe in there.
    domains: Vec<Id>,
    pipes: Map<Pos, Vec<Flow>>,
}
impl Traffic {
    pub fn blocks(&self) -> impl Iterator<Item = Block> + '_ {
        self.blocks.keys().copied()
    }
    pub fn clear(&mut self) {
        *self = Self::default()
    }
    // Look at other blocks. Those that stay in sight keep what was seen of them.
    pub fn watch(&mut self, blocks: impl Iterator<Item = Block>, tick: u64) {
        let old = std::mem::take(&mut self.blocks);
        let since = |b: &Block| old.get(b).copied().unwrap_or(tick);
        self.blocks = blocks.map(|b| (b, since(&b))).collect();
        let blocks = &self.blocks;
        self.pipes.retain(|at, _| blocks.contains_key(&at.block()))
    }
    // Nothing moves any more. What did is not to be shown when something does again.
    pub fn still(&mut self) {
        self.pipes.clear()
    }
    // Find the domains again. `pipes` are all the pipes in sight.
    pub fn join(&mut self, sim: &Sim, pipes: impl Iterator<Item = Pos>) {
        let flow = sim.state.flow();
        let ids: Set<Id> = pipes.filter_map(|at| flow.home(Node::Pipe(at))).collect();
        self.domains = ids.into_iter().collect()
    }
    // The rounds of the tick just done, in the order of their ids.
    pub fn count(&mut self, sim: &Sim, rounds: &[(Id, Round)]) {
        let window = sim.tick() / WINDOW;
        let flow = sim.state.flow();
        for id in &self.domains {
            let Ok(k) = rounds.binary_search_by_key(id, |r| r.0) else {
                continue;
            };
            for m in &rounds[k].1.moves {
                // From the destination back to the source.
                let cells = flow.way(m);
                for (i, &at) in cells.iter().enumerate() {
                    if !self.blocks.contains_key(&at.block()) {
                        continue;
                    }
                    let next = i.checked_sub(1).map_or(m.to.pos, |i| cells[i]);
                    let last = cells.get(i + 1).copied().unwrap_or(m.from.pos);
                    let side = |to: Pos| {
                        let d = (0..6).find(|&d| at.step(d) == Some(to));
                        d.map_or(0, |d| 1 << d)
                    };
                    let list = self.pipes.entry(at).or_default();
                    if list.last().is_none_or(|f| f.window != window) {
                        list.retain(|f| f.window + SPAN >= window);
                        list.push(Flow {
                            window,
                            ins: 0,
                            outs: 0,
                            qty: 0,
                        })
                    }
                    let f = list.last_mut().unwrap();
                    f.ins |= side(last);
                    f.outs |= side(next);
                    f.qty += m.qty as u64
                }
            }
        }
    }
    // Every pipe in these layers that something passed, the way the packets have it, and
    // whether there were too many. Then the ones nearest `center` stay.
    pub fn table(
        &mut self,
        sim: &Sim,
        [low, high]: [u32; 2],
        center: [i64; 2],
    ) -> (Vec<(Pos, u32)>, bool) {
        // The windows that are over, this one not.
        let end = sim.tick() / WINDOW;
        let seen = end.saturating_sub(SPAN)..end;
        self.pipes
            .retain(|_, list| list.last().unwrap().window >= seen.start);
        let (c, space) = (&sim.state.content, sim.state.space());
        let mut all = vec![];
        for (&at, list) in &self.pipes {
            let Some(tube) = space.tube(at).filter(|_| (low..=high).contains(&at.z)) else {
                continue;
            };
            let list = list.iter().filter(|f| seen.contains(&f.window));
            let (ins, outs, qty) = list.fold((0, 0, 0), |(ins, outs, qty), f| {
                (ins | f.ins, outs | f.outs, qty + f.qty)
            });
            if qty == 0 {
                continue;
            }
            let (carrier, rate) = c.machines[tube.kind as usize].pipe.unwrap();
            // Rounds that could be seen: fewer where the block only just came into sight.
            let since = self.blocks[&at.block()].max(seen.start * WINDOW);
            let rounds = (end * WINDOW).saturating_sub(since) / PERIOD as u64;
            // At capacity, give or take one transfer of rounding.
            let full = qty * COST + rate as u64 >= rate as u64 * rounds;
            let code = ins as u32
                | (outs as u32) << 6
                | (1 + full as u32) << 12
                | ((carrier == Carrier::Fluid) as u32) << 14;
            all.push((at, code))
        }
        let cut = all.len() > MOST;
        if cut {
            all.sort_by_key(|&(at, _)| {
                let [x, y] = [at.x as i64 - center[0], at.y as i64 - center[1]];
                (x as i128 * x as i128 + y as i128 * y as i128, at)
            });
            all.truncate(MOST);
            all.sort_unstable()
        }
        (all, cut)
    }
}
