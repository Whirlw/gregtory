mod open_kit;
use open_kit::{
    disk::*,
    play::{anything, play_packs, scene, yard, CORNER, ROD, STONE},
    *,
};
use serde_json::{json, Value};
use sim_core::open::*;
use std::sync::Arc;

const EPOCH: u64 = 9;
const ORE: &str = "mini:ore";
const PLATE: &str = "mini:plate";
const CRATE: &str = "mini:crate";
const PIPE: &str = "mini:item_pipe";

fn head(seq: u64) -> Head {
    Head {
        seq,
        digest: hash(&seq.to_le_bytes()),
    }
}

fn next(s: &mut Sim, request: u64) -> Boundary {
    s.freeze(EPOCH, request).unwrap().unwrap()
}

#[test]
fn writes_deletes_undo_and_reuse() {
    let mut s = sandbox(&mini(), 1);
    let mut disk = Disk::default();
    let p = at(0, 0, 0);
    let q = at(9, 1, 0);
    let place = |s: &mut Sim| s.place(&[build(p, CRATE, 0)], &Bare).unwrap();
    let remove = |s: &mut Sim| s.place(&[clear(p)], &Bare).unwrap();
    place(&mut s);
    let a = Key::Machine(id_at(&s, p));
    let before = s.records();
    let root = s.initial(EPOCH, 1).unwrap();
    assert_eq!(root.count, before.len());
    let empty = s.status();
    assert!(s.place(&[build(p, CRATE, 0)], &Bare).is_err());
    assert_eq!(s.status(), empty);
    assert_eq!(s.freeze(EPOCH, 2), Err("busy"));
    s.stop(p, true).unwrap();
    let saved = s.status();
    assert!(saved.bytes > empty.bytes);
    s.stop(p, false).unwrap();
    s.stop(p, true).unwrap();
    assert_eq!(s.status().bytes, saved.bytes);
    assert!(s.status().change > saved.change);
    assert_eq!(s.collect().len(), 1);
    disk.publish(&mut s, &root, &before);
    assert_eq!(s.status().dirty, 1);
    assert_eq!(s.status().bytes, 0);

    let stopped = s.records();
    let b = next(&mut s, 2);
    let mut bytes = read(&mut s, 1);
    let used = s.status().bytes;
    s.stop(p, false).unwrap();
    assert_eq!(s.status().bytes, used);
    remove(&mut s);
    s.fail().unwrap();
    assert_eq!(bytes, read(&mut s, 113));
    let id = seal(&mut s, &b, &bytes);
    assert_eq!(disk.apply(&b, &bytes, &stopped), [a, Key::World]);
    assert_eq!(s.ack(&id), Ack::Applied);

    let gone = s.records();
    let b = next(&mut s, 3);
    s.undo(&Bare).unwrap();
    assert_eq!(Key::Machine(id_at(&s, p)), a);
    s.place(&[build(q, CRATE, 0)], &Bare).unwrap();
    let new = Key::Machine(id_at(&s, q));
    let keys = disk.publish(&mut s, &b, &gone);
    assert!(keys.contains(&a) && !keys.contains(&new));
    assert!(!disk.records.contains_key(&a));
    let restored = s.records();
    let b = next(&mut s, 4);
    remove(&mut s);
    place(&mut s);
    let replacement = Key::Machine(id_at(&s, p));
    assert_ne!(a, replacement);
    disk.publish(&mut s, &b, &restored);
    let now = s.records();
    let b = next(&mut s, 5);
    let keys = disk.publish(&mut s, &b, &now);
    assert!(keys.contains(&a) && keys.contains(&replacement));
    assert_eq!(s.freeze(EPOCH, 6), Ok(None));
    assert_eq!(s.status().age, None);

    remove(&mut s);
    let deleted = s.records();
    let b = next(&mut s, 6);
    disk.publish(&mut s, &b, &deleted);
    s.undo(&Bare).unwrap();
    assert_eq!(Key::Machine(id_at(&s, p)), replacement);
    let back = s.records();
    let b = next(&mut s, 7);
    disk.publish(&mut s, &b, &back);
    remove(&mut s);
    s.undo(&Bare).unwrap();
    let now = s.records();
    let b = next(&mut s, 8);
    bytes = read(&mut s, 16);
    assert!(disk.apply(&b, &bytes, &now).contains(&replacement));
    assert!(disk.records.contains_key(&replacement));
}

#[test]
fn identity_order_unknown_and_takeover() {
    let mut s = sandbox(&mini(), 1);
    // A clock that runs with nothing on, for something to save every tick.
    s.restless();
    s.resume(EPOCH, head(38)).unwrap();
    assert_eq!(s.freeze(EPOCH, 1), Ok(None));
    assert_eq!(s.status().age, None);
    s.step();
    let b = next(&mut s, 1);
    assert_eq!(b.prev, Some(head(38)));
    assert_eq!(b.count, 1);
    assert_eq!(s.encode(0), Err("budget"));
    let bytes = read(&mut s, 10);
    let first = identity(&b, &bytes);
    assert!(s.seal(&first).is_err());
    assert!(s.bind(EPOCH, 2, first.batch).is_err());
    s.bind(EPOCH, 1, first.batch).unwrap();
    assert!(s.bind(EPOCH, 1, first.batch + 1).is_err());
    assert_eq!(s.ack(&first), Ack::Unsealed);
    s.fail().unwrap();
    assert!(s.seal(&first).is_err());
    assert_eq!(read(&mut s, 3), bytes);
    s.seal(&first).unwrap();
    s.step();
    assert_eq!(s.ack(&first), Ack::Applied);
    assert_eq!(s.ack(&first), Ack::Duplicate);
    assert_eq!(s.freeze(EPOCH, 1), Err("request"));

    let b = next(&mut s, 2);
    let bytes = read(&mut s, 7);
    let id = seal(&mut s, &b, &bytes);
    s.unknown().unwrap();
    assert!(s.status().checking);
    assert!(s.encode(1).is_err());
    assert!(s.freeze(EPOCH, 3).is_err());
    for _ in 0..5 {
        s.step();
    }
    let held = s.status();
    assert!(held.age.unwrap() >= 5);
    assert_eq!(s.ack(&first), Ack::Duplicate);
    for field in 0..8 {
        let mut bad = id.clone();
        let mut expect = Ack::Mismatch;
        match field {
            0 => bad.world.push('x'),
            1 => bad.epoch += 1,
            2 => bad.request += 1,
            3 => bad.batch += 1,
            4 => {
                bad.seq += 1;
                expect = Ack::Future;
            }
            5 => bad.tick += 1,
            6 => bad.digest = hash(b"conflict"),
            _ => {
                bad.seq -= 2;
                expect = Ack::Old;
            }
        }
        assert_eq!(s.ack(&bad), expect);
        assert_eq!(s.status(), held);
    }
    s.fail().unwrap();
    assert_eq!(read(&mut s, 1), bytes);
    assert!(s
        .seal(&Identity {
            digest: hash(b"other"),
            ..id.clone()
        })
        .is_err());
    s.unknown().unwrap();
    assert_eq!(s.ack(&id), Ack::Applied);
    assert_eq!(s.status().dirty, 1);
    assert!(s.status().age < held.age);
    let b = next(&mut s, 3);
    s.encode(1).unwrap();
    s.step();
    let before = s.records();
    assert!(s.reset(EPOCH).is_err());
    s.reset(EPOCH + 1).unwrap();
    assert!(s.status().lost);
    assert!(s.encode(1).is_err() && s.fail().is_err());
    assert!(s.freeze(EPOCH + 1, 1).is_err());
    assert_eq!(s.ack(&identity(&b, b"")), Ack::Lost);
    assert!(s.place(&[build(at(2, 2, 0), CRATE, 0)], &Bare).is_err());
    s.step();
    assert_eq!(s.records(), before);
    assert_eq!(s.status().frozen, Some(b));
    assert_eq!(s.status().dirty, 1);
}

#[test]
fn raw_values_at_the_byte_limit_and_retry_mid_character() {
    let c = mini();
    let make = |padding: usize| {
        Sim::new(
            c.clone(),
            Setup {
                id: "w".into(),
                scenario: "yard".into(),
                mode: Mode::Sandbox,
                height: 1,
                slots: SLOTS,
                stock: None,
                generator: Generator::new(
                    "bare",
                    1,
                    7,
                    json!({"a":"水".repeat(1000),"b":"x".repeat(padding)}),
                )
                .unwrap(),
            },
        )
        .unwrap()
    };
    let base = make(0).record(&Key::World).unwrap().len();
    for length in [4096, 4097, 270_000] {
        let mut s = make(length - base);
        let records = s.records();
        let b = s.initial(EPOCH, 1).unwrap();
        assert_eq!(s.encode(1).unwrap().bytes, b"[");
        s.step();
        s.fail().unwrap();
        let mut raw = vec![];
        let mut stream = vec![];
        loop {
            let part = s.encode(137).unwrap();
            let done = part.done;
            if let Some(r) = part.raw {
                assert_eq!(
                    r,
                    Raw {
                        key: Key::World,
                        rev: [EPOCH, 0],
                        length,
                        offset: raw.len()
                    }
                );
                raw.extend_from_slice(&part.bytes);
            }
            stream.extend(part.into_lines());
            if done {
                break;
            }
        }
        if length == 4096 {
            assert!(raw.is_empty());
        } else {
            assert_eq!(raw, records[&Key::World].as_bytes());
        }
        s.fail().unwrap();
        let mut partial = vec![];
        while !partial.ends_with(&[0xe6]) {
            let part = s.encode(1).unwrap();
            assert!(!part.done);
            partial.extend(part.into_lines());
        }
        s.fail().unwrap();
        assert_eq!(read(&mut s, 8192), stream);
        Disk::default().apply(&b, &stream, &records);
    }
}

fn example() -> (Arc<Content>, Sim) {
    let mut pack = mini_pack();
    let m = &mut pack["machines"];
    m[0]["ports"] = json!([{"face":"east","mode":"out","resource":ORE,"rate":5}]);
    m[2]["size"] = json!([1, 1, 1]);
    m[2]["ports"] = json!([{"face":"west","mode":"in","resource":ORE,"rate":5}]);
    m[3]["pipe"]["rate"] = json!(5);
    m.as_array_mut().unwrap().push(json!({
        "id":"mini:hall","name":"厂房","type":"crate","size":[2,2,1],
        "slots":{"mini:plate":2}
    }));
    let r = &mut pack["recipes"][1];
    r["duration_ticks"] = json!(4);
    r["energy_per_tick"] = json!(2);
    r["inputs"] = json!({"mini:ore":1});
    let c = Content::load(vec![pack]).unwrap();
    let mut s = stocked(&c, 1, &[(ORE, 10), (PLATE, 4)]);
    // The ticks of the example are those of a clock that never stops.
    s.restless();
    s.resume(EPOCH, head(40)).unwrap();
    for _ in 0..152 {
        s.step();
    }
    s.place(
        &[
            build(at(0, 0, 0), CRATE, 0),
            build(at(2, 0, 0), "mini:press", 0),
            pipe(at(1, 0, 0), PIPE, E | W),
        ],
        &Bare,
    )
    .unwrap();
    s.stop(Id(2), true).unwrap();
    for _ in 152..163 {
        s.step();
    }
    assert_eq!(s.put(Id(1), ORE, 10), Ok(10));
    (c, s)
}

#[test]
fn commits_41_through_44() {
    let (c, mut s) = example();
    let mut disk = Disk {
        head: Some(head(40)),
        ..Disk::default()
    };
    let [a, b, n, p, h] = [
        "machine/1",
        "machine/2",
        "network/3",
        "pipes/0/0/0/0",
        "machine/4",
    ]
    .map(|name| name.parse::<Key>().unwrap());
    let check = |records: &Records, tick: u64, qa: u64, qb: u64, credit: &str, due: &str| {
        let sim = load(&c, records).unwrap();
        assert_eq!(sim.tick(), tick);
        assert_eq!(stock(&sim, at(0, 0, 0), ORE), qa);
        assert_eq!(stock(&sim, at(2, 0, 0), ORE), qb);
        for id in [Id(1), Id(2)] {
            assert_eq!(machine(records, id)["ports"][0]["credit"], credit);
        }
        let tube = json_of(&records[&p]);
        assert_eq!(tube["cells"][0]["credit"], credit);
        assert_eq!(tube["cells"][0]["i"], 1);
        assert_eq!(tube["cells"][0]["links"], 5);
        let network = json_of(&records[&n]);
        assert_eq!(network["due"], due);
        assert_eq!(network["next"]["id"], "1");
        let built = records.contains_key(&h);
        assert_eq!(
            json_of(&records[&Key::World])["nextId"],
            if built { "5" } else { "4" }
        );
        assert_eq!(
            json_of(&records[&Key::Player])["stock"][PLATE],
            if built { "2" } else { "4" }
        );
        for x in [31, 32] {
            for y in [-1, 0] {
                assert_eq!(
                    sim.owner(at(x, y, 0)),
                    if built {
                        Owner::Machine(Id(4))
                    } else {
                        Owner::Nobody
                    }
                );
            }
        }
    };
    let r41 = s.records();
    let f41 = next(&mut s, 1);
    assert_eq!(f41.seq, 41);
    assert_eq!(
        disk.publish(&mut s, &f41, &r41),
        [a, b, n, p, Key::Player, Key::World]
    );
    check(&disk.records, 163, 10, 0, "10", "164");
    s.step();
    let r42 = s.records();
    let f42 = next(&mut s, 2);
    assert_eq!(f42.seq, 42);
    let mut bytes = vec![];
    while !bytes.ends_with(b"\n") {
        bytes.extend(s.encode(1).unwrap().bytes);
    }
    assert_eq!(
        serde_json::from_slice::<Value>(&bytes).unwrap()[0],
        "machine/1"
    );
    s.stop(Id(2), false).unwrap();
    s.step();
    bytes.extend(read(&mut s, 73));
    let id42 = seal(&mut s, &f42, &bytes);
    assert_eq!(disk.apply(&f42, &bytes, &r42), [a, b, n, p, Key::World]);
    check(&disk.records, 164, 7, 3, "0", "168");
    assert_eq!(
        machine(&r42, Id(1))["ports"][0]["served"],
        json!({"face":WEST,"id":"2","pos":{"x":2,"y":0,"z":0}})
    );
    assert_eq!(machine(&r42, Id(2))["done"], Value::Null);
    assert_eq!(s.ack(&id42), Ack::Applied);

    let r43 = s.records();
    let f43 = next(&mut s, 3);
    assert_eq!(f43.seq, 43);
    s.place(&[build(at(31, -1, 0), "mini:hall", 0)], &Bare)
        .unwrap();
    // This pack asks nothing for a building. Move some material into it before freezing.
    assert_eq!(s.put(Id(4), PLATE, 2), Ok(2));
    assert_eq!(disk.publish(&mut s, &f43, &r43), [b, Key::World]);
    check(&disk.records, 165, 7, 2, "0", "168");
    let press = machine(&r43, Id(2));
    // Four ticks from 165 on, paid for at the start.
    assert_eq!(press["done"], "168");
    assert_eq!(press["stopped"], false);
    assert_eq!(press["energy"], "8");
    assert_eq!(press["batches"], "0");
    assert_eq!(press["slots"][1]["stock"], 0);
    assert_eq!(press["slots"][1]["produced"], "0");

    let r44 = s.records();
    let f44 = next(&mut s, 4);
    assert_eq!(f44.seq, 44);
    assert_eq!(
        disk.publish(&mut s, &f44, &r44),
        [h, Key::Player, Key::World]
    );
    check(&disk.records, 165, 7, 2, "0", "168");
    assert_eq!(s.ack(&id42), Ack::Old);
    assert_eq!(s.status().age, None);
}

fn fresh(c: &Arc<Content>) -> Sim {
    let mut s = world(c, Mode::Sandbox, 2, Some(&[(ORE, 128), (PLATE, 20)])).unwrap();
    s.place(
        &[
            build(at(0, 0, 0), CRATE, 0),
            pipe(at(1, 0, 0), PIPE, E | W),
            build(at(2, 0, 0), CRATE, 0),
            build(at(5, 0, 0), "mini:well", 0),
        ],
        &Bare,
    )
    .unwrap();
    s.put(Id(1), ORE, 60).unwrap();
    s
}

fn action(s: &mut Sim, seed: u64) {
    let mut r = Rng(seed);
    let x = r.below(8) as i32 - 4;
    let p = at(x, r.pick(&[-1, 0, 1]), 0);
    let a = r.pick(&[at(0, 0, 0), at(2, 0, 0), p]);
    let qty = (1 + r.below(4)) as u32;
    match r.below(16) {
        0..=3 => {
            for _ in 0..qty {
                s.step();
            }
        }
        4..=5 => {
            let _ = s.place(&[build(p, CRATE, 0)], &Bare);
        }
        6..=7 => {
            let _ = s.place(&[clear(p)], &Bare);
        }
        8..=9 => {
            let _ = s.place(&[pipe(p, PIPE, r.pick(&[0, E | W, N | S, 15]))], &Bare);
        }
        10 => {
            let _ = s.undo(&Bare);
        }
        11 => {
            let _ = s.stop(a, r.below(2) == 0);
        }
        12 => {
            let _ = s.take(a, ORE, qty);
        }
        13 => {
            let _ = s.put(a, ORE, qty);
        }
        _ => {
            let port = Config {
                mode: r.pick(&[1, 2]),
                rate: qty,
                resource: Some(ORE.into()),
            };
            let _ = s.port(a, r.below(4) as u8, (r.below(3) != 0).then_some(&port));
        }
    }
}

// A world to start from, its ground, and something to do to it that a number decides.
struct Stage {
    content: Arc<Content>,
    land: Box<dyn Terrain>,
    start: Sim,
    act: fn(&mut Sim, &dyn Terrain, u64),
}
impl Stage {
    fn fresh(&self) -> Sim {
        self.load(&self.start.records())
    }
    fn load(&self, records: &Records) -> Sim {
        let records = records.iter().map(|(k, v)| (k.to_string(), v));
        Sim::load(self.content.clone(), "yard", SLOTS, &*self.land, records).unwrap()
    }
}
fn stages() -> Vec<Stage> {
    let mini = mini();
    let packs = Content::load(play_packs()).unwrap();
    let mut all = vec![Stage {
        start: fresh(&mini),
        content: mini,
        land: Box::new(Bare),
        act: |s, _, seed| action(s, seed),
    }];
    let mut yard = yard();
    yard["slots"] = json!(SLOTS);
    for mode in [Mode::Normal, Mode::Creative] {
        let (mut start, land) = scene(&packs, &yard, CORNER, mode);
        // Something to gather with and to make from, so that more of what is tried works.
        if mode == Mode::Creative {
            for id in ["play:iron_pick", "play:mallet", STONE, ROD] {
                start.give(id, 4).unwrap();
            }
        }
        all.push(Stage {
            start,
            content: packs.clone(),
            land: Box::new(land),
            act: |s, land, seed| {
                let _ = anything(&mut Rng(seed), s, true).run(s, land);
            },
        })
    }
    all
}

// Recreate the uninterrupted run from commands only. Neither its state nor its
// undo stack comes from the store. The continuation deliberately needs no history.
fn recover(stage: &Stage, disk: &Disk, trace: &[u64], seed: u64) {
    let mut original = stage.fresh();
    for &a in trace {
        (stage.act)(&mut original, &*stage.land, a);
    }
    let mut loaded = stage.load(&disk.records);
    assert_eq!(loaded.records(), original.records());
    let mut r = Rng(seed);
    for i in 0..600 {
        let p = at(r.below(8) as i32 - 4, 0, 0);
        let flag = r.below(2) == 0;
        if i % 11 == 0 {
            assert_eq!(loaded.stop(p, flag), original.stop(p, flag));
            assert_eq!(loaded.records(), original.records());
        }
        loaded.step();
        original.step();
        assert_eq!(
            loaded.records(),
            original.records(),
            "seed {seed}, tick {i}"
        );
    }
}

#[test]
fn interleaved_streams_and_crash_recovery() {
    let seeds = [1, 20261216, 0x1ee7_dead_beef, u64::MAX];
    let mut images = [0; 2];
    let mut rebound = 0;
    let stages = stages();
    for (stage, seed) in stages.iter().flat_map(|s| seeds.map(|n| (s, n))) {
        let mut r = Rng(seed);
        let mut disk = Disk::default();
        let mut s = stage.fresh();
        let mut trace = vec![];
        let mut committed = 0;
        let mut previous = None;
        let cut = 10 + r.below(130);
        let edit = |s: &mut Sim, r: &mut Rng, trace: &mut Vec<u64>| {
            let a = r.next();
            trace.push(a);
            (stage.act)(s, &*stage.land, a);
        };
        for i in 0..160 {
            if i != 0 {
                for _ in 0..1 + r.below(8) {
                    edit(&mut s, &mut r, &mut trace);
                }
                while s.dirty().is_empty() {
                    edit(&mut s, &mut r, &mut trace);
                }
            }
            let want = s.records();
            let boundary = trace.len();
            let f = if i == 0 {
                s.initial(EPOCH, 0).unwrap()
            } else {
                next(&mut s, i as u64)
            };
            let mut bytes = vec![];
            let mut prefix = vec![];
            let mut failed = false;
            loop {
                let budget = 1 + r.below(512);
                let chunk = s.encode(budget).unwrap();
                assert!((1..=budget).contains(&chunk.bytes.len()));
                let done = chunk.done;
                bytes.extend(chunk.into_lines());
                if i == cut && bytes.len() <= budget && !failed {
                    recover(stage, &disk, &trace[..committed], seed);
                }
                if r.below(3) == 0 {
                    edit(&mut s, &mut r, &mut trace);
                }
                if let Some(id) = &previous {
                    if r.below(6) == 0 {
                        assert_eq!(s.ack(id), Ack::Duplicate);
                    }
                }
                if !failed && r.below(9) == 0 {
                    failed = true;
                    prefix = std::mem::take(&mut bytes);
                    match r.below(2) {
                        0 => s.fail().unwrap(),
                        _ => s.rebind().unwrap(),
                    }
                } else if done {
                    break;
                }
            }
            assert!(bytes.starts_with(&prefix));
            // Batches with ground in them, and with hands that had moved on by now.
            let text = std::str::from_utf8(&bytes).unwrap();
            let has = |name: &str| text.lines().any(|l| l[2..].starts_with(name));
            images[0] += (has("player") && s.dirty().contains(&Key::Player)) as u32;
            images[1] += has("terrain") as u32;
            let mut id = seal(&mut s, &f, &bytes);
            // What was sealed turns out to be no good in storage, and another job takes over.
            let mut gone = None;
            if r.below(3) == 0 {
                s.rebind().unwrap();
                edit(&mut s, &mut r, &mut trace);
                assert!(s.bind(id.epoch, id.request, id.batch).is_err());
                assert_eq!(read(&mut s, 1 + r.below(900)), bytes);
                gone = Some(id.clone());
                id.batch += 1 + r.below(3) as u64;
                s.bind(id.epoch, id.request, id.batch).unwrap();
                s.seal(&id).unwrap();
                rebound += 1;
            }
            if let Some(gone) = gone.filter(|_| r.below(2) == 0) {
                let dirty = s.dirty().clone();
                assert_eq!(s.ack(&gone), Ack::Mismatch);
                assert_eq!((s.dirty(), s.status().frozen), (&dirty, Some(f.clone())));
            } else if r.below(3) == 0 {
                let mut future = id.clone();
                future.seq += 1;
                assert_eq!(s.ack(&future), Ack::Future);
                assert!(s.status().checking);
                s.fail().unwrap();
                edit(&mut s, &mut r, &mut trace);
                assert_eq!(read(&mut s, 1 + r.below(900)), bytes);
                s.seal(&id).unwrap();
            }
            disk.apply(&f, &bytes, &want);
            committed = boundary;
            if i == cut {
                recover(stage, &disk, &trace[..committed], seed);
            }
            if r.below(2) == 0 {
                s.unknown().unwrap();
            }
            for _ in 0..r.below(5) {
                edit(&mut s, &mut r, &mut trace);
            }
            let dirty = s.dirty().clone();
            assert_eq!(s.ack(&id), Ack::Applied);
            assert_eq!(s.dirty(), &dirty);
            assert_eq!(s.ack(&id), Ack::Duplicate);
            previous = Some(id);
        }
        let now = s.records();
        if let Some(f) = s.freeze(EPOCH, 160).unwrap() {
            disk.publish(&mut s, &f, &now);
        }
        assert_eq!(disk.records, now);
    }
    assert!(images[0] > 300 && images[1] > 5, "{images:?}");
    assert!(rebound > 300, "{rebound}");
}

// A batch whose job was given up goes out again under another one, the same to the byte.
#[test]
fn another_job_takes_over() {
    let (c, s) = example();
    let mut s = load(&c, &s.records()).unwrap();
    assert_eq!(s.rebind(), Err("idle"));
    s.resume(EPOCH, head(40)).unwrap();
    assert_eq!(s.rebind(), Err("idle"));
    s.step();
    let want = s.records();
    let f = next(&mut s, 5);
    // Before it is sealed, half read out, with changes made since to records in it.
    s.bind(EPOCH, 5, 20).unwrap();
    let start = s.encode(100).unwrap().bytes;
    s.step();
    let held = (s.dirty().clone(), s.status());
    s.rebind().unwrap();
    assert_eq!((s.dirty().clone(), s.status()), held);
    let bytes = read(&mut s, 64);
    assert!(bytes.starts_with(&start));
    for batch in [0, 19, 20] {
        assert_eq!(s.bind(EPOCH, 5, batch), Err("batch"));
    }
    assert_eq!(s.bind(EPOCH, 6, 21), Err("batch"));
    let mut old = identity(&f, &bytes);
    old.batch = 20;
    assert_eq!(s.seal(&old), Err("identity"));
    old.batch = 21;
    s.bind(EPOCH, 5, 21).unwrap();
    s.seal(&old).unwrap();
    // Nobody knows yet whether it was published, so nobody may send it again.
    s.unknown().unwrap();
    let held = (s.dirty().clone(), s.status());
    assert_eq!(s.rebind(), Err("unknown"));
    assert_eq!((s.dirty().clone(), s.status()), held);
    s.fail().unwrap();
    // After it is sealed.
    read(&mut s, 50);
    s.rebind().unwrap();
    s.step();
    let dirty = s.dirty().clone();
    assert_eq!(s.ack(&old), Ack::Unsealed);
    assert_eq!((s.dirty(), s.status().frozen), (&dirty, Some(f.clone())));
    assert!(s.status().checking);
    s.fail().unwrap();
    // One given up twice over without a job in between is still behind the last one.
    s.rebind().unwrap();
    assert_eq!(s.bind(EPOCH, 5, 21), Err("batch"));
    assert_eq!(read(&mut s, 4000), bytes);
    let new = Identity {
        batch: 30,
        ..old.clone()
    };
    s.bind(EPOCH, 5, 30).unwrap();
    s.seal(&new).unwrap();
    assert_eq!(s.ack(&old), Ack::Mismatch);
    assert_eq!((s.dirty(), s.status().frozen), (&dirty, Some(f.clone())));
    assert_eq!(s.ack(&new), Ack::Applied);
    assert_eq!(s.ack(&old), Ack::Mismatch);
    assert_eq!((s.dirty(), s.status().frozen), (&dirty, None));
    let mut disk = Disk {
        head: Some(head(40)),
        records: want.clone(),
        ..Disk::default()
    };
    disk.apply(&f, &bytes, &want);
    // What has changed since goes into the next one.
    let want = s.records();
    let f = next(&mut s, 6);
    assert_eq!(f.seq, 42);
    disk.publish(&mut s, &f, &want);
    assert!(s.dirty().is_empty());
    s.step();
    next(&mut s, 7);
    s.reset(EPOCH + 1).unwrap();
    assert_eq!(s.rebind(), Err("lost"));
}

// What is taken from the ground and into the stock after a freeze is not in the batch.
#[test]
fn hands_and_ground_are_saved_as_they_were() {
    let content = Content::load(play_packs()).unwrap();
    let (mut s, land) = scene(&content, &yard(), CORNER, Mode::Creative);
    s.give("play:iron_pick", 1).unwrap();
    let mine = |s: &mut Sim, x: i32, y: i32, z: u32| {
        let cell = at(CORNER[0] + x, CORNER[1] + y, z);
        s.gather(cell, Some("play:iron_pick"), &land).unwrap();
        s.step();
        s.step();
        assert!(s.harvest().unwrap().gone);
        Key::Terrain(cell.block())
    };
    let ground = mine(&mut s, 10, 1, 0);
    let root = s.initial(EPOCH, 0).unwrap();
    let before = s.records();
    assert_eq!(mine(&mut s, 10, 2, 1), ground);
    let after = s.records();
    let mut disk = Disk::default();
    assert_eq!(
        disk.publish(&mut s, &root, &before),
        [Key::Player, ground, Key::World]
    );
    let f = next(&mut s, 1);
    assert_eq!(
        disk.publish(&mut s, &f, &after),
        [Key::Player, ground, Key::World]
    );
    let left = |r: &Records| json_of(&r[&ground])["features"].as_array().unwrap().len();
    assert_eq!((left(&before), left(&after)), (1, 2));
}

#[test]
fn ten_thousand_keys_are_lazy() {
    let mut pack = mini_pack();
    pack["machines"][0]["ports"] = json!([]);
    let c = Content::load(vec![pack]).unwrap();
    let mut s = sandbox(&c, 1);
    s.resume(EPOCH, head(10)).unwrap();
    let edits: Vec<_> = (0..10_000).map(|x| build(at(x, 0, 0), CRATE, 0)).collect();
    s.place(&edits, &Bare).unwrap();
    let f = next(&mut s, 1);
    assert_eq!(f.count, 10_001);
    let start = s.status().bytes;
    assert!(start < 100 * 10_001);
    assert_eq!(s.encode(1).unwrap().bytes, b"[");
    let one = s.status().bytes;
    assert!(one > start && one - start < 1024);
    s.stop(Id(1), true).unwrap();
    assert_eq!(s.status().bytes, one);
    s.stop(Id(2), true).unwrap();
    assert!(s.status().bytes > one);
}

#[test]
fn initial_skips_removed_keys_and_counters_do_not_wrap() {
    let c = mini();
    let mut s = sandbox(&c, 1);
    let p = at(-33, -1, 0);
    s.place(&[pipe(p, PIPE, E)], &Bare).unwrap();
    s.place(&[clear(p)], &Bare).unwrap();
    let before = s.records();
    let root = s.initial(u64::MAX, u64::MAX).unwrap();
    assert_eq!(root.count, 2);
    s.place(&[pipe(p, PIPE, E | W)], &Bare).unwrap();
    let mut disk = Disk::default();
    assert_eq!(
        disk.publish(&mut s, &root, &before),
        [Key::Player, Key::World]
    );
    assert_eq!(s.freeze(u64::MAX, 0), Err("request"));
    assert!(s.status().dirty > 0);

    let mut s = load(&c, &disk.records).unwrap();
    s.resume(EPOCH, head(u64::MAX)).unwrap();
    s.restless();
    s.step();
    let held = s.status();
    assert_eq!(s.freeze(EPOCH, 1), Err("seq"));
    assert_eq!(s.status(), held);
}

// How long a batch of ten thousand machines takes to write, by kind:
// node scripts/core.js test --release -p sim-core --test open_freeze -- --ignored --nocapture
#[test]
#[ignore]
fn the_cost_of_writing_ten_thousand() {
    let kinds = [
        (mini_pack(), CRATE, 2),
        (base_pack(), "base:chest", 2),
        (base_pack(), "base:steam_furnace", 3),
    ];
    for (pack, kind, side) in kinds {
        let content = Content::load(vec![pack]).unwrap();
        let mut s = sandbox(&content, 4);
        let edits = (0..10_000).map(|n| build(at(n % 100 * side, n / 100 * side, 0), kind, 0));
        s.place(&edits.collect::<Vec<_>>(), &Bare).unwrap();
        let records = s.records();
        let runs = (0..7).map(|_| {
            let mut s = load(&content, &records).unwrap();
            s.initial(EPOCH, 0).unwrap();
            let (clock, mut bytes) = (std::time::Instant::now(), 0);
            loop {
                let chunk = s.encode(8192).unwrap();
                bytes += chunk.bytes.len();
                if chunk.done {
                    return (clock.elapsed(), bytes);
                }
            }
        });
        let mut runs: Vec<_> = runs.collect();
        runs.sort();
        println!("{kind}: {:?}, {} bytes", runs[3].0, runs[3].1);
    }
}
