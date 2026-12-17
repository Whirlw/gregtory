// Domains under change, through the commands of a real world. A world under test checks
// after every change of topology that the domains it brought up to date are the ones a
// survey of everything finds, so every command here is such a comparison.
mod open_kit;
use open_kit::*;
use serde_json::{json, Value};
use sim_core::open::*;
use std::{collections::BTreeMap, sync::Arc};

const ORE: &str = "mini:ore";
const ITEM: &str = "mini:item_pipe";
const FLUID: &str = "mini:fluid_pipe";
const CRATE: &str = "mini:crate";
const PRESS: &str = "mini:press";
const WELL: &str = "mini:well";
const ALL: u8 = 63;

fn pos(v: &Value) -> Pos {
    serde_json::from_value(v.clone()).unwrap()
}
fn number(v: &Value) -> u64 {
    v.as_str().unwrap().parse().unwrap()
}
// The credit of every port, by machine, cell and face, and of every pipe, by cell, with
// the most a round may add to it where the record says.
fn credits(records: &Records) -> BTreeMap<(u64, Pos, u8), (u64, u64)> {
    let mut all = BTreeMap::new();
    for (key, text) in records {
        let v = json_of(text);
        match key {
            Key::Machine(id) => {
                let anchor = pos(&v["anchor"]);
                for p in v["ports"].as_array().unwrap() {
                    let by: [i64; 3] = serde_json::from_value(p["at"].clone()).unwrap();
                    let face = p["face"].as_u64().unwrap() as u8;
                    let rate = p["rate"].as_u64().unwrap();
                    let at = anchor.shift(by).unwrap();
                    all.insert((id.0, at, face), (number(&p["credit"]), rate));
                }
            }
            Key::Pipes(page) => {
                for c in v["cells"].as_array().unwrap() {
                    let at = page.cell(c["i"].as_u64().unwrap() as u8).unwrap();
                    all.insert((0, at, 6), (number(&c["credit"]), u64::MAX));
                }
            }
            _ => {}
        }
    }
    all
}
// Every domain by its first cell: id, round and the cell of its cursor. One that sleeps
// has no round to come, which reads as 0.
fn nets(records: &Records) -> BTreeMap<Pos, (u64, u64, Option<Pos>)> {
    let mut all = BTreeMap::new();
    for (key, text) in records {
        if let Key::Network(id) = key {
            let v = json_of(text);
            let next = (!v["next"].is_null()).then(|| pos(&v["next"]["pos"]));
            let due = v["due"].as_str().map_or(0, |d| d.parse().unwrap());
            all.insert(pos(&v["first"]), (id.0, due, next));
        }
    }
    all
}
// Whether a domain that was asleep with credit still coming is so no longer: that is
// when what it gained asleep is counted, all at once.
fn woken(before: &Records, now: &Records) -> bool {
    let network = |(k, _): &(&Key, &String)| matches!(k, Key::Network(_));
    let mut all = before.iter().filter(network);
    all.any(|(k, text)| now.get(k) != Some(text) && !json_of(text)["since"].is_null())
}
// The records that are not the same in both, as they are in each. Whatever is counted
// over all records and compared is as well counted over these, which are few.
fn changed(before: &Records, now: &Records) -> [Records; 2] {
    let differ = |a: &Records, b: &Records| -> Records {
        let all = a.iter().filter(|(k, text)| b.get(k) != Some(text));
        all.map(|(k, text)| (*k, text.clone())).collect()
    };
    [differ(before, now), differ(now, before)]
}
fn ids(records: &Records) -> Vec<u64> {
    nets(records).values().map(|n| n.0).collect()
}

// A checked world that also watches credit: a command never makes any, and a tick only
// where a domain had its round.
struct Net {
    w: Checked,
    // Commands after which domains ended and began, by how many did.
    splits: usize,
    merges: usize,
}
impl Net {
    fn new(sim: Sim, pack: Value) -> Self {
        Self {
            w: Checked::new(sim, pack),
            splits: 0,
            merges: 0,
        }
    }
    fn command<T>(
        &mut self,
        undo: bool,
        act: impl FnOnce(&mut Sim) -> Result<T, Refused>,
    ) -> Result<T, Refused> {
        let before = self.w.records.clone();
        let out = self.w.run(act);
        let now = &self.w.records;
        let [was, new] = changed(&before, now);
        assert_eq!(totals(&new), totals(&was));
        // Taking a batch back returns machines with the credit they had.
        if !undo && !woken(&before, now) {
            let was = credits(&was);
            for (key, (credit, _)) in credits(&new) {
                let had = was.get(&key).map_or(0, |c| c.0);
                assert!(credit <= had, "{key:?} has {credit}, had {had}");
            }
        }
        let (was, now) = (ids(&before), ids(now));
        let ended = was.iter().filter(|id| !now.contains(id)).count();
        let begun = now.iter().filter(|id| !was.contains(id)).count();
        self.splits += (ended >= 1 && begun >= 2) as usize;
        self.merges += (ended >= 2 && begun >= 1) as usize;
        out
    }
    fn place(&mut self, edits: &[Edit]) {
        self.command(false, |s| s.place(edits, &Bare)).unwrap()
    }
    fn step(&mut self, ticks: u32) {
        for _ in 0..ticks {
            let before = self.w.records.clone();
            self.w.step(1);
            let now = &self.w.records;
            let network = |k: &&Key| matches!(k, Key::Network(_));
            let settled = now.keys().filter(network).any(|k| now[k] != before[k]);
            let [old, new] = changed(&before, now);
            let was = credits(&old);
            // A round adds one share; waking adds what the rounds slept through would
            // have, which is never more than fills it up.
            let shares = if woken(&before, now) { BURST - 1 } else { 1 };
            for (key, (credit, rate)) in credits(&new) {
                let had = was[&key].0;
                assert!(credit <= had || settled, "{key:?} gained without a round");
                assert!(
                    credit <= had.saturating_add(rate.saturating_mul(shares)),
                    "{key:?} gained too much"
                );
            }
        }
    }
    fn nets(&self) -> BTreeMap<Pos, (u64, u64, Option<Pos>)> {
        nets(&self.w.records)
    }
    fn credit(&self) -> u64 {
        credits(&self.w.records).values().map(|c| c.0).sum()
    }
}
fn yard(content: &Arc<Content>) -> Net {
    Net::new(stocked(content, 2, &[(ORE, 1200)]), mini_pack())
}
fn p(x: i32, y: i32) -> Pos {
    at(x, y, 0)
}
// Two stores with two pipes between them.
fn line(y: i32) -> Vec<Edit> {
    vec![
        build(p(0, y), CRATE, 0),
        pipe(p(1, y), ITEM, E | W),
        pipe(p(2, y), ITEM, E | W),
        build(p(3, y), CRATE, 0),
    ]
}

#[test]
fn a_bridge_cut_and_joined_again() {
    let mut f = yard(&mini());
    f.place(&line(0));
    f.command(false, |s| s.put(p(0, 0), ORE, 100)).unwrap();
    f.step(10);
    let whole = f.nets();
    let (id, due, next) = whole[&p(0, 0)];
    assert_eq!((whole.len(), due, next), (1, 12, Some(p(0, 0))));
    // Cut between the pipes: each half is a new domain with the round of the whole.
    let credit = f.credit();
    f.place(&[pipe(p(1, 0), ITEM, W)]);
    let halves = f.nets();
    let (west, east) = (halves[&p(0, 0)], halves[&p(2, 0)]);
    assert_eq!(halves.len(), 2);
    assert!(id < west.0 && west.0 < east.0);
    assert_eq!((west.1, west.2, east.1, east.2), (12, None, 12, None));
    assert_eq!(f.credit(), credit);
    f.step(3);
    // Joined again they are a third: nothing remembers that they were one before.
    let credit = f.credit();
    f.place(&[pipe(p(1, 0), ITEM, E | W)]);
    let again = f.nets();
    assert_eq!(again.len(), 1);
    assert!(again[&p(0, 0)].0 > east.0);
    // The east half had nothing to move in its round and slept; the change woke it a
    // period ahead, and the one domain has the later round of the two.
    assert_eq!((again[&p(0, 0)].1, again[&p(0, 0)].2), (17, Some(p(0, 0))));
    assert_eq!(f.credit(), credit);
    // A pipe taken up and laid again is a new pipe: it brings no credit.
    let key = (0, p(2, 0), 6);
    let saved = |f: &Net| credits(&f.w.records)[&key].0;
    f.step(40);
    while saved(&f) == 0 {
        f.step(1)
    }
    let (credit, lost) = (f.credit(), saved(&f));
    f.place(&[clear(p(2, 0))]);
    f.place(&[pipe(p(2, 0), ITEM, E | W)]);
    assert_eq!(saved(&f), 0);
    assert_eq!(f.credit(), credit - lost);
    let moved = stock(&f.w.sim, p(3, 0), ORE);
    f.step(600);
    assert!(moved > 0 && stock(&f.w.sim, p(3, 0), ORE) == 100);
}
#[test]
fn a_ring_cut_on_one_side_stays_one_domain() {
    let mut f = yard(&mini());
    f.place(&[
        build(p(0, 1), CRATE, 0),
        pipe(p(1, 1), ITEM, W | N | S),
        pipe(p(1, 0), ITEM, S | E),
        pipe(p(2, 0), ITEM, W | E),
        pipe(p(3, 0), ITEM, W | S),
        pipe(p(1, 2), ITEM, N | E),
        pipe(p(2, 2), ITEM, W | E),
        pipe(p(3, 2), ITEM, W | N),
        pipe(p(3, 1), ITEM, N | S | E),
        build(p(4, 1), CRATE, 0),
    ]);
    f.command(false, |s| s.put(p(0, 1), ORE, 400)).unwrap();
    f.step(7);
    let ring = f.nets();
    assert_eq!(ring.len(), 1);
    // The other way round is still there: same domain, same id, same round.
    f.place(&[pipe(p(2, 0), ITEM, W)]);
    assert_eq!(f.nets().values().next().unwrap().0, ring[&p(1, 0)].0);
    assert_eq!(f.splits, 0);
    let before = stock(&f.w.sim, p(4, 1), ORE);
    f.step(40);
    let one = stock(&f.w.sim, p(4, 1), ORE) - before;
    assert!(one > 0);
    // Cut on the other side as well, it is two.
    f.place(&[clear(p(2, 2))]);
    let apart = f.nets();
    assert_eq!((apart.len(), f.splits), (2, 1));
    assert!(apart.values().all(|n| n.0 > ring[&p(1, 0)].0));
}
#[test]
fn three_domains_into_one_and_one_into_three() {
    let mut f = yard(&mini());
    for y in [0, 2, 4] {
        f.place(&line(y));
        f.command(false, |s| s.put(p(0, y), ORE, 100)).unwrap();
        f.step(1);
    }
    f.step(3);
    let three = f.nets();
    let rounds: Vec<_> = three.values().map(|n| (n.1, n.2)).collect();
    let source = |y| Some(p(0, y));
    assert_eq!(rounds, [(8, source(0)), (9, source(2)), (10, source(4))]);
    // One batch joins all three: one new domain, due when the earliest was, with the
    // cursor of the oldest.
    f.place(&[
        pipe(p(1, 1), ITEM, N | S),
        pipe(p(1, 3), ITEM, N | S),
        pipe(p(1, 0), ITEM, E | W | S),
        pipe(p(1, 2), ITEM, ALL),
        pipe(p(1, 4), ITEM, E | W | N),
    ]);
    let one = f.nets();
    assert_eq!((one.len(), f.merges), (1, 1));
    let (id, due, next) = one[&p(0, 0)];
    assert!(three.values().all(|n| n.0 < id));
    assert_eq!((due, next), (8, source(0)));
    f.step(3);
    assert_eq!(f.nets()[&p(0, 0)], (id, 12, source(2)));
    // One batch takes them apart: three new domains, numbered by where they begin, each
    // with the round of the whole and the cursor moved on to a face of its own.
    f.place(&[
        clear(p(1, 1)),
        clear(p(1, 3)),
        pipe(p(1, 0), ITEM, E | W),
        pipe(p(1, 2), ITEM, E | W),
        pipe(p(1, 4), ITEM, E | W),
    ]);
    let apart = f.nets();
    let rounds: Vec<_> = apart.values().map(|n| (n.0, n.1, n.2)).collect();
    let first = rounds[0].0;
    assert!(first > id && f.splits == 1);
    assert_eq!(
        rounds,
        [
            (first, 12, source(0)),
            (first + 1, 12, source(2)),
            (first + 2, 12, source(4))
        ]
    );
}
#[test]
fn one_batch_that_splits_and_joins() {
    let mut f = yard(&mini());
    f.place(&line(0));
    f.step(2);
    f.place(&line(2));
    f.step(1);
    let two = f.nets();
    assert_eq!((two[&p(0, 0)].1, two[&p(0, 2)].1), (4, 6));
    // The east half of the first line leaves it and joins the second.
    f.place(&[
        pipe(p(1, 0), ITEM, W),
        pipe(p(2, 0), ITEM, E | S),
        pipe(p(2, 1), ITEM, N | S),
        pipe(p(2, 2), ITEM, E | W | N),
    ]);
    let now = f.nets();
    let old = two.values().map(|n| n.0).max().unwrap();
    let (west, rest) = (now[&p(0, 0)], now[&p(2, 0)]);
    assert_eq!(now.len(), 2);
    // Neither is what either was: both are new, in the order of where they begin. The
    // half that only split keeps its round, the other has the earlier of two.
    assert!(old < west.0 && west.0 < rest.0);
    assert_eq!((west.1, rest.1), (4, 4));
    assert_eq!((f.splits, f.merges), (1, 1));
}
#[test]
fn what_is_built_again_is_new_and_what_is_changed_is_not() {
    let mut f = yard(&mini());
    // A pipe by itself is a domain, asleep from the start: it has no round, gains no
    // credit, and no tick passes on its account.
    f.place(&[pipe(p(10, 10), ITEM, 0)]);
    let laid = f.w.records.clone();
    f.step(6);
    assert_eq!((f.w.sim.tick(), f.w.sim.pending()), (0, None));
    assert_eq!(f.w.records, laid);
    let (id, due, _) = f.nets()[&p(10, 10)];
    assert_eq!((due, f.credit()), (0, 0));
    f.place(&[pipe(p(10, 10), ITEM, ALL)]);
    assert_eq!(f.nets()[&p(10, 10)], (id, 0, None));
    // Taken up and laid again in the same cell, it is another pipe in another domain.
    f.place(&[clear(p(10, 10))]);
    assert!(f.nets().is_empty());
    f.place(&[pipe(p(10, 10), ITEM, ALL)]);
    let (again, due, _) = f.nets()[&p(10, 10)];
    assert!(again > id && due == 0);
    // A store by itself is a domain for as long as it has a port.
    f.place(&[build(p(20, 20), CRATE, 0)]);
    let (id, due, _) = f.nets()[&p(20, 20)];
    f.step(1);
    let config = Config {
        resource: Some(ORE.into()),
        mode: 2,
        rate: 3,
    };
    f.command(false, |s| s.port(p(20, 20), EAST, Some(&config)))
        .unwrap();
    assert_eq!(f.nets()[&p(20, 20)], (id, due, None));
    f.command(false, |s| s.port(p(20, 20), EAST, None)).unwrap();
    assert_eq!(f.nets()[&p(20, 20)], (id, due, None));
    f.command(false, |s| s.port(p(20, 20), WEST, None)).unwrap();
    assert!(!f.nets().contains_key(&p(20, 20)));
    f.command(false, |s| s.port(p(20, 20), EAST, Some(&config)))
        .unwrap();
    assert!(f.nets()[&p(20, 20)].0 > id);
    // A machine taken down and brought back by an undo has its id and its credit, and is
    // a new member all the same.
    let mut f = Net::new(sandbox(&mini(), 2), mini_pack());
    f.place(&[build(p(20, 20), CRATE, 0)]);
    f.command(false, |s| s.port(p(20, 20), EAST, Some(&config)))
        .unwrap();
    f.command(false, |s| s.port(p(20, 20), WEST, None)).unwrap();
    f.step(8);
    // One round, in which it fell asleep; the round after is counted once it is woken,
    // which taking it down does.
    let key = (id_at(&f.w.sim, p(20, 20)).0, p(20, 20), EAST);
    assert_eq!(credits(&f.w.records)[&key].0, 3);
    let before = f.nets()[&p(20, 20)].0;
    f.place(&[clear(p(20, 20))]);
    f.command(true, |s| s.undo(&Bare)).unwrap();
    assert_eq!(credits(&f.w.records)[&key].0, 6);
    assert!(f.nets()[&p(20, 20)].0 > before);
}

// Commands at random that mostly change how things are connected.
struct Field {
    content: Arc<Content>,
    pack: Value,
    origin: Pos,
    size: [usize; 3],
    machines: Vec<&'static str>,
    pipes: Vec<&'static str>,
    hatches: Vec<&'static str>,
    resources: Vec<String>,
}
impl Field {
    fn new(content: Arc<Content>, pack: Value, origin: Pos, size: [usize; 3]) -> Self {
        let resources = pack["resources"].as_array().unwrap().iter();
        let resources = resources.map(|r| r["id"].as_str().unwrap().to_owned());
        Self {
            content,
            resources: resources.collect(),
            pack,
            origin,
            size,
            machines: vec![CRATE, CRATE, CRATE, PRESS, WELL],
            pipes: vec![ITEM, ITEM, FLUID],
            hatches: vec![],
        }
    }
    fn cell(&self, rng: &mut Rng) -> Pos {
        let [x, y, z] = self.size.map(|n| rng.below(n) as i64);
        self.origin.shift([x, y, z]).unwrap()
    }
    fn find(&self, rng: &mut Rng, sim: &Sim, want: impl Fn(Owner) -> bool) -> Pos {
        let mut tries = (0..40).map(|_| self.cell(rng));
        let found = tries.find(|&at| want(sim.owner(at)));
        found.unwrap_or_else(|| self.cell(rng))
    }
    // One edit that probably holds.
    fn edit(&self, rng: &mut Rng, w: &Checked) -> Vec<Edit> {
        let sim = &w.sim;
        let links = |rng: &mut Rng| match rng.below(4) {
            0 => rng.below(64) as u8,
            1 => rng.pick(&[E | W, N | S, E | S, W | N, E | W | S, E | W | UP, DOWN | W]),
            _ => ALL,
        };
        match rng.below(10) {
            // A run of pipe.
            0..=2 => {
                let from = self.find(rng, sim, |o| o == Owner::Nobody);
                let (kind, d, n) = (rng.pick(&self.pipes), rng.below(2), 1 + rng.below(5));
                let run =
                    (0..n as i64).filter_map(|i| from.shift([i * (1 - d as i64), i * d as i64, 0]));
                let free = run.filter(|&at| sim.owner(at) == Owner::Nobody);
                free.map(|at| pipe(at, kind, links(rng))).collect()
            }
            // Another connection for a pipe that is there, which may refuse as a new pipe
            // of another kind would.
            3..=5 => {
                let at = self.find(rng, sim, |o| o == Owner::Pipe);
                let kind = key_of(w, at).unwrap_or(rng.pick(&self.pipes).to_owned());
                vec![pipe(at, &kind, links(rng))]
            }
            6 => vec![clear(self.find(rng, sim, |o| o == Owner::Pipe))],
            7..=8 => {
                let at = self.find(rng, sim, |o| o == Owner::Nobody);
                vec![build(at, rng.pick(&self.machines), rng.below(4) as u8)]
            }
            _ => {
                let at = self.find(rng, sim, |o| matches!(o, Owner::Machine(_)));
                let anchor = match sim.owner(at) {
                    Owner::Machine(id) => pos(&machine(&w.records, id)["anchor"]),
                    _ => at,
                };
                vec![clear(anchor)]
            }
        }
    }
}
// The kind of the pipe in a cell.
fn key_of(w: &Checked, at: Pos) -> Option<String> {
    let (page, i) = Page::of(at);
    let v = json_of(w.records.get(&Key::Pipes(page))?);
    let cells = v["cells"].as_array().unwrap();
    let cell = cells.iter().find(|c| c["i"] == i)?;
    Some(cell["pipe"].as_str().unwrap().to_owned())
}
type Act = Box<dyn FnMut(&mut Sim) -> Result<u32, Refused>>;
fn command(f: &Field, rng: &mut Rng, w: &Checked) -> (bool, Act) {
    let machine = f.find(rng, &w.sim, |o| matches!(o, Owner::Machine(_)));
    let face = rng.below(6) as u8;
    let resource = f.resources[rng.below(f.resources.len())].clone();
    match rng.below(20) {
        0..=10 => {
            // Several edits in one batch may split here and join there.
            let n = [1, 1, 1, 2, 3, 6][rng.below(6)];
            let mut edits: Vec<Edit> = vec![];
            for _ in 0..n {
                for e in f.edit(rng, w) {
                    if edits.iter().all(|o| o.at != e.at) {
                        edits.push(e)
                    }
                }
            }
            (false, Box::new(move |s| s.place(&edits, &Bare).map(|_| 0)))
        }
        11..=12 => (true, Box::new(|s| s.undo(&Bare).map(|_| 0))),
        13..=15 => {
            let config = (rng.below(4) != 0).then(|| Config {
                resource: (rng.below(2) == 0).then(|| resource.clone()),
                mode: 1 + rng.below(3) as u8,
                rate: 1 + rng.below(20) as u32,
            });
            let act = move |s: &mut Sim| s.port(machine, face, config.as_ref()).map(|_| 0);
            (false, Box::new(act))
        }
        16..=17 if !f.hatches.is_empty() => {
            let hatch = (rng.below(3) != 0).then(|| rng.pick(&f.hatches).to_string());
            let act = move |s: &mut Sim| s.hatch(machine, face, hatch.as_deref()).map(|_| 0);
            (false, Box::new(act))
        }
        16 => (false, Box::new(move |s| s.stop(machine, true).map(|_| 0))),
        17 => (false, Box::new(move |s| s.stop(machine, false).map(|_| 0))),
        _ => (false, Box::new(move |s| s.put(machine, &resource, 40))),
    }
}
// A long run of them, with a copy loaded from the records following along. At the end
// the world is saved once more, and for 600 ticks the copy loaded from that runs exactly
// like the world that never stopped.
fn churn(f: &Field, stock: Option<&[(&str, u64)]>, seed: u64) -> [usize; 4] {
    let mut rng = Rng(seed);
    // Building is free and takes no tool either way, or most of what is tried here would
    // be refused; only with a stock is there anything to put into a machine.
    let sim = world(&f.content, Mode::Sandbox, f.size[2] as u32, stock).unwrap();
    let mut net = Net::new(sim, f.pack.clone());
    // Something that runs, so that there is credit and a cursor to lose.
    if f.machines.contains(&PRESS) {
        let Pos { x, y, .. } = f.origin;
        let plant = moved(&plant(), x as i64 - 27, y as i64 + 4);
        net.place(&plant);
        let _ = net.command(false, |s| s.put(plant[0].at, ORE, 300));
    }
    let mut twin = load(&f.content, &net.w.records).unwrap();
    let mut held = 0;
    for round in 0..220 {
        let (undo, mut act) = command(f, &mut rng, &net.w);
        let done = net.command(undo, &mut act);
        held += done.is_ok() as usize;
        if undo || round % 25 == 24 {
            // What can be undone is not saved, so the copy is made again.
            twin = load(&f.content, &net.w.records).unwrap()
        } else {
            assert_eq!(act(&mut twin), done)
        }
        for _ in 0..rng.below(6) {
            net.step(1);
            twin.step();
        }
        assert_eq!(twin.records(), net.w.records, "seed {seed} round {round}");
    }
    let mut twin = load(&f.content, &net.w.records).unwrap();
    for _ in 0..600 {
        let rest = net.w.sim.pending().is_none();
        net.step(1);
        twin.step();
        assert_eq!(twin.records(), net.w.records, "seed {seed}");
        // Nothing comes of a world at rest but the same world.
        if rest {
            break;
        }
    }
    [held, net.splits, net.merges, net.w.moves]
}
fn sum(runs: impl Iterator<Item = [usize; 4]>) -> [usize; 4] {
    runs.fold([0; 4], |a, b| std::array::from_fn(|i| a[i] + b[i]))
}
#[test]
fn random_changes_across_blocks_and_below_zero() {
    let stock = [(ORE, 1200)];
    // Four blocks meet in the first field; the second lies wholly below zero.
    let fields = [
        Field::new(mini(), mini_pack(), at(-7, -4, 0), [13, 7, 2]),
        Field::new(mini(), mini_pack(), at(26, -70, 0), [12, 8, 2]),
        Field::new(mini(), mini_pack(), at(-200, -3, 0), [11, 9, 3]),
    ];
    let runs = (0..9).map(|seed| {
        let stock = (seed % 2 == 0).then_some(&stock[..]);
        churn(&fields[seed as usize % 3], stock, seed)
    });
    let [held, splits, merges, moves] = sum(runs);
    println!("{held} commands held, {splits} split, {merges} joined, {moves} deliveries");
    assert!(held > 1000 && splits > 60 && merges > 150 && moves > 300);
}
#[test]
fn random_changes_with_hatches() {
    let mut f = Field::new(base(), base_pack(), at(27, -4, 0), [11, 7, 2]);
    f.machines = vec![
        "base:chest",
        "base:chest",
        "base:miner",
        "base:pump",
        "base:crusher",
        "base:kiln",
        "base:boiler",
        "base:tank",
        "base:steam_furnace",
    ];
    f.pipes = vec!["base:item_pipe", "base:item_pipe", "base:fluid_pipe"];
    f.hatches = vec![
        "base:item_in",
        "base:item_out",
        "base:fluid_in",
        "base:fluid_out",
    ];
    let [held, splits, merges, _] = sum((0..6).map(|seed| churn(&f, None, 100 + seed)));
    println!("{held} commands held, {splits} split, {merges} joined");
    assert!(held > 500 && splits > 15 && merges > 40);
}

// The plant of `open_world`: a store of ore, a press with its own well, and a store for
// the plates.
fn plant() -> Vec<Edit> {
    let o = |x: i32, y: i32| at(31 + x, -1 + y, 0);
    vec![
        build(o(-4, 0), CRATE, 0),
        build(o(-1, -3), WELL, 0),
        build(o(0, 0), PRESS, 0),
        build(o(5, 1), CRATE, 0),
        pipe(o(-3, 0), ITEM, E | W),
        pipe(o(-2, 0), ITEM, E | W),
        pipe(o(-1, 0), ITEM, E | W),
        pipe(o(2, 1), ITEM, E | W),
        pipe(o(3, 1), ITEM, E | W),
        pipe(o(4, 1), ITEM, E | W),
        pipe(o(0, -3), FLUID, E | W),
        pipe(o(1, -3), FLUID, S | W),
        pipe(o(1, -2), FLUID, N | S),
        pipe(o(1, -1), FLUID, N | S),
        // A second way for the plates, so the routes have turns to take.
        build(o(5, 3), CRATE, 0),
        pipe(o(3, 2), ITEM, N | S),
        pipe(o(3, 3), ITEM, N | E),
        pipe(o(4, 3), ITEM, E | W),
    ]
}
// The records of everything west of the far field. Every tick in them is counted from
// the tick of the world: beside a factory that keeps going the clock runs on while a
// world with nothing else in it rests. Unless the ids are to be the same, every id is
// replaced by where the thing stands, and the digest that has the ids in it left out.
fn near(records: &Records, exact: bool) -> BTreeMap<String, Value> {
    let here = |at: Pos| at.x < 50_000;
    let tick = number(&json_of(&records[&Key::World])["tick"]) as i64;
    let ahead = |v: &mut Value| {
        if let Some(t) = v.as_str().map(|t| t.parse::<i64>().unwrap()) {
            *v = json!(t - tick)
        }
    };
    let mut anchors = BTreeMap::new();
    for (key, text) in records {
        if let Key::Machine(id) = key {
            anchors.insert(id.0.to_string(), json_of(text)["anchor"].clone());
        }
    }
    let place = |port: &mut Value| {
        if let Some(id) = port["id"].as_str().map(str::to_owned) {
            port["id"] = anchors[&id].clone()
        }
    };
    let mut out = BTreeMap::new();
    for (key, text) in records {
        let mut v = json_of(text);
        let name = match key {
            Key::Machine(_) if here(pos(&v["anchor"])) => {
                ahead(&mut v["done"]);
                format!("machine at {}", v["anchor"])
            }
            Key::Pipes(page) if here(page.cell(0).unwrap()) => key.to_string(),
            Key::Network(_) if here(pos(&v["first"])) => {
                ahead(&mut v["due"]);
                ahead(&mut v["since"]);
                format!("network at {}", v["first"])
            }
            _ => continue,
        };
        if exact {
            out.insert(key.to_string(), v);
            continue;
        }
        match key {
            Key::Machine(_) => {
                for port in v["ports"].as_array_mut().unwrap() {
                    place(&mut port["served"])
                }
            }
            Key::Network(_) => {
                place(&mut v["next"]);
                v["members"] = json!(null)
            }
            _ => {}
        }
        out.insert(name, v);
    }
    out
}
// The near factory is stopped and started and emptied by hand, so that its domains fall
// asleep and are woken; the far one changes all the while and takes what the player
// carries, which is why nothing is carried to the near one. Alone the near one lets the clock rest, beside the
// far one the clock runs on, and it is the same factory all the same.
#[test]
fn a_factory_runs_the_same_beside_one_that_keeps_changing() {
    let content = mini();
    let far = Field::new(
        content.clone(),
        mini_pack(),
        at(100_000, -100_000, 0),
        [12, 7, 2],
    );
    let stock = [(ORE, 700)];
    let fresh = || stocked(&content, 2, &stock);
    let (source, press, sink) = (at(27, -1, 0), at(31, -1, 0), at(36, 0, 0));
    let start = |sim: &mut Sim| {
        sim.place(&plant(), &Bare).unwrap();
        sim.put(source, ORE, 600).unwrap();
    };
    // What is done to the near factory in a turn, in every world alike.
    let tend = |sim: &mut Sim, turn: u32| -> Result<u32, Refused> {
        match turn % 151 {
            20 => sim.stop(press, true).map(|_| 0),
            100 => sim.stop(press, false).map(|_| 0),
            130 => sim.take(sink, "mini:plate", 3),
            _ => Ok(0),
        }
    };
    let mut alone = fresh();
    start(&mut alone);
    // The same factory first, then the far one.
    let mut first = fresh();
    start(&mut first);
    first.collect();
    let mut beside = Net::new(first, mini_pack());
    // The far one first, so that every id of the near one is another.
    let mut later = fresh();
    for y in [0, 2, 4] {
        later
            .place(&moved(&line(y), 100_000, -100_000), &Bare)
            .unwrap();
    }
    start(&mut later);
    later.collect();
    let mut later = Net::new(later, mini_pack());
    let mut rngs = [Rng(7), Rng(8)];
    let (mut rests, mut wakes, mut rested) = (0, 0, false);
    for turn in 0..1000 {
        let done = tend(&mut alone, turn);
        for (net, rng) in [&mut beside, &mut later].into_iter().zip(&mut rngs) {
            let (undo, mut act) = command(&far, rng, &net.w);
            if !undo {
                let _ = net.command(false, &mut act);
            }
            if [20, 100, 130].contains(&(turn % 151)) {
                assert_eq!(net.command(false, |s| tend(s, turn)), done, "turn {turn}");
            }
            net.step(1);
        }
        let rest = alone.pending().is_none();
        rests += rest as usize;
        wakes += (rested && !rest) as usize;
        rested = rest;
        alone.step();
        let want = alone.records();
        assert_eq!(
            near(&beside.w.records, true),
            near(&want, true),
            "turn {turn}"
        );
        assert_eq!(
            near(&later.w.records, false),
            near(&want, false),
            "turn {turn}"
        );
    }
    println!(
        "{rests} turns at rest, woken {wakes} times, tick {} alone and {} beside",
        alone.tick(),
        beside.w.sim.tick()
    );
    assert!(rests > 150 && wakes >= 4 && alone.tick() + 150 < beside.w.sim.tick());
    for net in [&beside, &later] {
        let (splits, merges, moves) = (net.splits, net.merges, net.w.moves);
        println!("{splits} split, {merges} joined, {moves} deliveries");
        assert!(splits > 20 && merges > 20 && moves > 100);
    }
    let made = stock_of(&alone, sink) + stock_of(&alone, at(36, 2, 0));
    assert!(made >= 5, "{made}");
}
fn stock_of(sim: &Sim, at: Pos) -> u64 {
    stock(sim, at, "mini:plate")
}
fn moved(edits: &[Edit], dx: i64, dy: i64) -> Vec<Edit> {
    let shift = |e: &Edit| Edit {
        at: e.at.shift([dx, dy, 0]).unwrap(),
        ..e.clone()
    };
    edits.iter().map(shift).collect()
}
