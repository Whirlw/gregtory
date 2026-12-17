// A world with nothing going on rests: domains sleep, batches are events, and the clock
// itself stands still once nothing is left to wait for. None of it may show in what the
// world comes to, or be lost with a save.
mod open_kit;
use open_kit::{disk::*, *};
use serde_json::Value;
use sim_core::open::*;
use std::sync::Arc;

const ORE: &str = "mini:ore";
const PLATE: &str = "mini:plate";
const CRATE: &str = "mini:crate";
const ITEM: &str = "mini:item_pipe";
const FLUID: &str = "mini:fluid_pipe";

// Moving one unit takes five of credit. With these rates a pipe passes four units a round
// and holds credit for twenty, and the faces of a store never hold anything up.
fn quick_pack() -> Value {
    let mut pack = mini_pack();
    for port in pack["machines"][0]["ports"].as_array_mut().unwrap() {
        port["rate"] = 100.into()
    }
    pack["machines"][3]["pipe"]["rate"] = 20.into();
    pack
}
fn quick() -> Arc<Content> {
    Content::load(vec![quick_pack()]).unwrap()
}
// A store, a pipe and another store.
fn line() -> Vec<Edit> {
    vec![
        build(at(0, 0, 0), CRATE, 0),
        pipe(at(1, 0, 0), ITEM, E | W),
        build(at(2, 0, 0), CRATE, 0),
    ]
}
// A store of ore, a press with a well of its own, and a store for the plates.
fn plant() -> Vec<Edit> {
    vec![
        build(at(0, 0, 0), CRATE, 0),
        pipe(at(1, 0, 0), ITEM, E | W),
        build(at(2, 0, 0), "mini:press", 0),
        build(at(2, -2, 0), "mini:well", 0),
        pipe(at(3, -2, 0), FLUID, S | W),
        pipe(at(3, -1, 0), FLUID, N | S),
        pipe(at(4, 1, 0), ITEM, E | W),
        build(at(5, 1, 0), CRATE, 0),
    ]
}
const SOURCE: Pos = Pos { x: 0, y: 0, z: 0 };
const PRESS: Pos = Pos { x: 2, y: 0, z: 0 };
const SINK: Pos = Pos { x: 5, y: 1, z: 0 };

fn network(records: &Records, first: Pos) -> Value {
    let all = records.iter().filter(|(k, _)| matches!(k, Key::Network(_)));
    let mut all = all.map(|(_, text)| json_of(text));
    let first = serde_json::to_value(first).unwrap();
    all.find(|v| v["first"] == first).unwrap()
}
fn pipe_credit(records: &Records, at: Pos) -> Value {
    let (page, i) = Page::of(at);
    let cells = json_of(&records[&Key::Pipes(page)])["cells"].clone();
    let cell = cells.as_array().unwrap().iter().find(|c| c["i"] == i);
    cell.unwrap()["credit"].clone()
}

#[test]
fn a_world_at_rest_stays_as_it_is() {
    let content = quick();
    let mut w = Checked::new(stocked(&content, 1, &[(ORE, 100)]), quick_pack());
    // Nothing has ever happened: no tick passes.
    assert_eq!(w.sim.pending(), None);
    w.step(3);
    assert_eq!(w.sim.tick(), 0);
    w.place(&line());
    w.run(|s| s.put(SOURCE, ORE, 40)).unwrap();
    // Stores make nothing, so all there is to wait for is the next round of the domain,
    // and once it sleeps, the tick in which the credit it still gains is full.
    let mut waits = vec![];
    while let Some(next) = w.sim.pending() {
        let tick = w.sim.tick();
        assert!(next > tick && tick < 200);
        waits.push(next - tick);
        w.step(1);
        assert_eq!(w.sim.tick(), tick + 1);
    }
    assert_eq!(stock(&w.sim, at(2, 0, 0), ORE), 40);
    // Ten rounds of four, the round that found nothing to do, and sixteen ticks until
    // every credit was full.
    assert_eq!(w.sim.tick(), 44 + 16);
    assert_eq!(waits[..44], [4, 3, 2, 1].repeat(11));
    assert_eq!(waits[44..], (1..=16).rev().collect::<Vec<u64>>());
    let net = network(&w.records, SOURCE);
    assert_eq!((&net["sleeping"], &net["left"]), (&true.into(), &4.into()));
    assert_eq!((&net["due"], &net["since"]), (&Value::Null, &Value::Null));
    assert_eq!(pipe_credit(&w.records, at(1, 0, 0)), "100");
    // At rest a step is nothing at all.
    let rested = w.records.clone();
    for _ in 0..50 {
        assert!(w.sim.step().is_empty());
        assert!(w.sim.dirty().is_empty());
    }
    assert_eq!((w.sim.tick(), w.sim.records()), (60, rested));
    // A command ends it. Time goes on from where it stopped, with the round a whole
    // period after the tick the domain was woken in.
    w.run(|s| s.put(SOURCE, ORE, 30)).unwrap();
    assert_eq!(w.sim.tick(), 60);
    assert_eq!(w.sim.pending(), Some(64));
    assert_eq!(network(&w.records, SOURCE)["due"], "64");
    w.step(3);
    assert_eq!(stock(&w.sim, at(2, 0, 0), ORE), 40);
    w.step(1);
    // All the credit there can be, and no more.
    assert_eq!(stock(&w.sim, at(2, 0, 0), ORE), 60);
    w.step(4);
    assert_eq!(stock(&w.sim, at(2, 0, 0), ORE), 64);
}

// What a domain gains asleep is what its rounds would have given it, counted when it is
// woken: whole periods only, and never past full. Its next round is a whole period after
// the waking, so no sleep makes anything arrive sooner or in greater numbers.
#[test]
fn sleep_gives_what_the_rounds_would_have() {
    let content = quick();
    for slept in 0..24u64 {
        let mut w = Checked::new(stocked(&content, 1, &[(ORE, 200)]), quick_pack());
        w.place(&line());
        w.run(|s| s.put(SOURCE, ORE, 20)).unwrap();
        // Five rounds of four use up what the pipe gains; the sixth finds nothing and
        // leaves it with the credit for four.
        w.step(24);
        assert_eq!(stock(&w.sim, at(2, 0, 0), ORE), 20);
        assert_eq!(network(&w.records, SOURCE)["since"], "24");
        assert_eq!(pipe_credit(&w.records, at(1, 0, 0)), "20");
        w.step(slept as u32);
        // After sixteen ticks the credit is full and the clock stops.
        let woken = 24 + slept.min(16);
        assert_eq!(w.sim.tick(), woken);
        // Nothing is counted before it is asked for.
        let counted = if slept < 16 { 20 } else { 100 };
        assert_eq!(pipe_credit(&w.records, at(1, 0, 0)), counted.to_string());
        w.run(|s| s.put(SOURCE, ORE, 100)).unwrap();
        // In units, as everything below.
        let gained = (4 + 4 * ((woken - 24) / 4)).min(20);
        assert_eq!(
            pipe_credit(&w.records, at(1, 0, 0)),
            (5 * gained).to_string()
        );
        assert_eq!(w.sim.pending(), Some(woken + 4));
        w.step(3);
        assert_eq!(stock(&w.sim, at(2, 0, 0), ORE), 20, "slept {slept}");
        w.step(1);
        let first = (gained + 4).min(20);
        assert_eq!(stock(&w.sim, at(2, 0, 0), ORE), 20 + first, "slept {slept}");
        w.step(4);
        assert_eq!(stock(&w.sim, at(2, 0, 0), ORE), 24 + first, "slept {slept}");
    }
}

fn slow_pack(ticks: u64) -> Value {
    let mut pack = mini_pack();
    pack["recipes"][1]["duration_ticks"] = ticks.into();
    pack
}

// A batch is the tick it ends in and nothing in between: the machine is not looked at,
// its record says the same until then, and a save in the meantime has the clock alone.
#[test]
fn a_long_batch_is_one_event() {
    let pack = slow_pack(500);
    let content = Content::load(vec![pack]).unwrap();
    let fresh = || {
        let mut s = stocked(&content, 1, &[(ORE, 100)]);
        s.place(&plant(), &Bare).unwrap();
        s.put(SOURCE, ORE, 2).unwrap();
        s
    };
    let (mut s, mut plain) = (fresh(), fresh());
    plain.plain();
    let press = id_at(&s, PRESS);
    let mut disk = Disk::default();
    let first = s.initial(disk.epoch, 0).unwrap();
    let mut records = s.records();
    disk.publish(&mut s, &first, &records);
    let mut request = 0;
    let (mut began, mut quiet, mut saves) = (None, 0, 0);
    let mut copies: Vec<(u64, Sim)> = vec![];
    while let Some(next) = s.pending() {
        assert_eq!(plain.pending(), Some(next));
        let before = machine(&records, press);
        s.step();
        plain.step();
        records = s.records();
        assert_eq!(plain.records(), records);
        let tick = s.tick();
        assert!(tick < 1000);
        let now = machine(&records, press);
        if began.is_none() && !now["done"].is_null() {
            // All of it is paid for when it starts, and the end is known.
            assert_eq!(now["done"], (tick + 499).to_string());
            assert_eq!(now["energy"], "2500");
            began = Some(tick)
        }
        // Once everything around the press has gone to sleep and gained what it can,
        // the end of the batch is all there is to wait for, and a tick changes nothing
        // but the clock.
        let end = began.map(|b| b + 499);
        if next > tick && Some(next) == end {
            assert_eq!(s.pending(), end);
            assert_eq!(now, before);
            quiet += 1;
            if quiet == 1 || quiet % 60 == 0 {
                request += 1;
                let b = s.freeze(disk.epoch, request).unwrap().unwrap();
                let keys = disk.publish(&mut s, &b, &records);
                // The first of them has what happened before, the others the clock.
                assert!(quiet == 1 || keys == [Key::World], "{keys:?}");
                assert_eq!(b.tick, tick);
                saves += 1;
                // What is saved knows when the batch ends.
                copies.push((tick, load(&content, &disk.records).unwrap()))
            }
        }
        if Some(tick) == end {
            assert_eq!((&now["done"], &now["batches"]), (&Value::Null, &"1".into()));
            assert_eq!(now["energy"], "2500");
        }
    }
    let end = began.unwrap() + 499;
    assert!(quiet > 250 && saves >= 5, "{quiet} {saves}");
    // The plate went on to the store, and then nothing was left to do.
    assert_eq!(stock(&s, SINK, PLATE), 1);
    assert!(s.tick() > end && plain.pending().is_none());
    for (tick, mut copy) in copies {
        assert_eq!(copy.pending(), Some(end), "saved at {tick}");
        while copy.pending().is_some() {
            copy.step();
        }
        assert_eq!(copy.records(), records, "saved at {tick}");
    }
}

// One thing done to the plant in a turn.
#[derive(Clone, Debug)]
enum Turn {
    Nothing,
    Put(u32),
    Take(u32),
    Stop(bool),
    Lay(Pos, u8),
    Port(Option<Config>),
}
impl Turn {
    fn any(rng: &mut Rng) -> Self {
        match rng.below(60) {
            0 => Self::Put(1 + rng.below(12) as u32),
            3 => Self::Take(1 + rng.below(3) as u32),
            4 => Self::Stop(rng.below(2) == 0),
            5 => {
                let at = rng.pick(&[at(1, 0, 0), at(4, 1, 0)]);
                Self::Lay(at, rng.pick(&[E | W, E | W, E, W, 0]))
            }
            6 => Self::Port((rng.below(3) != 0).then(|| Config {
                resource: None,
                mode: 1 + rng.below(3) as u8,
                rate: 1 + rng.below(20) as u32,
            })),
            _ => Self::Nothing,
        }
    }
    fn run(&self, s: &mut Sim) -> Result<u32, Refused> {
        match self {
            Self::Nothing => Ok(0),
            Self::Put(n) => s.put(SOURCE, ORE, *n),
            Self::Take(n) => s.take(SINK, PLATE, *n),
            Self::Stop(stopped) => s.stop(PRESS, *stopped).map(|_| 0),
            Self::Lay(at, links) => s.place(&[pipe(*at, ITEM, *links)], &Bare).map(|_| 0),
            Self::Port(config) => s.port(SOURCE, EAST, config.as_ref()).map(|_| 0),
        }
    }
}

// A plant that is fed now and then, so that it runs dry, sleeps and is woken in every
// way there is. Beside it a world that takes every tick the plain way, asking every
// machine and walking every domain, and a copy that is loaded again from the records
// every few turns, at any tick: with a batch in progress, with domains asleep and with
// credit still coming. All three say the same after every turn, mark the same records,
// and wait for the same tick.
#[test]
fn the_plain_way_and_a_saved_copy_come_to_the_same() {
    let pack = slow_pack(11);
    let content = Content::load(vec![pack.clone()]).unwrap();
    let (mut rests, mut wakes, mut loads, mut batches) = (0, 0, 0, 0);
    for seed in 0..6 {
        let mut rng = Rng(seed);
        let fresh = || stocked(&content, 1, &[(ORE, 1200)]);
        let mut w = Checked::new(fresh(), pack.clone());
        w.place(&plant());
        let mut plain = fresh();
        plain.plain();
        plain.place(&plant(), &Bare).unwrap();
        plain.collect();
        let mut copy = load(&content, &w.records).unwrap();
        let mut rested = false;
        for turn in 0..1500 {
            let what = Turn::any(&mut rng);
            let done = w.run(|s| what.run(s));
            assert_eq!(
                what.run(&mut plain),
                done,
                "seed {seed} turn {turn} {what:?}"
            );
            assert_eq!(
                what.run(&mut copy),
                done,
                "seed {seed} turn {turn} {what:?}"
            );
            let next = w.sim.pending();
            assert_eq!((plain.pending(), copy.pending()), (next, next));
            let rest = next.is_none();
            rests += rest as usize;
            wakes += (rested && !rest) as usize;
            rested = rest;
            let tick = w.sim.tick();
            let before = w.records.clone();
            let rounds = w.run(|s| Ok(s.step())).unwrap();
            assert_eq!(plain.step(), rounds, "seed {seed} turn {turn}");
            assert_eq!(copy.step(), rounds, "seed {seed} turn {turn}");
            if rest {
                assert_eq!((w.sim.tick(), &w.records), (tick, &before));
            }
            plain.collect();
            assert_eq!(plain.records(), w.records, "seed {seed} turn {turn}");
            assert_eq!(copy.records(), w.records, "seed {seed} turn {turn}");
            if rng.below(9) == 0 {
                copy = load(&content, &w.records).unwrap();
                loads += 1
            }
        }
        batches += machine(&w.records, id_at(&w.sim, PRESS))["batches"]
            .as_str()
            .unwrap()
            .parse::<u64>()
            .unwrap();
    }
    println!("{rests} turns at rest, woken {wakes} times, {loads} loads, {batches} batches");
    assert!(rests > 1000 && wakes > 60 && loads > 500 && batches > 60);
}

// Each kind of waking by itself: something to move, room for it, a recipe that can
// start, a machine started again, a face set up, a pipe laid.
#[test]
fn every_wait_has_its_waking() {
    let pack = mini_pack();
    let content: Arc<Content> = Content::load(vec![pack.clone()]).unwrap();
    let rest = |w: &mut Checked| {
        while w.sim.pending().is_some() {
            assert!(w.sim.tick() < 5000);
            w.step(1)
        }
    };
    let mut w = Checked::new(stocked(&content, 1, &[(ORE, 1200)]), pack);
    w.place(&plant());
    rest(&mut w);
    // Something to move, and a recipe with all it needs: the ore arrives and the press
    // starts by itself.
    w.run(|s| s.put(SOURCE, ORE, 2)).unwrap();
    rest(&mut w);
    assert_eq!(stock(&w.sim, SINK, PLATE), 1);
    // A press that is stopped takes its ore but makes nothing of it; started again, it
    // goes on without anything else happening.
    w.run(|s| s.stop(PRESS, true)).unwrap();
    w.run(|s| s.put(SOURCE, ORE, 40)).unwrap();
    rest(&mut w);
    assert_eq!(
        (stock(&w.sim, PRESS, ORE), stock(&w.sim, SINK, PLATE)),
        (16, 1)
    );
    w.run(|s| s.stop(PRESS, false)).unwrap();
    rest(&mut w);
    assert_eq!(
        (stock(&w.sim, SOURCE, ORE), stock(&w.sim, SINK, PLATE)),
        (0, 21)
    );
    // No way out: the press fills up and waits for room, which a pipe laid again gives.
    w.place(&[clear(at(4, 1, 0))]);
    w.run(|s| s.put(SOURCE, ORE, 40)).unwrap();
    rest(&mut w);
    assert_eq!(
        (stock(&w.sim, PRESS, PLATE), stock(&w.sim, SINK, PLATE)),
        (8, 21)
    );
    assert!(stock(&w.sim, SOURCE, ORE) > 0);
    w.place(&[pipe(at(4, 1, 0), ITEM, E | W)]);
    rest(&mut w);
    assert_eq!(
        (stock(&w.sim, SOURCE, ORE), stock(&w.sim, SINK, PLATE)),
        (0, 41)
    );
    // A full store: room made by hand lets the rest in.
    w.run(|s| s.port(SOURCE, EAST, None)).unwrap();
    w.run(|s| s.put(SOURCE, ORE, 6)).unwrap();
    rest(&mut w);
    assert_eq!(stock(&w.sim, SOURCE, ORE), 6);
    // A face set up again.
    let out = Config {
        resource: None,
        mode: 2,
        rate: 16,
    };
    w.run(|s| s.port(SOURCE, EAST, Some(&out))).unwrap();
    rest(&mut w);
    assert_eq!(
        (stock(&w.sim, SOURCE, ORE), stock(&w.sim, SINK, PLATE)),
        (0, 44)
    );
    // Plates taken by hand wake nothing that has anything to do, and the world rests
    // again after the credit is counted.
    let tick = w.sim.tick();
    w.run(|s| s.take(SINK, PLATE, 4)).unwrap();
    assert_eq!(w.sim.pending(), Some(tick + 4));
    rest(&mut w);
    assert_eq!((w.sim.tick(), stock(&w.sim, SINK, PLATE)), (tick + 4, 40));
}
