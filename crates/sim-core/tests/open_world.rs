mod open_kit;
use open_kit::*;
use serde_json::{json, Value};
use sim_core::open::*;
use std::{collections::BTreeMap, sync::Arc};

const ORE: &str = "mini:ore";
const PLATE: &str = "mini:plate";
const ITEM: &str = "mini:item_pipe";
const FLUID: &str = "mini:fluid_pipe";
const CRATE: &str = "mini:crate";
const PRESS: &str = "mini:press";
const WELL: &str = "mini:well";

// A store of ore feeding a press that covers four blocks, with its own well, and a store
// for the plates. Everything is placed relative to the press.
fn plant(dx: i32, dy: i32) -> Vec<Edit> {
    let o = |x: i32, y: i32| at(31 + x + dx, -1 + y + dy, 0);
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
    ]
}
fn refused<T: std::fmt::Debug>(r: Result<T, Refused>) -> &'static str {
    r.unwrap_err().why
}

// Two plants 100000 cells apart: nothing is kept for what lies between them, and a world
// saved and loaded on the way runs on tick for tick like the one that was not.
#[test]
fn two_far_bases() {
    let content = mini();
    let mut w = Checked::new(stocked(&content, 4, &[(ORE, 300)]), mini_pack());
    w.place(&plant(0, 0));
    // Two blocks east and two north of the corner the press stands on, on one layer.
    let near = w.sim.layers();
    assert_eq!(near, 4);
    w.place(&plant(100_000, 100_000));
    assert!(w.sim.layers() <= 2 * near + 2, "{}", w.sim.layers());
    let far = |x: i32, y: i32| at(100_000 + x, 100_000 + y, 0);
    for store in [at(27, -1, 0), far(27, -1)] {
        assert_eq!(w.run(|s| s.put(store, ORE, 150)), Ok(120 + 30));
    }
    w.step(400);
    // Cut the near plant off and put it back, and take the far store down once it is empty.
    w.place(&[clear(at(34, 0, 0))]);
    w.step(30);
    let mut twin = load(&content, &w.records).unwrap();
    for _ in 0..600 {
        w.step(1);
        twin.step();
        assert_eq!(twin.records(), w.records);
    }
    w.place(&[pipe(at(34, 0, 0), ITEM, E | W)]);
    w.step(2000);
    for end in [at(36, 0, 0), far(36, 0)] {
        assert_eq!(stock(&w.sim, end, PLATE), 75);
        assert_eq!(w.run(|s| s.take(end, PLATE, 100)), Ok(75));
    }
    assert_eq!(totals(&w.records)[PLATE], 150);
    assert!(!totals(&w.records).contains_key(ORE));
    // Everything that is empty can go, and what stays runs on.
    let pieces = plant(100_000, 100_000);
    let pieces = pieces.iter().filter(|e| {
        let id = e.id.as_deref().unwrap();
        id != PRESS && id != WELL
    });
    let pieces: Vec<_> = pieces.map(|e| clear(e.at)).collect();
    w.place(&pieces);
    w.step(10);
}

// The first test of the plan: the press on four blocks, a cut and a repair, and a fresh
// start from the records at ticks picked at random.
#[test]
fn the_first_route_survives_restarts() {
    for seed in 0..4 {
        let content = mini();
        let mut rng = Rng(seed);
        let mut w = Checked::new(stocked(&content, 2, &[(ORE, 200)]), mini_pack());
        w.place(&plant(0, 0));
        let press = id_at(&w.sim, at(31, -1, 0));
        assert_eq!(id_at(&w.sim, at(32, 0, 0)), press);
        w.run(|s| s.put(at(27, -1, 0), ORE, 200)).unwrap();
        // The same commands on a world that is never restarted.
        let mut steady = load(&content, &w.records).unwrap();
        let cut = 50 + rng.below(300) as u64;
        let fix = cut + 1 + rng.below(200) as u64;
        let mut restart = 1 + rng.below(90) as u64;
        // By turns and not by ticks: the clock stands still while nothing goes on.
        for tick in 0..2600 {
            let edit = if tick == cut {
                Some(clear(at(33, 0, 0)))
            } else if tick == fix {
                Some(pipe(at(33, 0, 0), ITEM, E | W))
            } else {
                None
            };
            if let Some(edit) = edit {
                w.place(std::slice::from_ref(&edit));
                steady.place(&[edit], &Bare).unwrap();
            }
            if tick == restart {
                w = Checked::new(load(&content, &w.records).unwrap(), mini_pack());
                restart += 1 + rng.below(90) as u64
            }
            w.step(1);
            steady.step();
            assert_eq!(steady.records(), w.records, "seed {seed} tick {tick}");
        }
        assert_eq!(stock(&w.sim, at(36, 0, 0), PLATE), 100);
        assert!(!totals(&w.records).contains_key(ORE));
    }
}

fn pos(v: &Value) -> Pos {
    let n = |i: usize| v[i].as_i64().unwrap();
    at(n(0) as i32, n(1) as i32, n(2) as u32)
}
// The shared command trace, in a sandbox that has a stock: it carries and undoes.
//
// The last digest pins the rules and the records at once. It changes with either, and
// with the rules of the test pack; then it is to be replaced by the one printed.
#[test]
fn the_shared_trace() {
    let trace: Value = json_of(include_str!("data/open/trace.json"));
    let content = mini();
    let layers = trace["world"]["layers"].as_u64().unwrap() as u32;
    let player: BTreeMap<String, u64> =
        serde_json::from_value(trace["world"]["player"].clone()).unwrap();
    let player: Vec<_> = player.iter().map(|(id, &n)| (id.as_str(), n)).collect();
    let sim = world(&content, Mode::Sandbox, layers, Some(&player)).unwrap();
    let mut w = Checked::new(sim, mini_pack());
    let mut rng = Rng(1);
    for s in trace["steps"].as_array().unwrap() {
        let face = || s["face"].as_u64().unwrap() as u8;
        match s["do"].as_str().unwrap() {
            "edit" => {
                let edit = |e: &Value| Edit {
                    at: pos(&e["at"]),
                    id: e["id"].as_str().map(str::to_owned),
                    rot: e["rot"].as_u64().unwrap_or(0) as u8,
                    links: e["links"].as_u64().unwrap_or(0) as u8,
                };
                let edits: Vec<_> = s["set"].as_array().unwrap().iter().map(edit).collect();
                let done = w.run(|sim| sim.place(&edits, &Bare));
                assert_eq!(done.is_err(), s["fails"] == true, "{s}: {done:?}");
            }
            "undo" => w.run(|sim| sim.undo(&Bare)).unwrap(),
            "port" => {
                let config: Option<Config> = serde_json::from_value(s["config"].clone()).unwrap();
                w.run(|sim| sim.port(pos(&s["at"]), face(), config.as_ref()))
                    .unwrap()
            }
            "stop" => w
                .run(|sim| sim.stop(pos(&s["at"]), s["stopped"] == true))
                .unwrap(),
            "put" | "take" => {
                let (at, id) = (pos(&s["at"]), s["resource"].as_str().unwrap());
                let amount = s["amount"].as_u64().unwrap() as u32;
                let moved = match s["do"] == "take" {
                    true => w.run(|sim| sim.take(at, id, amount)),
                    false => w.run(|sim| sim.put(at, id, amount)),
                };
                assert_eq!(json!(moved.unwrap()), s["moved"], "{s}");
            }
            "step" => {
                // Every stretch is run in two parts with a look at a reloaded copy between.
                let ticks = s["ticks"].as_u64().unwrap() as u32;
                let first = rng.below(ticks as usize) as u32;
                w.step(first);
                let mut twin = load(&content, &w.records).unwrap();
                for _ in first..ticks {
                    w.step(1);
                    twin.step();
                }
                assert_eq!(twin.records(), w.records, "{s}");
            }
            "expect" => {
                let player = json_of(&w.records[&Key::Player]);
                let held = player["stock"].as_object().unwrap();
                let want = s["player"].as_object().unwrap();
                assert_eq!(held.len(), want.len());
                for (id, n) in want {
                    assert_eq!(held[id], n.to_string(), "{id}");
                }
                for group in s["stock"].as_array().unwrap() {
                    for (id, n) in group["items"].as_object().unwrap() {
                        let cells = group["at"].as_array().unwrap().iter();
                        let sum: u64 = cells.map(|c| stock(&w.sim, pos(c), id)).sum();
                        assert_eq!(json!(sum), *n, "{id} {group}");
                    }
                }
            }
            other => panic!("{other}"),
        }
    }
    // 2000 ticks are asked for; the world is at rest for the others.
    assert_eq!(w.sim.tick(), 1815);
    assert_eq!(digest_of(&w.records), TRACE);
}
const TRACE: &str = "f187d56f34fa22bac3ff669da8e60fba";

#[test]
fn a_batch_holds_or_leaves_nothing() {
    let content = mini();
    let end = i32::MAX;
    let mut w = Checked::new(sandbox(&content, 4), mini_pack());
    w.place(&plant(0, 0));
    w.place(&[build(at(50, 0, 0), WELL, 0), pipe(at(0, 0, 0), ITEM, E)]);
    let loaded = conjure(&w.sim, &content, at(27, -1, 0), &[(ORE, 10)]).unwrap();
    let mut w = Checked::new(loaded, mini_pack());
    w.step(3);
    let good = || {
        vec![
            build(at(-40, -40, 2), PRESS, 1),
            pipe(at(-41, -40, 2), ITEM, 63),
            pipe(at(0, 0, 0), ITEM, W),
            clear(at(34, 0, 0)),
        ]
    };
    let spare = at(-100, -100, 0);
    let cases = [
        (build(spare, "mini:nothing", 0), "unknown"),
        (build(spare, ORE, 0), "unknown"),
        (build(spare, CRATE, 4), "rot"),
        (build(spare, ITEM, 1), "rot"),
        (
            Edit {
                rot: 1,
                ..clear(at(27, -1, 0))
            },
            "rot",
        ),
        (pipe(spare, ITEM, 64), "links"),
        (pipe(spare, CRATE, 1), "links"),
        (
            Edit {
                links: 1,
                ..clear(at(35, 0, 0))
            },
            "links",
        ),
        // On something, on a corner of something, on an edit of the same batch.
        (build(at(28, -1, 0), CRATE, 0), "occupied"),
        (build(at(30, -2, 0), PRESS, 0), "occupied"),
        (build(at(-39, -39, 2), CRATE, 0), "occupied"),
        (pipe(at(28, -1, 0), ITEM, E | W), "occupied"),
        (pipe(at(28, -1, 0), FLUID, E | W), "occupied"),
        (build(at(34, 0, 0), CRATE, 0), "occupied"),
        (clear(at(34, 0, 0)), "occupied"),
        (clear(spare), "empty"),
        (clear(at(end, end, 3)), "empty"),
        (clear(at(32, 0, 0)), "anchor"),
        (clear(at(27, -1, 0)), "stock"),
        (clear(at(50, 0, 0)), "running"),
        // Past the last layer and past the last cell, whole or in part.
        (build(at(0, 5, 4), CRATE, 0), "bounds"),
        (build(at(0, 5, u32::MAX), CRATE, 0), "bounds"),
        (clear(at(0, 5, 4)), "bounds"),
        (build(at(end, 0, 0), PRESS, 0), "bounds"),
        (build(at(0, end, 0), PRESS, 2), "bounds"),
    ];
    for (bad, why) in cases {
        for k in 0..=good().len() {
            let mut edits = good();
            edits.insert(k, bad.clone());
            assert_eq!(
                refused(w.run(|s| s.place(&edits, &Bare))),
                why,
                "{bad:?} {k}"
            );
        }
        // These two only clash with the rest of the batch.
        if bad.at != at(34, 0, 0) && bad.at != at(-39, -39, 2) {
            assert_eq!(refused(w.run(|s| s.place(&[bad], &Bare))), why);
        }
    }
    assert_eq!(refused(w.run(|s| s.place(&[], &Bare))), "empty");
    // The good ones alone go through, and the first id is the next there was.
    let next = json_of(&w.records[&Key::World])["nextId"].clone();
    w.place(&good());
    assert_eq!(json!(id_at(&w.sim, at(-39, -39, 2))), next);
}
#[test]
fn the_ends_of_the_world_can_be_built_on() {
    let content = mini();
    let mut w = Checked::new(sandbox(&content, 2), mini_pack());
    let (low, high) = (i32::MIN, i32::MAX);
    w.place(&[
        build(at(low, low, 1), PRESS, 0),
        build(at(high - 1, high - 1, 1), PRESS, 3),
        build(at(high, low, 0), WELL, 0),
        pipe(at(low, high, 0), ITEM, 63),
    ]);
    assert_eq!(id_at(&w.sim, at(high, high, 1)), Id(2));
    w.step(30);
    let mut twin = load(&content, &w.records).unwrap();
    for _ in 0..30 {
        w.step(1);
        twin.step();
    }
    assert_eq!(twin.records(), w.records);
    for p in [at(low, low, 1), at(high - 1, high - 1, 1), at(low, high, 0)] {
        w.place(&[clear(p)]);
    }
    assert_eq!(w.sim.layers(), 1);
}

#[test]
fn ids_are_never_given_twice_but_come_back_with_an_undo() {
    let content = mini();
    let mut w = Checked::new(sandbox(&content, 4), mini_pack());
    let p = at(-1, -1, 0);
    w.place(&[build(p, CRATE, 0), pipe(at(0, -1, 0), ITEM, W | E)]);
    let first = id_at(&w.sim, p);
    let config = Config {
        resource: Some(PLATE.into()),
        mode: 3,
        rate: 5,
    };
    w.run(|s| s.port(p, UP.ilog2() as u8, Some(&config)))
        .unwrap();
    w.run(|s| s.stop(first, true)).unwrap();
    // Long enough for all the credit there is: taking the crate away wakes its domain,
    // and whatever that had coming would be counted then.
    w.step(24);
    let before = w.records.clone();
    w.place(&[clear(p), clear(at(0, -1, 0))]);
    assert_eq!(w.sim.layers(), 0);
    assert!(!w.records.contains_key(&Key::Machine(first)));
    // Ports, credit and all, under the same id; only the domain is a new one.
    w.run(|s| s.undo(&Bare)).unwrap();
    assert_eq!(id_at(&w.sim, p), first);
    for (key, text) in &before {
        if !matches!(key, Key::World | Key::Network(_)) {
            assert_eq!(&w.records[key], text);
        }
    }
    let mut twin = load(&content, &w.records).unwrap();
    for _ in 0..20 {
        w.step(1);
        twin.step();
        assert_eq!(twin.records(), w.records);
    }
    assert!(w.sim.has_undo());
    assert!(!twin.has_undo());
    assert_eq!(refused(twin.undo(&Bare)), "history");
    // Built again by hand it is another one.
    w.place(&[clear(p)]);
    w.place(&[build(p, CRATE, 0)]);
    let second = id_at(&w.sim, p);
    assert!(second > first);
    assert_eq!(machine(&w.records, second)["ports"][0]["credit"], "0");
    w.run(|s| s.undo(&Bare)).unwrap();
    w.run(|s| s.undo(&Bare)).unwrap();
    assert_eq!(id_at(&w.sim, p), first);
}
#[test]
fn undo_goes_back_64_batches_and_keeps_to_the_rules() {
    let content = mini();
    let mut w = Checked::new(sandbox(&content, 1), mini_pack());
    assert!(!w.sim.has_undo());
    // The last pipe leads to a store, or it would never have any credit.
    w.place(&[build(at(70, 0, 0), CRATE, 0)]);
    for x in 0..70 {
        w.place(&[pipe(at(x, 0, 0), ITEM, if x == 69 { E } else { 0 })])
    }
    assert!(w.sim.has_undo());
    // Relinking is undone as what it is: the pipe keeps its credit.
    w.step(4);
    w.place(&[pipe(at(69, 0, 0), ITEM, W | E)]);
    w.run(|s| s.undo(&Bare)).unwrap();
    let (page, i) = Page::of(at(69, 0, 0));
    let cells = json_of(&w.records[&Key::Pipes(page)])["cells"].clone();
    let cell = cells.as_array().unwrap().iter().find(|c| c["i"] == i);
    assert_eq!(cell.unwrap()["links"], E);
    assert_ne!(cell.unwrap()["credit"], "0");
    for x in (7..70).rev() {
        w.run(|s| s.undo(&Bare)).unwrap();
        assert_eq!(w.sim.owner(at(x, 0, 0)), Owner::Nobody);
    }
    assert!(!w.sim.has_undo());
    assert_eq!(refused(w.run(|s| s.undo(&Bare))), "history");
    assert_eq!(w.sim.owner(at(6, 0, 0)), Owner::Pipe);
    // What was built and has started since cannot be undone, until it is done.
    w.place(&[build(at(0, 5, 0), WELL, 0)]);
    w.step(1);
    assert_eq!(refused(w.run(|s| s.undo(&Bare))), "running");
    w.run(|s| s.stop(at(0, 5, 0), true)).unwrap();
    w.step(20);
    assert_eq!(refused(w.run(|s| s.undo(&Bare))), "stock");
    // Outside a sandbox there is no undo at all.
    let normal = world(&content, Mode::Normal, 1, Some(&[])).unwrap();
    let mut w = Checked::new(normal, mini_pack());
    w.place(&[pipe(at(0, 0, 0), ITEM, 0)]);
    assert_eq!(refused(w.run(|s| s.undo(&Bare))), "history");
}

#[test]
fn hands_carry_what_fits() {
    let content = mini();
    let (p, q) = (at(0, 0, 0), at(5, 0, 0));
    let mut sim = stocked(&content, 1, &[(ORE, 1400), (PLATE, 1)]);
    let built = [build(p, CRATE, 0), build(q, PRESS, 0)];
    sim.place(&built, &Bare).unwrap();
    let sim = conjure(&sim, &content, p, &[(ORE, 200)]).unwrap();
    let mut w = Checked::new(sim, mini_pack());
    let id = id_at(&w.sim, p);
    // The crate holds 1000.
    assert_eq!(w.run(|s| s.put(p, ORE, 1200)), Ok(800));
    assert_eq!(w.run(|s| s.put(id, ORE, 1)), Ok(0));
    assert_eq!(w.run(|s| s.put(id, PLATE, u32::MAX)), Ok(1));
    assert_eq!(w.run(|s| s.put(q, ORE, 100)), Ok(16));
    // The stock has 24 slots of 64. With 1484 of ore every one of them is started, so
    // there is room for 52 more and for nothing else.
    assert_eq!(w.run(|s| s.take(p, ORE, 900)), Ok(900));
    assert_eq!(w.run(|s| s.take(p, PLATE, 5)), Ok(0));
    assert_eq!(w.run(|s| s.take(p, ORE, u32::MAX)), Ok(52));
    assert_eq!(w.run(|s| s.take(p, ORE, 1)), Ok(0));
    assert_eq!(stock(&w.sim, p, ORE), 48);
    let player = json_of(&w.records[&Key::Player]);
    assert_eq!(player["stock"], json!({ORE:"1536"}));
    for (at, id) in [(q, "mini:water"), (q, "mini:none"), (at(9, 9, 0), ORE)] {
        assert_eq!(refused(w.run(|s| s.put(at, id, 1))), "carry");
    }
    assert_eq!(refused(w.run(|s| s.take(Id(99), ORE, 1))), "carry");
    // What can be carried is a matter of having a stock, not of the mode.
    let mut free = sandbox(&content, 1);
    free.place(&[build(p, CRATE, 0)], &Bare).unwrap();
    assert_eq!(refused(free.put(p, ORE, 1)), "carry");
    for mode in [Mode::Normal, Mode::Creative] {
        assert_eq!(world(&content, mode, 1, None).err(), Some("setup"));
        let mut sim = world(&content, mode, 1, Some(&[(ORE, 9)])).unwrap();
        sim.place(&[build(p, CRATE, 0)], &Bare).unwrap();
        assert_eq!(sim.put(p, ORE, 10), Ok(9));
        assert_eq!(refused(sim.undo(&Bare)), "history");
    }
    let mut sim = world(&content, Mode::Sandbox, 1, Some(&[(ORE, 9)])).unwrap();
    sim.place(&[build(p, CRATE, 0)], &Bare).unwrap();
    assert_eq!(sim.put(p, ORE, 10), Ok(9));
    assert_eq!(refused(sim.undo(&Bare)), "stock");
    assert_eq!(sim.take(p, ORE, 10), Ok(9));
    sim.undo(&Bare).unwrap();
    assert_eq!(sim.owner(p), Owner::Nobody);
}

// Faces, sockets and stopping, on the machines players build.
#[test]
fn ports_and_hatches() {
    let content = base();
    let mut w = Checked::new(sandbox(&content, 4), base_pack());
    let (crusher, kiln, chest) = (at(0, 0, 0), at(10, 0, 0), at(20, 0, 0));
    let washer = at(40, 0, 0);
    w.place(&[
        build(crusher, "base:crusher", 0),
        build(washer, "base:washer", 0),
        build(kiln, "base:kiln", 1),
        build(chest, "base:chest", 0),
        pipe(at(21, 0, 0), "base:item_pipe", W),
    ]);
    let config = |resource: Option<&str>, mode, rate| Config {
        resource: resource.map(Into::into),
        mode,
        rate,
    };
    let ports = |w: &Checked, p| machine(&w.records, id_at(&w.sim, p))["ports"].clone();
    let mut no = |p: Pos, face: u8, c: Option<Config>| {
        assert_eq!(
            refused(w.run(|s| s.port(p, face, c.as_ref()))),
            "port",
            "{p:?} {face}"
        )
    };
    let ore = || Some(config(Some("base:ore"), 1, 4));
    // Inside, nowhere, on a pipe, on nothing, and on a face without a hatch.
    no(crusher, EAST, ore());
    no(crusher, 6, ore());
    no(at(21, 0, 0), WEST, ore());
    no(at(30, 0, 0), WEST, ore());
    no(crusher, NORTH, ore());
    no(crusher, NORTH, None);
    // Against the hatch, above its rate, of a resource the machine has no slot for.
    no(crusher, WEST, Some(config(Some("base:ore"), 2, 4)));
    no(crusher, WEST, Some(config(Some("base:ore"), 1, 17)));
    no(crusher, WEST, Some(config(Some("base:waste"), 1, 4)));
    // Of the other kind than the hatch carries, though the machine has a slot for it.
    no(washer, WEST, Some(config(Some("base:water"), 1, 4)));
    no(washer, NORTH, Some(config(Some("base:crushed"), 1, 4)));
    no(washer, NORTH, Some(config(None, 1, 4)));
    for (mode, rate) in [(0, 4), (4, 4), (1, 0)] {
        no(chest, EAST, Some(config(None, mode, rate)));
    }
    no(chest, EAST, Some(config(Some("base:water"), 1, 4)));
    w.run(|s| s.port(crusher, WEST, ore().as_ref())).unwrap();
    assert_eq!(ports(&w, crusher)[0]["rate"], 4);
    w.run(|s| s.port(crusher, WEST, None)).unwrap();
    assert_eq!(ports(&w, crusher).as_array().unwrap().len(), 1);
    w.run(|s| s.port(chest, EAST, Some(&config(None, 3, 9))))
        .unwrap();
    // The free socket is on the west of cell (0,1), which a quarter turn makes the north
    // of cell (1,0). It opens for what the recipe moves that way.
    let socket = at(11, 0, 0);
    for (p, face, hatch) in [
        (socket, NORTH, Some("base:fluid_in")),
        (socket, NORTH, Some("base:kiln")),
        (socket, EAST, Some("base:item_in")),
        (chest, NORTH, Some("base:item_in")),
        (crusher, WEST, Some("base:item_in")),
        (crusher, WEST, None),
    ] {
        assert_eq!(refused(w.run(|s| s.hatch(p, face, hatch))), "socket");
    }
    let opened = |w: &Checked| {
        let ports = ports(w, kiln);
        let ports = ports.as_array().unwrap().iter();
        let mut ports = ports.filter(|p| p["at"] == json!([1, 0, 0]) && p["face"] == NORTH);
        ports
            .next()
            .map(|p| (p["resource"].clone(), p["mode"].clone()))
    };
    for (hatch, resource, mode) in [
        ("base:item_in", "base:waste", 1),
        ("base:item_out", "base:brick", 2),
    ] {
        w.run(|s| s.hatch(socket, NORTH, Some(hatch))).unwrap();
        assert_eq!(opened(&w), Some((json!(resource), json!(mode))));
    }
    let kept = load(&content, &w.records).unwrap();
    assert_eq!(kept.records(), w.records);
    w.run(|s| s.hatch(socket, NORTH, None)).unwrap();
    assert_eq!(opened(&w), None);
    assert_eq!(refused(w.run(|s| s.stop(at(21, 0, 0), true))), "empty");
    assert_eq!(refused(w.run(|s| s.stop(Id(999), true))), "empty");
}

// Ground that is partly known: rock at (5,0,0), water from y = 10 on, no rule above the
// bottom layer, and nothing loaded from x = 64 on.
struct Coast(Arc<Content>);
impl Terrain for Coast {
    fn at(&self, p: Pos) -> Ground {
        let floor = |id| Ground::Floor(self.0.floor(id).unwrap());
        match p {
            Pos { x: 64.., .. } => Ground::Unloaded,
            Pos { x: 5, y: 0, z: 0 } => Ground::Blocked,
            Pos { z: 1.., .. } => Ground::Air,
            Pos { y: 10.., .. } => floor("base:floor_water"),
            _ => floor("base:floor_grass"),
        }
    }
}
#[test]
fn the_ground_has_a_say() {
    let content = base();
    let coast = Coast(content.clone());
    let mut w = Checked::new(sandbox(&content, 4), base_pack());
    let mut no = |edits: &[Edit], why| {
        assert_eq!(refused(w.run(|s| s.place(edits, &coast))), why, "{edits:?}")
    };
    let chest = |x, y, z| build(at(x, y, z), "base:chest", 0);
    no(&[build(at(4, 0, 0), "base:crusher", 0)], "spot");
    no(&[chest(0, 10, 0)], "floor");
    no(&[build(at(0, 9, 0), "base:crusher", 0)], "floor");
    no(&[build(at(0, 5, 0), "base:pump", 0)], "ground");
    no(&[build(at(0, 10, 1), "base:pump", 0)], "ground");
    // Every block that is needed is named, once, and only when nothing else is wrong.
    let unknown = [chest(0, 0, 0), chest(64, 0, 0), chest(70, 1, 0)];
    let wide = build(at(95, 31, 0), "base:crusher", 0);
    let block = |x, y| Block { x, y };
    let refusal = w.run(|s| s.place(&[&unknown[..], &[wide]].concat(), &coast));
    assert_eq!(
        refusal.unwrap_err(),
        Refused {
            why: "unloaded",
            missing: vec![block(2, 0), block(3, 0), block(2, 1), block(3, 1)]
        }
    );
    let bad = [&unknown[..], &[chest(5, 0, 0)]].concat();
    assert_eq!(refused(w.run(|s| s.place(&bad, &coast))), "spot");
    let good = [
        build(at(0, 9, 0), "base:pump", 1),
        build(at(4, 0, 1), "base:crusher", 0),
        chest(0, 12, 1),
    ];
    w.run(|s| s.place(&good, &coast)).unwrap();
    // A world is only loaded onto ground that is there and lets it stand.
    let load = |terrain: &dyn Terrain| {
        let records = w.records.iter().map(|(k, v)| (k.to_string(), v));
        Sim::load(content.clone(), "yard", SLOTS, terrain, records).map(|s| s.records())
    };
    assert_eq!(load(&coast).as_ref(), Ok(&w.records));
    struct All(Ground);
    impl Terrain for All {
        fn at(&self, _: Pos) -> Ground {
            self.0
        }
    }
    let lost = load(&All(Ground::Unloaded)).unwrap_err();
    assert_eq!((lost.why, lost.missing), ("unloaded", vec![block(0, 0)]));
    assert_eq!(load(&All(Ground::Blocked)).unwrap_err().why, "spot");
}

// Everything at random, in a small space where most of it meets: commands that hold and
// commands that do not, ticks in between. `Checked` looks after every single one, and a
// copy loaded from the records follows along.
struct Field<'a> {
    content: Arc<Content>,
    pack: Value,
    // From (27,-4,0), so that four blocks meet in it.
    size: [usize; 3],
    kinds: &'a [&'a str],
    hatches: &'a [&'a str],
}
fn churn(f: &Field, sim: Sim, seed: u64) -> [usize; 4] {
    let mut rng = Rng(seed);
    let content = &f.content;
    let pipes: Vec<&str> = f
        .kinds
        .iter()
        .copied()
        .filter(|k| k.ends_with("pipe"))
        .collect();
    let mut w = Checked::new(sim, f.pack.clone());
    let mut twin = load(content, &w.records).unwrap();
    let resources: Vec<String> = w.pack["resources"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["id"].as_str().unwrap().to_owned())
        .collect();
    let (mut held, mut refusals) = (0, 0);
    for round in 0..260 {
        let cell = |rng: &mut Rng| {
            let [x, y, z] = f.size.map(|n| rng.below(n));
            at(27 + x as i32, -4 + y as i32, z as u32)
        };
        let spot = cell(&mut rng);
        // Most commands go to something that is there.
        let found = (0..40).map(|_| cell(&mut rng));
        let built = { found }.find(|&p| matches!(w.sim.owner(p), Owner::Machine(_)));
        let target = built.unwrap_or(spot);
        let face = rng.below(6) as u8;
        let amount = rng.below(40) as u32;
        let what = rng.below(16);
        let resource = resources[rng.below(resources.len())].clone();
        let mut act: Box<dyn FnMut(&mut Sim) -> Result<u32, Refused>> = match what {
            0..=7 => {
                let n = 1 + rng.below(5);
                let edits: Vec<Edit> = (0..n)
                    .map(|_| {
                        // One in eight goes wherever it falls, the rest where it may hold.
                        let wild = rng.below(8) == 0;
                        let remove = rng.below(4) == 0;
                        let mut tries = (0..30).map(|_| cell(&mut rng));
                        let fits = |p: &Pos| match w.sim.owner(*p) {
                            Owner::Nobody => !remove,
                            Owner::Pipe => true,
                            Owner::Machine(id) => {
                                remove && machine(&w.records, id)["anchor"] == json!(p)
                            }
                        };
                        let p = tries.find(|p| wild || fits(p)).unwrap_or(spot);
                        if remove {
                            clear(p)
                        } else if rng.below(3) == 0 && w.sim.owner(p) != Owner::Pipe {
                            build(p, rng.pick(f.kinds), rng.below(4) as u8)
                        } else {
                            // Open all round more often than not, or little would ever connect.
                            let links = if rng.below(3) == 0 { rng.below(64) } else { 63 };
                            pipe(p, rng.pick(&pipes), links as u8)
                        }
                    })
                    .collect();
                Box::new(move |s| s.place(&edits, &Bare).map(|_| 0))
            }
            8 => Box::new(|s| s.undo(&Bare).map(|_| 0)),
            9..=10 => {
                let config = (rng.below(4) != 0).then(|| Config {
                    resource: (rng.below(2) == 0).then(|| resource.clone()),
                    mode: rng.below(4) as u8,
                    rate: rng.below(20) as u32,
                });
                Box::new(move |s| s.port(target, face, config.as_ref()).map(|_| 0))
            }
            11 if !f.hatches.is_empty() => {
                let hatch = (rng.below(3) != 0).then(|| rng.pick(f.hatches).to_string());
                Box::new(move |s| s.hatch(target, face, hatch.as_deref()).map(|_| 0))
            }
            11..=12 => {
                let stopped = rng.below(3) == 0;
                Box::new(move |s| s.stop(target, stopped).map(|_| 0))
            }
            13 => Box::new(move |s| s.take(target, &resource, amount)),
            _ => Box::new(move |s| s.put(target, &resource, amount)),
        };
        let done = w.run(&mut act);
        match done {
            Ok(_) => held += 1,
            Err(_) => refusals += 1,
        }
        if what == 8 && done.is_ok() {
            // What can be undone is not saved, so the copy has to be made again.
            twin = load(content, &w.records).unwrap();
        } else if what != 8 {
            assert_eq!(act(&mut twin), done);
        }
        for _ in 0..rng.below(7) {
            w.step(1);
            twin.step();
        }
        assert_eq!(twin.records(), w.records, "seed {seed} round {round}");
        if round % 20 == 19 {
            twin = load(content, &w.records).unwrap();
            assert_eq!(twin.records(), w.records);
        }
    }
    assert!(
        held > 60 && refusals > 20,
        "{held} held, {refusals} refused"
    );
    [held, w.announced, w.idle, w.moves]
}
fn report(name: &str, all: impl Iterator<Item = [usize; 4]>) {
    let [held, announced, idle, moves] =
        all.fold([0; 4], |a, b| std::array::from_fn(|i| a[i] + b[i]));
    println!("{name}: {held} commands held, {moves} deliveries");
    println!("{name}: {announced} records announced, {idle} unchanged");
    assert!(moves > 200, "{moves}");
    // Announcing more than changed is allowed, but costs writes. A change announces the
    // domains next to it whether it reaches them or not, and a world that rests has
    // little else to announce.
    assert!(idle * 15 < announced, "{idle} of {announced}");
}
#[test]
fn random_commands_with_a_stock() {
    let content = mini();
    let kinds = [CRATE, CRATE, WELL, PRESS, ITEM, FLUID];
    let stock = [(ORE, 700), (PLATE, 100)];
    let field = Field {
        content: content.clone(),
        pack: mini_pack(),
        size: [10, 7, 3],
        kinds: &kinds,
        hatches: &[],
    };
    let runs = (0..8).map(|seed| {
        // Half of them can undo as well.
        let mode = [Mode::Normal, Mode::Sandbox][seed as usize % 2];
        let mut sim = world(&content, mode, 3, Some(&stock)).unwrap();
        sim.place(&plant(0, 0), &Bare).unwrap();
        sim.put(at(27, -1, 0), ORE, 200).unwrap();
        sim.collect();
        churn(&field, sim, seed)
    });
    report("stock", runs);
}
#[test]
fn random_commands_in_a_sandbox() {
    let content = base();
    let kinds = [
        "base:miner",
        "base:crusher",
        "base:kiln",
        "base:pump",
        "base:well",
        "base:chest",
        "base:boiler",
        "base:steam_furnace",
        "base:tank",
        "base:bench",
        "base:item_pipe",
        "base:fluid_pipe",
    ];
    let hatches = [
        "base:item_in",
        "base:item_out",
        "base:fluid_in",
        "base:fluid_out",
    ];
    let field = Field {
        content: content.clone(),
        pack: base_pack(),
        size: [14, 12, 4],
        kinds: &kinds,
        hatches: &hatches,
    };
    let (item, fluid) = ("base:item_pipe", "base:fluid_pipe");
    let start = [
        build(at(28, -4, 0), "base:miner", 0),
        pipe(at(31, -3, 0), item, 63),
        pipe(at(32, -3, 0), item, 63),
        build(at(33, -3, 0), "base:crusher", 0),
        pipe(at(35, -3, 0), item, 63),
        build(at(36, -3, 0), "base:chest", 0),
        build(at(27, 2, 0), "base:pump", 0),
        pipe(at(29, 2, 0), fluid, 63),
        build(at(30, 2, 0), "base:tank", 0),
        build(at(33, 2, 0), "base:boiler", 0),
        build(at(35, 2, 0), "base:steam_furnace", 0),
        build(at(37, 3, 0), "base:chest", 0),
    ];
    let runs = (100..106).map(|seed| {
        let mut sim = sandbox(&content, 4);
        sim.place(&start, &Bare).unwrap();
        let fuel = [("base:water", 8000), ("base:log", 16)];
        let sim = conjure(&sim, &content, at(33, 2, 0), &fuel).unwrap();
        let ores = [("base:ore", 9), ("base:tin_ore", 9), ("base:clay", 9)];
        let sim = conjure(&sim, &content, at(35, 2, 0), &ores).unwrap();
        churn(&field, sim, seed)
    });
    report("sandbox", runs);
}
