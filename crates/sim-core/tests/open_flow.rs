use serde_json::{json, Value};
use sim_core::factory::{live::Live, Registry, Scenario};
use sim_core::open::{
    self, survey, Carrier, Cell, Changes, Domain, Face, Flow, Goods, Group, Id, Layout, Meter,
    Node, Pace, Port, Pos, Res, Round, Store, BURST, PERIOD,
};
use std::collections::{BTreeMap, BTreeSet, HashMap};

// Link bits and faces: east, south, west, north, up, down.
const E: u8 = 1;
const S: u8 = 2;
const W: u8 = 4;
const N: u8 = 8;
const EAST: u8 = 0;
const WEST: u8 = 2;
const IN: u8 = 1;
const OUT: u8 = 2;
const BOTH: u8 = 3;
const A: Res = 1;
const B: Res = 2;
const C: Res = 3;
const WATER: Res = 9;

// The smallest world the rules can run on. Everything is kept in hash maps on purpose:
// nothing may depend on the order they are walked in.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Slot {
    res: Res,
    cap: u32,
    stock: u32,
    reserved: u32,
}
#[derive(Clone, Debug, PartialEq, Eq)]
struct End {
    fixed: Option<u16>,
    mode: u8,
    rate: u32,
    credit: u64,
    served: Option<Port>,
}
#[derive(Clone, Default, Debug, PartialEq, Eq)]
struct Machine {
    cells: Vec<Pos>,
    slots: Vec<Slot>,
    ends: HashMap<(Pos, u8), End>,
    takes: Option<BTreeSet<Res>>,
    gives: Option<BTreeSet<Res>>,
}
#[derive(Clone, Debug, PartialEq, Eq)]
struct Tube {
    carrier: Carrier,
    links: u8,
    rate: u32,
    credit: u64,
}
#[derive(Clone, Default, Debug, PartialEq, Eq)]
struct Bench {
    machines: HashMap<Id, Machine>,
    at: HashMap<Pos, Id>,
    tubes: HashMap<Pos, Tube>,
}
impl Bench {
    fn end(&self, p: Port) -> &End {
        &self.machines[&p.id].ends[&(p.pos, p.face)]
    }
    fn end_mut(&mut self, p: Port) -> &mut End {
        let m = self.machines.get_mut(&p.id).unwrap();
        m.ends.get_mut(&(p.pos, p.face)).unwrap()
    }
    fn nodes(&self) -> Vec<Node> {
        let machines = self.machines.keys().map(|&id| Node::Machine(id));
        machines
            .chain(self.tubes.keys().map(|&p| Node::Pipe(p)))
            .collect()
    }
}
impl Layout for Bench {
    fn cell(&self, at: Pos) -> Cell {
        if let Some(t) = self.tubes.get(&at) {
            Cell::Pipe {
                carrier: t.carrier,
                links: t.links,
            }
        } else {
            self.at
                .get(&at)
                .map_or(Cell::Empty, |&id| Cell::Machine(id))
        }
    }
    fn face(&self, at: Pos, face: u8) -> Option<Face> {
        let m = &self.machines[self.at.get(&at)?];
        let e = m.ends.get(&(at, face))?;
        let fluid = e.fixed.is_some_and(|k| m.slots[k as usize].res == WATER);
        Some(Face {
            mode: e.mode,
            carrier: if fluid { Carrier::Fluid } else { Carrier::Item },
        })
    }
    fn moved(&self, at: Pos, face: u8, out: bool) -> Vec<(u16, Res)> {
        let m = &self.machines[&self.at[&at]];
        let e = &m.ends[&(at, face)];
        let slots: Vec<_> = m.slots.iter().map(|s| (s.res, s.res == WATER)).collect();
        open::moved(
            &slots,
            e.fixed,
            e.mode,
            out,
            m.takes.as_ref(),
            m.gives.as_ref(),
        )
    }
    fn faces(&self, id: Id) -> Vec<(Pos, u8)> {
        let m = self.machines.get(&id);
        m.map_or(vec![], |m| m.ends.keys().copied().collect())
    }
}
impl Goods for Bench {
    fn stock(&self, id: Id, slot: u16) -> u32 {
        self.machines[&id].slots[slot as usize].stock
    }
    fn space(&self, id: Id, slot: u16) -> u32 {
        let s = &self.machines[&id].slots[slot as usize];
        s.cap - s.stock - s.reserved
    }
    fn port(&self, port: Port) -> Meter {
        let e = self.end(port);
        Meter {
            rate: e.rate,
            credit: e.credit,
        }
    }
    fn pipe(&self, at: Pos) -> Meter {
        let t = &self.tubes[&at];
        Meter {
            rate: t.rate,
            credit: t.credit,
        }
    }
    fn served(&self, port: Port) -> Option<Port> {
        self.end(port).served
    }
}
impl Store for Bench {
    fn take(&mut self, id: Id, slot: u16, qty: u32) {
        let s = &mut self.machines.get_mut(&id).unwrap().slots[slot as usize];
        assert!(qty != 0 && s.stock >= qty);
        s.stock -= qty
    }
    fn give(&mut self, id: Id, slot: u16, qty: u32) {
        let s = &mut self.machines.get_mut(&id).unwrap().slots[slot as usize];
        s.stock += qty;
        assert!(qty != 0 && s.stock + s.reserved <= s.cap)
    }
    fn set_port(&mut self, port: Port, credit: u64) {
        let e = self.end_mut(port);
        assert!(credit != e.credit && credit <= e.rate as u64 * BURST);
        e.credit = credit
    }
    fn set_pipe(&mut self, at: Pos, credit: u64) {
        let t = self.tubes.get_mut(&at).unwrap();
        assert!(credit != t.credit && credit <= t.rate as u64 * BURST);
        t.credit = credit
    }
    fn set_served(&mut self, port: Port, to: Port) {
        let e = self.end_mut(port);
        assert!(e.served != Some(to));
        e.served = Some(to)
    }
}

// One thing to build. A scenario is a list of them, so it can be built in any order.
#[derive(Clone)]
enum Op {
    // Cells, slots as resource, capacity and stock, ends as cell, face, mode, resource
    // and rate.
    Machine(
        Vec<Pos>,
        Vec<(Res, u32, u32)>,
        Vec<(Pos, u8, u8, Option<Res>, u32)>,
    ),
    Tube(Pos, Carrier, u8, u32),
}
fn p(x: i32, y: i32) -> Pos {
    Pos::new(x, y, 0)
}
fn boxed(at: Pos, slots: &[(Res, u32, u32)], ends: &[(u8, u8, Option<Res>, u32)]) -> Op {
    let ends = ends.iter().map(|&(f, m, r, rate)| (at, f, m, r, rate));
    Op::Machine(vec![at], slots.to_vec(), ends.collect())
}
fn tube(at: Pos, links: u8, rate: u32) -> Op {
    Op::Tube(at, Carrier::Item, links, rate)
}
fn moved_by(ops: Vec<Op>, dx: i64, dy: i64) -> Vec<Op> {
    let f = |at: Pos| at.shift([dx, dy, 0]).unwrap();
    ops.into_iter()
        .map(|op| match op {
            Op::Machine(cells, slots, ends) => Op::Machine(
                cells.into_iter().map(f).collect(),
                slots,
                ends.into_iter()
                    .map(|(at, a, b, c, d)| (f(at), a, b, c, d))
                    .collect(),
            ),
            Op::Tube(at, a, b, c) => Op::Tube(f(at), a, b, c),
        })
        .collect()
}

#[derive(Default)]
struct Sim {
    bench: Bench,
    flow: Flow,
    ids: u64,
    tick: u64,
    dirty: Vec<Node>,
    // Survey the whole world on every change, where the default names only what changed.
    whole: bool,
    // Let idle domains go to sleep. Most of what is tried here is about the rounds
    // themselves and keeps every domain awake.
    sleepy: bool,
}
fn due(d: &Domain) -> u64 {
    match d.pace {
        Pace::Due(tick) => tick,
        Pace::Asleep { .. } => panic!("asleep"),
    }
}
impl Sim {
    fn of(ops: &[Op]) -> Self {
        let mut sim = Self::default();
        sim.build(ops);
        sim
    }
    fn build(&mut self, ops: &[Op]) {
        for op in ops {
            match op.clone() {
                Op::Machine(cells, slots, ends) => {
                    self.ids += 1;
                    let id = Id(self.ids);
                    let res: Vec<Res> = slots.iter().map(|s| s.0).collect();
                    let m = Machine {
                        slots: slots
                            .into_iter()
                            .map(|(res, cap, stock)| Slot {
                                res,
                                cap,
                                stock,
                                reserved: 0,
                            })
                            .collect(),
                        ends: ends
                            .into_iter()
                            .map(|(at, face, mode, r, rate)| {
                                let fixed =
                                    r.map(|r| res.iter().position(|&q| q == r).unwrap() as u16);
                                let end = End {
                                    fixed,
                                    mode,
                                    rate,
                                    credit: 0,
                                    served: None,
                                };
                                ((at, face), end)
                            })
                            .collect(),
                        cells: cells.clone(),
                        ..Default::default()
                    };
                    for c in cells {
                        assert!(self.bench.at.insert(c, id).is_none());
                    }
                    self.bench.machines.insert(id, m);
                    self.dirty.push(Node::Machine(id))
                }
                Op::Tube(at, carrier, links, rate) => {
                    let t = Tube {
                        carrier,
                        links,
                        rate,
                        credit: 0,
                    };
                    assert!(self.bench.tubes.insert(at, t).is_none());
                    self.dirty.push(Node::Pipe(at))
                }
            }
        }
    }
    fn id(&self, at: Pos) -> Id {
        self.bench.at[&at]
    }
    fn machine(&mut self, at: Pos) -> &mut Machine {
        let id = self.id(at);
        self.dirty.push(Node::Machine(id));
        self.bench.machines.get_mut(&id).unwrap()
    }
    fn cut(&mut self, at: Pos) {
        self.bench.tubes.remove(&at).unwrap();
        self.dirty.push(Node::Pipe(at))
    }
    fn raze(&mut self, at: Pos) {
        let id = self.id(at);
        for c in self.bench.machines.remove(&id).unwrap().cells {
            self.bench.at.remove(&c);
        }
        self.dirty.push(Node::Machine(id))
    }
    fn sync(&mut self) -> Changes {
        let seeds = if self.whole {
            self.dirty.clear();
            self.bench.nodes()
        } else {
            std::mem::take(&mut self.dirty)
        };
        if !self.sleepy {
            self.flow.restless()
        }
        let ids = &mut self.ids;
        let changes = self.flow.refresh(&self.bench, seeds, self.tick, || {
            *ids += 1;
            Id(*ids)
        });
        // What was brought up to date is what a survey of everything finds.
        let audit = self.flow.audit(&self.bench, self.bench.nodes());
        audit.unwrap_or_else(|why| panic!("{why}"));
        changes
    }
    fn domains(&self) -> Vec<(Id, Domain, Group)> {
        let all = self.flow.domains();
        all.map(|(id, d)| (id, d, self.flow.group(id).unwrap()))
            .collect()
    }
    fn total(&self) -> BTreeMap<Res, u64> {
        let mut sum = BTreeMap::new();
        for s in self.bench.machines.values().flat_map(|m| &m.slots) {
            *sum.entry(s.res).or_default() += s.stock as u64
        }
        sum
    }
    // One tick. Nothing may appear or vanish in it.
    fn step(&mut self) -> Vec<Round> {
        if !self.dirty.is_empty() {
            self.sync();
        }
        if !self.sleepy {
            self.flow.restless()
        }
        let before = self.total();
        self.tick += 1;
        let rounds = self.flow.step(self.tick, &mut self.bench);
        assert_eq!(self.total(), before);
        rounds.into_iter().map(|(_, r)| r).collect()
    }
    fn run(&mut self, n: u32) {
        for _ in 0..n {
            self.step();
        }
    }
    // The units delivered in the next `n` ticks, as source cell, destination cell, count.
    fn sent(&mut self, n: u32) -> Vec<(Pos, Pos, u32)> {
        let rounds = (0..n).flat_map(|_| self.step()).collect::<Vec<_>>();
        let moves = rounds.iter().flat_map(|r| &r.moves);
        moves.map(|m| (m.from.pos, m.to.pos, m.qty)).collect()
    }
    fn stock(&self, at: Pos, res: Res) -> u32 {
        let m = &self.bench.machines[&self.id(at)];
        m.slots.iter().find(|s| s.res == res).unwrap().stock
    }
    // Everything that decides the future of the cells `keep` picks, without any id.
    fn state(&self, keep: impl Fn(Pos) -> bool) -> Vec<String> {
        let face = |p: Option<Port>| p.map(|p| (p.pos, p.face));
        let mut out = vec![];
        for m in self.bench.machines.values().filter(|m| keep(m.cells[0])) {
            let slots: Vec<_> = m.slots.iter().map(|s| (s.res, s.stock)).collect();
            let ends: BTreeMap<_, _> = m
                .ends
                .iter()
                .map(|(k, e)| (k, (e.credit, face(e.served))))
                .collect();
            let first = m.cells.iter().min().unwrap();
            out.push(format!("{:?}", (first, slots, ends)))
        }
        for (at, t) in self.bench.tubes.iter().filter(|(at, _)| keep(**at)) {
            out.push(format!("{:?}", (at, t.credit)))
        }
        for (_, d, g) in self.domains().into_iter().filter(|(_, _, g)| keep(g.key())) {
            out.push(format!("{:?}", (g.key(), face(d.next), d.pace)))
        }
        out.sort();
        out
    }
}

// Two sources and two sinks on one trunk that passes one unit a round. With a tail, a
// third box is fed from the second sink.
fn fork(tail: bool) -> Vec<Op> {
    let mut ops = vec![
        boxed(p(0, 0), &[(A, 100, 30)], &[(EAST, OUT, Some(A), 50)]),
        boxed(p(0, 2), &[(A, 100, 50)], &[(EAST, OUT, Some(A), 50)]),
        tube(p(1, 0), W | S, 5),
        tube(p(1, 1), N | S | E, 5),
        tube(p(1, 2), W | N, 5),
        tube(p(2, 1), W | E, 5),
        tube(p(3, 1), W | E, 5),
        tube(p(4, 1), W | N | S, 5),
        tube(p(4, 0), S | E, 5),
        tube(p(4, 2), N | E, 5),
        boxed(p(5, 0), &[(A, 20, 0)], &[(WEST, IN, Some(A), 50)]),
    ];
    if tail {
        ops.extend([
            boxed(
                p(5, 2),
                &[(A, 100, 0)],
                &[(WEST, IN, Some(A), 50), (EAST, OUT, Some(A), 7)],
            ),
            tube(p(6, 2), W | E, 10),
            boxed(p(7, 2), &[(A, 12, 0)], &[(WEST, IN, Some(A), 50)]),
        ])
    } else {
        ops.push(boxed(p(5, 2), &[(A, 100, 0)], &[(WEST, IN, Some(A), 50)]))
    }
    ops
}
// A source and a sink joined by a ring of two branches.
fn ring() -> Vec<Op> {
    vec![
        boxed(p(0, 1), &[(A, 100, 60)], &[(EAST, OUT, Some(A), 50)]),
        tube(p(1, 1), W | N | S, 10),
        tube(p(1, 0), S | E, 5),
        tube(p(2, 0), W | E, 5),
        tube(p(3, 0), W | S, 5),
        tube(p(1, 2), N | E, 5),
        tube(p(2, 2), W | E, 5),
        tube(p(3, 2), W | N, 5),
        tube(p(3, 1), N | S | E, 10),
        boxed(p(4, 1), &[(A, 100, 0)], &[(WEST, IN, Some(A), 50)]),
    ]
}
// Two boxes that both send and take through one pipe.
fn duel() -> Vec<Op> {
    vec![
        boxed(p(0, 0), &[(A, 100, 10)], &[(EAST, BOTH, Some(A), 5)]),
        tube(p(1, 0), W | E, 5),
        boxed(p(2, 0), &[(A, 100, 10)], &[(WEST, BOTH, Some(A), 5)]),
    ]
}
// Three boxes in a row, each open to any item.
fn chain() -> Vec<Op> {
    let any = [(WEST, IN, None, 20), (EAST, OUT, None, 20)];
    let empty = [(A, 20, 0), (B, 20, 0), (C, 20, 0)];
    vec![
        boxed(p(0, 0), &[(A, 20, 6), (B, 20, 4), (C, 20, 3)], &any),
        tube(p(1, 0), W | E, 20),
        boxed(p(2, 0), &empty, &any),
        tube(p(3, 0), W | E, 20),
        boxed(p(4, 0), &empty, &any),
    ]
}

#[test]
fn nothing_received_in_a_round_leaves_in_it() {
    let mut f = Sim::of(&[
        boxed(p(0, 0), &[(A, 100, 10)], &[(EAST, OUT, Some(A), 50)]),
        tube(p(1, 0), W | E, 50),
        boxed(
            p(2, 0),
            &[(A, 100, 0)],
            &[(WEST, IN, Some(A), 50), (EAST, OUT, Some(A), 50)],
        ),
        tube(p(3, 0), W | E, 50),
        boxed(p(4, 0), &[(A, 100, 0)], &[(WEST, IN, Some(A), 50)]),
    ]);
    // A new domain runs its first round a full period after it was made.
    f.run(PERIOD - 1);
    assert_eq!(f.stock(p(0, 0), A), 10);
    f.run(1);
    let held = |f: &Sim| [0, 2, 4].map(|x| f.stock(p(x, 0), A));
    assert_eq!(held(&f), [0, 10, 0]);
    f.run(PERIOD);
    assert_eq!(held(&f), [0, 0, 10]);
}
#[test]
fn a_shared_pipe_pays_once_and_turns_are_fair() {
    let mut f = Sim::of(&fork(false));
    let (s1, s2, d1, d2) = (p(0, 0), p(0, 2), p(5, 0), p(5, 2));
    // Four routes run through the trunk, and one unit a round is all it passes.
    let rounds: Vec<_> = (0..8).map(|_| f.sent(PERIOD)).collect();
    let trunk = |r: &Vec<(Pos, Pos, u32)>| r.iter().filter(|m| m.0.x == 0).count();
    assert!(rounds.iter().all(|r| trunk(r) == 1));
    let first: Vec<_> = rounds.iter().map(|r| r[0]).collect();
    // Sources take turns by the domain's cursor, and each source goes round its sinks.
    assert_eq!(
        first,
        [
            (s1, d1, 1),
            (s2, d1, 1),
            (s1, d2, 1),
            (s2, d2, 1),
            (s1, d1, 1),
            (s2, d1, 1),
            (s1, d2, 1),
            (s2, d2, 1)
        ]
    );
    assert_eq!(f.bench.tubes[&p(2, 1)].credit, 0);
    // A pipe off the trunk keeps what it did not use, up to its limit.
    assert_eq!(f.bench.tubes[&p(1, 0)].credit, 20);
}
#[test]
fn a_missing_cursor_moves_to_the_next_source_and_wraps() {
    let from = |y| boxed(p(0, y), &[(A, 100, 50)], &[(EAST, OUT, Some(A), 50)]);
    let mut f = Sim::of(&[
        from(0),
        from(1),
        from(2),
        tube(p(1, 0), W | S, 5),
        tube(p(1, 1), W | N | S | E, 5),
        tube(p(1, 2), W | N, 5),
        tube(p(2, 1), W | E, 5),
        boxed(p(3, 1), &[(A, 100, 0)], &[(WEST, IN, Some(A), 50)]),
    ]);
    let next = |f: &Sim| f.domains().into_iter().next().unwrap().1.next.unwrap().pos;
    let sender = |f: &mut Sim| f.sent(PERIOD)[0].0;
    assert_eq!(sender(&mut f), p(0, 0));
    assert_eq!(next(&f), p(0, 1));
    // The face the cursor names is taken down: the one after it is next.
    f.raze(p(0, 1));
    assert_eq!(sender(&mut f), p(0, 2));
    assert_eq!(next(&f), p(0, 0));
    assert_eq!(sender(&mut f), p(0, 0));
    assert_eq!(next(&f), p(0, 2));
    // Nothing comes after the last face, so the first one is next.
    f.raze(p(0, 2));
    assert_eq!(sender(&mut f), p(0, 0));
    assert_eq!(next(&f), p(0, 0));
    assert_eq!(f.domains().into_iter().count(), 1);
}
#[test]
fn a_full_destination_does_not_hold_up_the_others() {
    let mut f = Sim::of(&[
        boxed(p(0, 1), &[(A, 100, 50)], &[(EAST, OUT, Some(A), 50)]),
        tube(p(1, 1), W | N | S, 50),
        tube(p(1, 0), S | E, 50),
        tube(p(1, 2), N | E, 50),
        boxed(p(2, 0), &[(A, 10, 5)], &[(WEST, IN, Some(A), 50)]),
        boxed(p(2, 2), &[(A, 100, 0)], &[(WEST, IN, Some(A), 50)]),
    ]);
    // Room a running batch has reserved is not room.
    f.machine(p(2, 0)).slots[0].reserved = 5;
    for round in 1..=5 {
        f.run(PERIOD);
        assert_eq!(f.stock(p(2, 0), A), 5);
        assert_eq!(f.stock(p(2, 2), A), 10 * round);
    }
}
#[test]
fn a_face_open_to_any_item_moves_what_the_recipes_say() {
    let mut ops = chain();
    ops.truncate(4);
    ops.push(boxed(
        p(4, 0),
        &[(A, 20, 0), (B, 20, 0), (C, 20, 0)],
        &[(WEST, IN, None, 20)],
    ));
    let mut f = Sim::of(&ops);
    // The middle one has recipes: A to B and B to C.
    let mill = f.machine(p(2, 0));
    mill.takes = Some(BTreeSet::from([A, B]));
    mill.gives = Some(BTreeSet::from([B, C]));
    mill.slots[2].stock = 2;
    let held = |f: &Sim, x| [A, B, C].map(|r| f.stock(p(x, 0), r));
    // Four units a round share the face's credit, in the order of the slots.
    f.run(PERIOD);
    assert_eq!(held(&f, 0), [2, 4, 3]);
    f.run(PERIOD);
    assert_eq!(held(&f, 0), [0, 2, 3]);
    f.run(10 * PERIOD);
    // It takes A and B in, and sends out only C: B is given and taken again.
    assert_eq!(held(&f, 0), [0, 0, 3]);
    assert_eq!(held(&f, 2), [6, 4, 0]);
    assert_eq!(held(&f, 4), [0, 0, 2]);
}
#[test]
fn the_slots_a_face_moves() {
    let slots = [(A, false), (B, false), (WATER, true), (C, false)];
    let (takes, gives) = (BTreeSet::from([A, B]), BTreeSet::from([B, C]));
    let m = |fixed, mode, out, recipes: bool| {
        let (t, g) = (recipes.then_some(&takes), recipes.then_some(&gives));
        let list = open::moved(&slots, fixed, mode, out, t, g);
        list.into_iter().map(|(k, _)| k).collect::<Vec<_>>()
    };
    assert_eq!(m(Some(2), BOTH, true, true), [2]);
    assert_eq!(m(Some(2), IN, true, true), [0u16; 0]);
    // A store moves every item both ways, and never a fluid.
    assert_eq!(m(None, BOTH, true, false), [0, 1, 3]);
    assert_eq!(m(None, BOTH, false, false), [0, 1, 3]);
    assert_eq!(m(None, BOTH, false, true), [0, 1]);
    assert_eq!(m(None, BOTH, true, true), [3]);
    assert_eq!(m(None, OUT, false, true), [0u16; 0]);
}
#[test]
fn two_way_faces_contend_for_one_round() {
    let mut f = Sim::of(&duel());
    let (a, b) = (p(0, 0), p(2, 0));
    // Both would send, and the faces and the pipe pay for one unit: the cursor decides.
    assert_eq!(f.sent(PERIOD), [(a, b, 1)]);
    assert_eq!((f.stock(a, A), f.stock(b, A)), (9, 11));
    assert_eq!(f.sent(PERIOD), [(b, a, 1)]);
    assert_eq!((f.stock(a, A), f.stock(b, A)), (10, 10));
    assert_eq!(f.sent(PERIOD), [(a, b, 1)]);
}
// Force more active sources than fit in the cache. The grid and the raised
// ring share a long feed, with several equal-length paths through the grid.
#[test]
fn changing_a_large_patch_matches_every_path_and_round() {
    let mut ops = vec![];
    let mut spots = vec![];
    for x in -90..=14 {
        for y in 0..=8 {
            if x < 0 && y != 0 {
                continue;
            }
            spots.push(p(x, y));
            if x >= 0 && (x == 0 || x == 14 || y == 0 || y == 8) {
                spots.push(Pos::new(x, y, 1));
            }
        }
    }
    for (i, &at) in spots.iter().enumerate() {
        ops.push(tube(at, 63, [2, 5, 13, 36][i % 4]));
    }
    for i in 0..27 {
        let x = -90 + i * 4;
        let items = [(A, 400, 190), (B, 400, 133), (C, 400, 30)];
        let fixed = (i % 4 == 0).then_some(B);
        ops.push(boxed(p(x, -1), &items, &[(1, OUT, fixed, 2 + i as u32)]));
    }
    for i in 0..15 {
        let items = [(C, 400, 0), (A, 400, 0), (B, 400, 0)];
        let fixed = (i % 3 == 0).then_some(C);
        ops.push(boxed(p(i, 9), &items, &[(3, IN, fixed, 1 + i as u32)]));
    }
    // These destinations keep both halves busy even when the feed is cut.
    for x in (-90..0).step_by(9) {
        ops.push(boxed(
            p(x, 1),
            &[(B, 500, 0), (A, 500, 0)],
            &[(3, IN, None, 17)],
        ));
    }
    let mut sim = Sim::of(&ops);
    let mut seed = 1729u64;
    let mut moved = 0;
    let mut bypasses = 0;
    let mut removed = vec![];
    for turn in 0..36 {
        seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1);
        let n = (seed >> 32) as usize;
        if turn != 0 {
            if turn % 3 == 0 || removed.len() == 3 {
                let at = removed.swap_remove(n % removed.len());
                sim.build(&[tube(at, 63, 1 + (n % 25) as u32)]);
            } else {
                let mut i = n % spots.len();
                while !sim.bench.tubes.contains_key(&spots[i]) {
                    i = (i + 1) % spots.len()
                }
                sim.cut(spots[i]);
                removed.push(spots[i]);
            }
        }
        sim.sync();
        let groups = survey(&sim.bench, sim.bench.nodes());
        if turn == 0 {
            assert!(groups[0].sources.len() > 16)
        }
        let mut expected = sim.bench.clone();
        let mut rounds = BTreeMap::new();
        for g in &groups {
            let id = sim.flow.home(g.nodes().next().unwrap()).unwrap();
            let mut domain = sim.flow.domain(id).unwrap();
            assert_eq!(due(&domain), sim.tick + 4);
            assert_eq!(&sim.flow.group(id).unwrap(), g);
            for source in &g.sources {
                bypasses += source
                    .routes
                    .windows(2)
                    .filter(|w| w[0].to == w[1].to)
                    .count();
            }
            let r = open::settle(g, &mut domain, &expected);
            r.commit(&mut expected);
            rounds.insert(id, (r, domain.next, g));
        }
        sim.tick += 4;
        let got = sim.flow.step(sim.tick, &mut sim.bench);
        assert!(got.iter().map(|(id, _)| id).eq(rounds.keys()));
        for (id, round) in got {
            let (want, next, g) = rounds.remove(&id).unwrap();
            assert_eq!(round, want, "turn {turn}");
            assert_eq!(sim.flow.domain(id).unwrap().next, next);
            assert_eq!(&sim.flow.group(id).unwrap(), g);
            for m in &round.moves {
                let s = g.sources.iter().find(|s| s.port == m.from).unwrap();
                assert_eq!(sim.flow.way(m), s.routes[m.way as usize].cells);
                moved += 1;
            }
        }
        assert_eq!(sim.bench, expected);
    }
    assert!(moved > 100 && bypasses > 0);
}

// Without a loop all sources share one tree and one list of destinations. Most machines
// here send and take on the same line, many of them through two faces of it, so the places
// of their own faces come out of the list on both sides of where a turn starts.
#[test]
fn a_patch_without_loops_matches_every_path_and_round() {
    let mut ops = vec![];
    let mut spots = vec![];
    for x in 0..48 {
        spots.push(p(x, 0));
        if x % 6 == 5 {
            spots.extend((1..5).map(|y| p(x, -y)))
        }
    }
    for (i, &at) in spots.iter().enumerate() {
        ops.push(tube(at, 63, [3, 8, 20][i % 3]));
    }
    for i in 0..24 {
        let (x, rate) = (i * 2, 2 + i as u32 % 7);
        let slots = vec![
            (A, 60, 7 * (i as u32 % 4)),
            (B, 60, 11 * (i as u32 % 3)),
            (C, 60, 5),
        ];
        let fixed = [None, Some(A), None, Some(B)][i as usize % 4];
        let second = if i % 3 == 0 { IN } else { BOTH };
        let ends = vec![
            (p(x, 1), 3, BOTH, fixed, rate),
            (p(x + 1, 1), 3, second, None, 9),
        ];
        ops.push(Op::Machine(vec![p(x, 1), p(x + 1, 1)], slots, ends));
    }
    let mut sim = Sim::of(&ops);
    let (mut seed, mut moved, mut onward) = (99u64, 0, 0);
    for turn in 0..60 {
        seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1);
        let at = spots[(seed >> 32) as usize % spots.len()];
        if turn % 5 == 4 {
            match sim.bench.tubes.contains_key(&at) {
                true => sim.cut(at),
                false => sim.build(&[tube(at, 63, 6)]),
            }
        }
        sim.sync();
        let groups = survey(&sim.bench, sim.bench.nodes());
        let mut expected = sim.bench.clone();
        let mut rounds = BTreeMap::new();
        for g in &groups {
            let id = sim.flow.home(g.nodes().next().unwrap()).unwrap();
            let mut domain = sim.flow.domain(id).unwrap();
            let r = open::settle(g, &mut domain, &expected);
            r.commit(&mut expected);
            rounds.insert(id, (r, g));
        }
        sim.tick += 4;
        for (id, round) in sim.flow.step(sim.tick, &mut sim.bench) {
            let (want, g) = &rounds[&id];
            assert_eq!(&round, want, "turn {turn}");
            for m in &round.moves {
                let s = g.sources.iter().find(|s| s.port == m.from).unwrap();
                assert_eq!(sim.flow.way(m), s.routes[m.way as usize].cells);
                onward += usize::from(m.to > m.from);
                moved += 1;
            }
        }
        assert_eq!(sim.bench, expected);
    }
    assert!(moved > 100 && onward > 20 && onward < moved);
}

#[test]
fn a_ring_carries_over_both_branches() {
    let mut f = Sim::of(&ring());
    f.sync();
    let (_, _, g) = f.domains().into_iter().next().unwrap();
    let routes = &g.sources[0].routes;
    assert_eq!(routes.len(), 2);
    assert_eq!(routes[0].to, routes[1].to);
    // The direct route is the one the search finds first, by the south.
    assert!(routes[0].cells.contains(&p(2, 2)) && routes[1].cells.contains(&p(2, 0)));
    // Each branch passes one unit a round.
    assert_eq!(f.sent(PERIOD).iter().map(|m| m.2).sum::<u32>(), 2);
    assert_eq!(f.sent(PERIOD).iter().map(|m| m.2).sum::<u32>(), 2);
    f.cut(p(2, 0));
    f.sync();
    assert_eq!(
        f.domains().into_iter().next().unwrap().2.sources[0]
            .routes
            .len(),
        1
    );
    assert_eq!(f.sent(PERIOD).iter().map(|m| m.2).sum::<u32>(), 1);
    assert_eq!(f.stock(p(4, 1), A), 5);
}
#[test]
fn machines_side_by_side_connect_and_none_feeds_itself() {
    let mut f = Sim::of(&[
        boxed(p(0, 0), &[(A, 100, 10)], &[(EAST, OUT, Some(A), 50)]),
        boxed(p(1, 0), &[(A, 100, 0)], &[(WEST, IN, Some(A), 50)]),
        // Its own output led back to its own input.
        boxed(
            p(0, 5),
            &[(A, 100, 10)],
            &[(EAST, OUT, Some(A), 50), (WEST, IN, Some(A), 50)],
        ),
        tube(p(1, 5), W | S, 50),
        tube(p(1, 6), N | W, 50),
        tube(p(0, 6), E | W, 50),
        tube(p(-1, 6), E | N, 50),
        tube(p(-1, 5), S | E, 50),
        // Two outputs facing each other are not connected.
        boxed(p(0, 9), &[(A, 100, 10)], &[(EAST, OUT, Some(A), 50)]),
        boxed(p(1, 9), &[(A, 100, 0)], &[(WEST, OUT, Some(A), 50)]),
    ]);
    assert_eq!(f.sent(PERIOD), [(p(0, 0), p(1, 0), 10)]);
    let sources: Vec<_> = f
        .domains()
        .into_iter()
        .map(|(_, _, g)| g.sources.len())
        .collect();
    assert_eq!(sources, [1, 0, 0, 0]);
    f.run(5 * PERIOD);
    assert_eq!(f.stock(p(0, 5), A), 10);
    // Pipes that carry nothing fill up to their limit.
    assert_eq!(f.bench.tubes[&p(0, 6)].credit, 250);
}
#[test]
fn pipes_carry_one_kind_and_wide_machines_join_their_networks() {
    let wide = Op::Machine(
        vec![p(2, 0), p(3, 0)],
        vec![(WATER, 100, 0), (A, 100, 40)],
        vec![
            (p(2, 0), WEST, IN, Some(WATER), 50),
            (p(3, 0), EAST, OUT, Some(A), 50),
            (p(3, 0), 1, IN, Some(WATER), 50),
        ],
    );
    let mut f = Sim::of(&[
        boxed(
            p(0, 0),
            &[(WATER, 100, 30)],
            &[(EAST, OUT, Some(WATER), 50)],
        ),
        Op::Tube(p(1, 0), Carrier::Fluid, W | E, 50),
        wide,
        tube(p(4, 0), W | E, 50),
        boxed(p(5, 0), &[(A, 100, 0)], &[(WEST, IN, Some(A), 50)]),
        // An item pipe towards a fluid port connects nothing.
        tube(p(3, 1), N | S, 50),
        boxed(p(3, 2), &[(WATER, 100, 30)], &[(3, OUT, Some(WATER), 50)]),
    ]);
    f.run(PERIOD);
    assert_eq!(f.stock(p(2, 0), WATER), 10);
    assert_eq!(f.stock(p(5, 0), A), 10);
    // The wide machine makes one domain of both its networks. The stray pipe and the
    // box behind it are domains of their own.
    let sizes: Vec<_> = f
        .domains()
        .into_iter()
        .map(|(_, _, g)| (g.machines.len(), g.pipes.len()))
        .collect();
    assert_eq!(sizes, [(3, 2), (0, 1), (1, 0)]);
    assert_eq!(f.stock(p(3, 2), WATER), 30);
}

// A second factory a hundred thousand cells away that never stops changing.
fn far() -> Vec<Op> {
    let mut ops = moved_by(fork(true), 100_000, -100_000);
    ops.extend(moved_by(duel(), 100_000, -99_990));
    ops
}
fn churn(f: &mut Sim, t: u32) {
    let at = |x: i32, y: i32| p(100_000 + x, -100_000 + y);
    if t % 3 == 0 {
        if f.bench.tubes.contains_key(&at(3, 1)) {
            f.cut(at(3, 1))
        } else {
            f.build(&[tube(at(3, 1), W | E, 5)])
        }
    }
    if t % 7 == 0 {
        // Another sink on the far trunk, and with it more routes for every source there.
        let k = (t / 7) as i32;
        f.build(&[
            tube(at(5 + k, -1), if k == 0 { S | E } else { W | E }, 5),
            boxed(at(5 + k, -2), &[(A, 9, 0)], &[(1, IN, Some(A), 50)]),
        ]);
        if k > 0 {
            f.cut(at(4 + k, -1));
            f.build(&[tube(at(4 + k, -1), W | E | N, 5)]);
        }
    }
    if t % 11 == 5 {
        let spot = at(0, 20 + t as i32);
        f.build(&[
            boxed(spot, &[(A, 50, 20)], &[(EAST, OUT, Some(A), 5)]),
            boxed(
                spot.step(EAST).unwrap(),
                &[(A, 50, 0)],
                &[(WEST, IN, Some(A), 5)],
            ),
        ]);
    }
    if t % 11 == 9 {
        f.raze(at(0, 16 + t as i32))
    }
}
fn here() -> Vec<Op> {
    let mut ops = moved_by(fork(true), -40, -7);
    ops.extend(moved_by(ring(), -33, 30));
    ops.extend(moved_by(duel(), -1, -1));
    ops
}
#[test]
fn a_factory_runs_the_same_alone_and_beside_another() {
    let near = |at: Pos| at.x < 50_000;
    let mut alone = Sim::of(&here());
    // Built after the other factory, so every id here is larger than every id there.
    let mut late = Sim::of(&far());
    late.build(&here());
    // Built first, and the whole world surveyed again on every change.
    let mut early = Sim::of(&here());
    early.build(&far());
    early.whole = true;
    let mut busy = 0;
    for t in 0..600 {
        for f in [&mut late, &mut early] {
            churn(f, t);
            busy += f.step().iter().filter(|r| !r.moves.is_empty()).count();
        }
        alone.step();
        let want = alone.state(near);
        assert_eq!(late.state(near), want, "tick {t}");
        assert_eq!(early.state(near), want, "tick {t}");
        // Naming only what changed finds the same domains as surveying everything.
        assert_eq!(late.state(|at| !near(at)), early.state(|at| !near(at)));
    }
    assert!(busy > 600 && late.flow.len() > 6);
    assert!(alone.stock(p(-35, -7), A) == 20 && alone.stock(p(-29, 31), A) == 60);
}
#[test]
fn the_order_things_are_built_in_decides_nothing() {
    let mut ops = here();
    ops.extend(moved_by(chain(), 0, 50));
    let mut want = Sim::of(&ops);
    let mut seed = 12345u64;
    let mut others: Vec<Sim> = (0..6)
        .map(|_| {
            let mut ops = ops.clone();
            for i in (1..ops.len()).rev() {
                seed = seed
                    .wrapping_mul(6364136223846793005)
                    .wrapping_add(1442695040888963407);
                ops.swap(i, ((seed >> 33) % (i as u64 + 1)) as usize)
            }
            Sim::of(&ops)
        })
        .collect();
    for t in 0..300 {
        want.step();
        for f in &mut others {
            f.step();
            assert_eq!(f.state(|_| true), want.state(|_| true), "tick {t}");
        }
    }
    let ids = |f: &Sim| {
        f.domains()
            .into_iter()
            .map(|(id, ..)| id)
            .collect::<Vec<_>>()
    };
    assert!(others.iter().any(|f| f.id(p(-1, -1)) != want.id(p(-1, -1))));
    assert_eq!(ids(&others[0]).len(), 4);
}
#[test]
fn the_ends_of_the_world_are_just_cells() {
    let (x, y) = (i32::MAX, i32::MIN);
    let mut f = Sim::of(&[
        boxed(
            p(x, y),
            &[(A, 100, 10)],
            &[(EAST, OUT, Some(A), 50), (WEST, OUT, Some(A), 50)],
        ),
        tube(p(x - 1, y), W | E | N, 50),
        boxed(p(x - 2, y), &[(A, 100, 0)], &[(EAST, IN, Some(A), 50)]),
        boxed(
            Pos::new(-5, 5, 0),
            &[(A, 100, 10)],
            &[(5, OUT, Some(A), 50)],
        ),
    ]);
    f.run(PERIOD);
    assert_eq!(f.stock(p(x - 2, y), A), 10);
    assert_eq!(survey(&f.bench, f.bench.nodes()).len(), 2);
}
#[test]
fn domains_keep_split_and_merge_their_state() {
    let line = |y: i32| {
        vec![
            boxed(p(0, y), &[(A, 100, 50)], &[(EAST, OUT, Some(A), 5)]),
            tube(p(1, y), W | E, 5),
            boxed(p(2, y), &[(A, 100, 0)], &[(WEST, IN, Some(A), 5)]),
        ]
    };
    let mut f = Sim::of(&line(0));
    f.run(1);
    f.build(&line(2));
    f.run(1);
    let state = |f: &Sim| {
        let all = f.domains().into_iter();
        all.map(|(id, d, g)| (id, due(&d), d.next.unwrap().pos, g.key()))
            .collect::<Vec<_>>()
    };
    let (first, second) = (state(&f)[0].0, state(&f)[1].0);
    let (top, low) = (p(0, 0), p(0, 2));
    // Each has its first round a full period after it was made.
    assert_eq!(state(&f), [(first, 4, top, top), (second, 5, low, low)]);
    // Growing a domain changes neither its id nor its phase.
    let end = End {
        fixed: Some(0),
        mode: IN,
        rate: 5,
        credit: 0,
        served: None,
    };
    f.machine(p(2, 0)).ends.insert((p(2, 0), EAST), end);
    f.build(&[tube(p(3, 0), W, 5)]);
    assert_eq!(f.sync(), Changes::default());
    f.run(2);
    assert_eq!(state(&f), [(first, 8, top, top), (second, 5, low, low)]);
    // Joined, they are a new domain due when the earlier of the two was, with the cursor
    // of the older.
    f.build(&[tube(p(1, 1), N | S, 5)]);
    for (y, links) in [(0, W | E | S), (2, W | E | N)] {
        f.cut(p(1, y));
        f.build(&[tube(p(1, y), links, 5)]);
    }
    let joined = f.sync();
    assert_eq!(joined.ended, [first, second]);
    let merged = joined.begun[0];
    assert_eq!(state(&f), [(merged, 5, top, top)]);
    // The pipes were laid again and start without credit. The ports kept theirs, and
    // the first source remembers which sink it served last.
    assert_eq!(f.sent(1), [(top, p(2, 2), 1)]);
    assert_eq!(state(&f), [(merged, 9, low, top)]);
    // Apart again, each half has a new id, the round of the whole, and the cursor of
    // the whole moved on to a face of its own.
    f.cut(p(1, 1));
    let apart = f.sync();
    assert_eq!(apart.ended, [merged]);
    assert!(apart.begun.len() == 2 && apart.begun[0] < apart.begun[1]);
    let halves = [(apart.begun[0], 9, top, top), (apart.begun[1], 9, low, low)];
    assert_eq!(state(&f), halves);
    assert_eq!(f.sent(PERIOD).len(), 2);
}
#[test]
fn a_machine_built_where_the_cursor_pointed_waits_its_turn() {
    let from = |y| boxed(p(0, y), &[(A, 100, 50)], &[(EAST, OUT, Some(A), 50)]);
    let mut f = Sim::of(&[
        from(0),
        from(1),
        tube(p(1, 0), W | S, 5),
        tube(p(1, 1), W | N | E, 5),
        boxed(p(2, 1), &[(A, 100, 0)], &[(WEST, IN, Some(A), 50)]),
    ]);
    assert_eq!(f.sent(PERIOD)[0].0, p(0, 0));
    // The cursor names the second box. Another one in its place is not that face.
    f.raze(p(0, 1));
    f.build(&[from(1)]);
    assert_eq!(f.sent(PERIOD)[0].0, p(0, 0));
    assert_eq!(f.sent(PERIOD)[0].0, p(0, 1));
}
#[test]
fn room_is_filled_once() {
    let from = |y| boxed(p(0, y), &[(A, 100, 50)], &[(EAST, OUT, Some(A), 50)]);
    let mut f = Sim::of(&[
        from(0),
        from(1),
        tube(p(1, 0), W | S, 500),
        tube(p(1, 1), W | N | E, 500),
        boxed(
            p(2, 1),
            &[(A, 15, 0)],
            &[(WEST, IN, Some(A), 500), (EAST, OUT, Some(A), 500)],
        ),
        boxed(p(3, 1), &[(A, 100, 0)], &[(WEST, IN, Some(A), 500)]),
    ]);
    // Two sources offer ten each to a slot with room for fifteen.
    assert_eq!(f.sent(PERIOD).iter().map(|m| m.2).sum::<u32>(), 15);
    // What leaves in a round makes no room in it: fifteen go on, none come in.
    assert_eq!(f.sent(PERIOD), [(p(2, 1), p(3, 1), 15)]);
    assert_eq!(f.stock(p(2, 1), A), 0);
}
#[test]
fn saved_domains_load_onto_the_same_layout() {
    let mut f = Sim::of(&here());
    f.run(37);
    let saved: Vec<(Id, Domain, Pos)> = f
        .domains()
        .into_iter()
        .map(|(id, d, g)| (id, d, g.key()))
        .collect();
    let text = serde_json::to_string(&saved[0].1).unwrap();
    assert_eq!(serde_json::from_str::<Domain>(&text).unwrap(), saved[0].1);
    let load = |saved: Vec<(Id, Domain, Pos)>| Flow::load(&f.bench, f.bench.nodes(), 37, saved);
    let mut again = Sim {
        bench: f.bench.clone(),
        flow: load(saved.clone()).ok().unwrap(),
        tick: 37,
        ..Default::default()
    };
    // A domain missing, a round that is not ahead, a domain that is somewhere else and
    // a cursor that names no source are all refused.
    assert!(load(saved[1..].to_vec()).is_err());
    let mut bad = saved.clone();
    bad[0].1.pace = Pace::Due(37);
    assert!(load(bad).is_err());
    let mut bad = saved.clone();
    bad[0].1.pace = Pace::Due(42);
    assert!(load(bad).is_err());
    let mut bad = saved.clone();
    bad[0].2 = p(900, 900);
    assert!(load(bad).is_err());
    let mut bad = saved.clone();
    bad[0].1.next = None;
    assert!(load(bad).is_err());
    for _ in 0..200 {
        f.step();
        again.step();
        assert_eq!(again.state(|_| true), f.state(|_| true));
    }
}

// The old core on the same layout: where the rules did not change, stock and credit
// match tick for tick.
fn pack() -> Value {
    let any = json!([{"face":"west","mode":"in","rate":20},{"face":"east","mode":"out","rate":20}]);
    json!({
        "id":"t","api":1,"version":"1","requires":{},
        "resources":[
            {"id":"t:a","name":"A","unit":"item"},
            {"id":"t:b","name":"B","unit":"item"},
            {"id":"t:c","name":"C","unit":"item"}
        ],
        "machines":[
            {"id":"t:box","type":"crate","name":"箱","slots":{"t:a":20,"t:b":20,"t:c":20},"ports":any},
            {"id":"t:src","type":"crate","name":"源","slots":{"t:a":100},
             "ports":[{"face":"east","resource":"t:a","mode":"out","rate":7}]},
            {"id":"t:dst","type":"crate","name":"汇","slots":{"t:a":30},
             "ports":[{"face":"west","resource":"t:a","mode":"in","rate":20}]},
            {"id":"t:pipe","type":"pipe","name":"管","slots":{},"pipe":{"carries":"item","rate":20}},
            {"id":"t:thin","type":"pipe","name":"细管","slots":{},"pipe":{"carries":"item","rate":6}}
        ],
        "recipes":[]
    })
}
fn old(nodes: Value, fixtures: Value) -> Live {
    let reg = Registry::load(vec![serde_json::from_value(pack()).unwrap()]).unwrap();
    let map: Scenario = serde_json::from_value(json!({
        "size":[8,8,1],"links":[],"cases":[],"nodes":nodes,"fixtures":fixtures
    }))
    .unwrap();
    Live::new(reg, map, None).unwrap()
}
fn same_as_old(mut live: Live, ops: &[Op], ticks: u32) {
    let mut f = Sim::of(ops);
    let res = |id: &str| {
        [("t:a", A), ("t:b", B), ("t:c", C)][..]
            .iter()
            .find(|r| r.0 == id)
            .unwrap()
            .1
    };
    let mut moved = 0;
    for t in 0..ticks {
        live.step();
        moved += f.step().iter().map(|r| r.moves.len()).sum::<usize>();
        let save = live.save();
        for e in save["entries"].as_array().unwrap() {
            let cell = e["cell"].as_u64().unwrap() as i32;
            let at = p(cell % 8, cell / 8);
            if let Some(pipe) = f.bench.tubes.get(&at) {
                assert_eq!(e["credit"], pipe.credit, "tick {t} pipe {cell}");
                continue;
            }
            for (id, n) in e["stock"].as_object().unwrap() {
                assert_eq!(n.as_u64().unwrap() as u32, f.stock(at, res(id)), "tick {t}");
            }
            let m = &f.bench.machines[&f.id(at)];
            for (d, port) in e["ports"].as_array().unwrap().iter().enumerate() {
                let end = m.ends.get(&(at, d as u8));
                assert_eq!(port["credit"].as_u64(), end.map(|e| e.credit), "tick {t}");
            }
        }
    }
    assert!(moved > 10);
}
#[test]
fn one_source_and_one_sink_match_the_old_core() {
    let live = old(
        json!([
            {"key":"from","machine":"t:src","cell":8,"initial":{"t:a":50}},
            {"key":"to","machine":"t:dst","cell":11,"initial":{}}
        ]),
        json!([[9, "t:thin", 5], [10, "t:pipe", 5]]),
    );
    let ops = [
        boxed(p(0, 1), &[(A, 100, 50)], &[(EAST, OUT, Some(A), 7)]),
        tube(p(1, 1), W | E, 6),
        tube(p(2, 1), W | E, 20),
        boxed(p(3, 1), &[(A, 30, 0)], &[(WEST, IN, Some(A), 20)]),
    ];
    same_as_old(live, &ops, 400);
}
#[test]
fn a_row_of_stores_matches_the_old_core() {
    let live = old(
        json!([
            {"key":"a","machine":"t:box","cell":0,"initial":{"t:a":6,"t:b":4,"t:c":3}},
            {"key":"b","machine":"t:box","cell":2,"initial":{}},
            {"key":"c","machine":"t:box","cell":4,"initial":{}}
        ]),
        json!([[1, "t:pipe", 5], [3, "t:pipe", 5]]),
    );
    same_as_old(live, &chain(), 200);
}
