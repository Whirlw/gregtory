// What the player does besides building machines: paying for them, tools, hand crafting,
// gathering, quests and creative worlds. The rules are the old core's, so most of them are
// checked against it.
mod open_kit;
use open_kit::{play::*, *};
use serde_json::{json, Value};
use sim_core::open::*;
use std::collections::BTreeMap;

fn gather(at: Pos, tool: Option<&str>) -> Do {
    Do::Gather(at, tool.map(str::to_owned))
}
fn twin(mode: Mode) -> Twin {
    Twin::new(&play_packs(), &yard(), CORNER, mode)
}
fn steps(t: &mut Twin, n: u32) {
    for _ in 0..n {
        t.run(Do::Step).unwrap();
    }
}
#[track_caller]
fn why(r: Result<Value, String>) -> String {
    r.unwrap_err()
}

// One thing after the other, each with the number it has to come to.
#[test]
fn from_bare_hands_to_a_delivery() {
    let mut t = twin(Mode::Normal);
    let tree = p(2, 2, 2);
    assert_eq!(t.sim.player()["seen"], json!(["play:flint", LOG]));
    // Nothing in between shows up before its materials do.
    assert_eq!(why(t.run(craft("make_gear", 1))), "locked");
    assert_eq!(why(t.run(place(build(p(5, 5, 0), SHED, 0)))), "locked");
    steps(&mut t, 1);
    assert_eq!(t.sim.player()["quests"], json!(["play:q1"]));
    assert_eq!(why(t.run(place(build(p(1, 1, 0), BENCH, 0)))), "spot");
    assert_eq!(why(t.run(place(build(p(4, 9, 0), BENCH, 0)))), "floor");
    let off = t.sim.place(&[build(p(16, 0, 0), BENCH, 0)], &t.land);
    assert_eq!(off.unwrap_err().why, "bounds");
    assert_eq!(why(t.run(craft("make_hammer", 1))), "station");
    t.run(place(build(p(5, 5, 0), BENCH, 0))).unwrap();
    assert_eq!(t.sim.player()["stock"], json!({"play:flint":4,LOG:4}));
    assert_eq!(why(t.run(Do::Place(vec![clear(p(5, 5, 0))], None))), "tool");
    // Rods are made ahead of the pick, and the order owes them until then.
    t.run(craft("make_pick", 1)).unwrap();
    let queue = t.sim.player()["queue"].clone();
    assert_eq!(
        queue[0],
        json!({"id":1,"craft":"play:make_rod","count":1,"left":3,"owed":{}})
    );
    assert_eq!(
        queue[1],
        json!({"id":2,"craft":"play:make_pick","count":1,"left":5,"owed":{ROD:1}})
    );
    // Both hands gather while the queue runs.
    t.run(gather(tree, None)).unwrap();
    steps(&mut t, 6);
    let h = t.sim.harvest().unwrap().clone();
    assert_eq!((h.origin, h.waste, h.error), (p(1, 1, 0), false, None));
    steps(&mut t, 3);
    assert_eq!(t.sim.player()["queue"], json!([]));
    assert_eq!(t.sim.player()["tools"], json!({"play:flint_pick":[5]}));
    // Too soft for the gem: ten times as long, nothing but wear.
    let pick = Some("play:flint_pick");
    t.run(gather(p(8, 3, 0), pick)).unwrap();
    let picking = t.sim.player()["gathering"].clone();
    assert_eq!(
        (&picking["time"], &picking["waste"]),
        (&json!(40), &json!(true))
    );
    steps(&mut t, 40);
    assert!(t.sim.harvest().unwrap().waste);
    assert_eq!(t.sim.player()["tools"], json!({"play:flint_pick":[4]}));
    // A rock shut in by others cannot be reached until the one before it is gone.
    assert_eq!(why(t.run(gather(p(12, 1, 0), pick))), "buried");
    let face = p(10, 1, 0);
    assert_eq!(why(t.run(place(build(face, BENCH, 0)))), "spot");
    t.run(gather(face, pick)).unwrap();
    // The same once more changes nothing, not even what is saved.
    steps(&mut t, 2);
    t.run(gather(face, pick)).unwrap();
    assert!(t.sim.dirty().is_empty());
    steps(&mut t, 1);
    let h = t.sim.harvest().unwrap().clone();
    assert!(h.gone && h.origin == face);
    assert_eq!(why(t.run(gather(face, pick))), "spot");
    let key = Key::Terrain(face.block());
    let [x, y] = face.local();
    assert_eq!(
        json_of(&t.sim.record(&key).unwrap()),
        json!({"features":[{"kind":"play:cliff","left":0,"lx":x,"ly":y,"z":0}],"floors":[]})
    );
    t.run(gather(p(11, 1, 0), pick)).unwrap();
    steps(&mut t, 3);
    // Something stands in its place from now on.
    t.run(place(pipe(face, BELT, 0))).unwrap();
    // A hammer, a gear, and the delivery.
    t.run(craft("make_hammer", 1)).unwrap();
    steps(&mut t, 5);
    let stone = t.sim.player()["stock"][STONE].as_u64().unwrap();
    assert_eq!(stone, 4);
    // One rod is short: three ticks to make more, one to pay what is owed, four for this.
    t.run(craft("make_gear", 1)).unwrap();
    steps(&mut t, 8);
    assert_eq!(t.sim.player()["tools"]["play:flint_hammer"], json!([2]));
    assert_eq!(why(t.run(Do::Deliver("play:q3".into()))), "quest");
    t.run(Do::Deliver("play:q4".into())).unwrap();
    assert_eq!(why(t.run(Do::Deliver("play:q4".into()))), "quest");
    assert!(t.sim.player()["stock"][STONE].is_null());
    // One more belt, and the last quest opens the tick after it.
    assert_eq!(t.sim.player()["quests"].as_array().unwrap().len(), 4);
    t.run(place(pipe(p(0, 0, 0), BELT, 1))).unwrap();
    steps(&mut t, 1);
    assert_eq!(t.sim.player()["quests"].as_array().unwrap().len(), 5);
}

// A refund takes back what was paid, hatches included, and it takes the right tool, the
// most worn of them first.
#[test]
fn what_is_taken_apart_comes_back() {
    let mut t = twin(Mode::Creative);
    for (id, n) in [(STONE, 20), (ROD, 9), ("play:flint_wrench", 2), (LOG, 9)] {
        t.run(Do::Give(id.into(), n)).unwrap();
    }
    let held = |t: &Twin| t.sim.player()["stock"].clone();
    let before = held(&t);
    let (kiln, shed) = (p(6, 5, 0), p(0, 7, 0));
    let both = vec![build(kiln, KILN, 0), build(shed, SHED, 0)];
    t.run(Do::Place(both, None)).unwrap();
    let hatch = |h: Option<&str>, tool: Option<&str>| {
        Do::Hatch(
            at(kiln.x, kiln.y + 1, 0),
            EAST,
            h.map(str::to_owned),
            tool.map(str::to_owned),
        )
    };
    let wrench = some("play:flint_wrench");
    t.run(hatch(Some("play:out"), None)).unwrap();
    assert_eq!(why(t.run(hatch(Some("play:in"), None))), "tool");
    t.run(hatch(Some("play:in"), Some("play:flint_wrench")))
        .unwrap();
    assert_eq!(t.sim.player()["tools"], json!({"play:flint_wrench":[4,5]}));
    let gone = vec![clear(kiln), clear(shed)];
    assert_eq!(why(t.run(Do::Place(gone.clone(), wrench))), "tool");
    t.run(Do::Give("play:mallet".into(), 1)).unwrap();
    t.run(Do::Carry(kiln, LOG.into(), 1, false)).unwrap();
    let mallet = some("play:mallet");
    assert_eq!(why(t.run(Do::Place(gone.clone(), mallet.clone()))), "stock");
    t.run(Do::Carry(kiln, LOG.into(), 1, true)).unwrap();
    t.run(Do::Place(gone, mallet.clone())).unwrap();
    // One use for the batch, and one more breaks it.
    assert_eq!(t.sim.player()["tools"]["play:mallet"], json!([1]));
    t.run(place(build(kiln, BENCH, 0))).unwrap();
    let broke = t.run(Do::Place(vec![clear(kiln)], mallet));
    assert_eq!(broke, Ok(json!("play:mallet")));
    assert_eq!(held(&t), before);
}

// Anything at all, in any order, on both cores. Machines here stand apart, so nothing is
// carried by pipe and the two agree to the tick.
#[test]
fn both_cores_say_the_same_whatever_is_tried() {
    let mut tried: BTreeMap<String, [u32; 2]> = BTreeMap::new();
    for seed in 0..24 {
        let mut rng = Rng(seed);
        let mode = [Mode::Normal, Mode::Normal, Mode::Creative][seed as usize % 3];
        let mut t = twin(mode);
        for _ in 0..2500 {
            let act = anything(&mut rng, &t.sim, false);
            let done = t.run(act.clone());
            let what = match &act {
                Do::Place(e, _) if e[0].id.is_none() => "Clear".to_owned(),
                act => format!("{act:?}")
                    .split(['(', ' '])
                    .next()
                    .unwrap()
                    .to_owned(),
            };
            tried.entry(what).or_default()[done.is_ok() as usize] += 1
        }
        // And the new one starts again from its records exactly where it is.
        let records = t.sim.records();
        let loaded = reload(&t.content, &t.land, &records).unwrap();
        assert_eq!(loaded.records(), records);
    }
    println!("{tried:?}");
    // A world has only one thing to deliver, and not every one gets that far.
    let enough = |(k, n): (&String, &[u32; 2])| match k.as_str() {
        "Step" => n[1] > 10_000,
        "Deliver" => n[1] > 2,
        _ => n.iter().all(|&n| n > 50),
    };
    assert!(tried.len() == 11 && tried.iter().all(enough), "{tried:?}");
}
// The same in a world of its own, with pipes that carry, undo, and a copy that was loaded
// from its records running along. Every record that changes has to be announced, and every
// item accounted for.
#[test]
fn a_saved_copy_keeps_up_whatever_is_done() {
    let (packs, scenario) = (play_packs(), yard());
    let content = Content::load(packs.clone()).unwrap();
    let mut undone = 0;
    for seed in 0..12 {
        let mut rng = Rng(seed ^ 0xbeef);
        let mode = [Mode::Normal, Mode::Creative, Mode::Sandbox][seed as usize % 3];
        let (sim, land) = scene(&content, &scenario, CORNER, mode);
        let mut yard = Yard::new(sim, Box::new(land), &packs);
        let mut copy = reload(&content, &*yard.land, &yard.w.records).unwrap();
        for round in 0..1600 {
            let act = match anything(&mut rng, &yard.w.sim, true) {
                Do::Deliver(_) if mode == Mode::Sandbox => Do::Undo,
                act => act,
            };
            let done = yard.run(&act);
            if matches!(act, Do::Undo) || round % 100 == 99 {
                // What can be undone is not saved, so the copy has less of it.
                undone += matches!((&act, &done), (Do::Undo, Ok(_))) as u32;
                copy = reload(&content, &*yard.land, &yard.w.records).unwrap()
            } else {
                assert_eq!(act.run(&mut copy, &*yard.land), done, "{act:?}");
            }
            assert_eq!(copy.records(), yard.w.records, "{act:?}");
        }
        assert!(yard.w.announced > 500, "{}", yard.w.announced);
    }
    assert!(undone > 10, "{undone}");
}

// Building something that costs nothing moves nothing else, and still counts.
// Whoever cancels saw the queue a moment ago. The order that was meant goes, wherever it
// stands by now, and no other one if it is done.
#[test]
fn cancelling_names_the_order() {
    let mut t = twin(Mode::Creative);
    for id in [LOG, "play:flint"] {
        t.run(Do::Give(id.into(), 9)).unwrap();
    }
    t.run(place(build(p(5, 5, 0), BENCH, 0))).unwrap();
    for n in [1, 2] {
        t.run(craft("make_rod", n)).unwrap();
        t.run(craft("make_pick", 1)).unwrap();
    }
    let ids = |sim: &Sim| -> Vec<u64> {
        let p = sim.player();
        let all = p["queue"].as_array().unwrap().iter();
        all.map(|o| o["id"].as_u64().unwrap()).collect()
    };
    let before = ids(&t.sim);
    assert!(before.windows(2).all(|w| w[0] < w[1]), "{before:?}");
    while ids(&t.sim) == before {
        t.sim.step();
    }
    assert_eq!(ids(&t.sim), before[1..]);
    let records = t.sim.records();
    assert_eq!(t.sim.cancel(before[0]).unwrap_err().why, "order");
    assert_eq!(t.sim.records(), records);
    t.sim.cancel(before[2]).unwrap();
    let mut left = before.clone();
    left.remove(2);
    assert_eq!(ids(&t.sim), left[1..]);
    // A new order never takes the id of an old one.
    t.sim.craft("play:make_rod", 1).unwrap();
    assert!(ids(&t.sim).last() > before.last());
}

#[test]
fn a_quest_for_something_free() {
    let mut packs = play_packs();
    let last = packs.len() - 1;
    let find = |list: &mut Value, id: &str, drop: &str| {
        let mut list = list.as_array_mut().unwrap().iter_mut();
        let one = list.find(|v| v["id"] == id).unwrap();
        one.as_object_mut().unwrap().remove(drop).unwrap();
    };
    find(&mut packs[last]["machines"], "play:bench", "cost");
    find(&mut packs[last]["quests"], "play:q2", "after");
    let content = Content::load(packs).unwrap();
    let (mut sim, land) = scene(&content, &yard(), CORNER, Mode::Creative);
    // Until nothing more is done by itself.
    for _ in 0..9 {
        sim.step();
    }
    let before = sim.player()["quests"].clone();
    sim.place(&[build(p(5, 5, 0), BENCH, 0)], &land).unwrap();
    assert_eq!(sim.player()["quests"], before);
    sim.step();
    let after = sim.player()["quests"].as_array().unwrap().clone();
    assert!(before != json!(after) && after.contains(&json!("play:q2")));
}

// A sandbox builds for nothing, takes back, and has none of the rest.
#[test]
fn a_sandbox_has_none_of_it() {
    let content = Content::load(play_packs()).unwrap();
    let (mut sim, land) = scene(&content, &yard(), CORNER, Mode::Sandbox);
    let before = sim.records()[&Key::Player].clone();
    assert_eq!(json_of(&before)["seen"], json!([]));
    let built = [build(p(5, 5, 0), SHED, 0), build(p(8, 5, 0), KILN, 0)];
    sim.place(&built, &land).unwrap();
    sim.hatch(p(8, 6, 0), EAST, Some("play:out")).unwrap();
    for (act, why) in [
        (craft("make_rod", 1), "craft"),
        (gather(p(1, 1, 0), None), "gather"),
        (gather(p(0, 0, 0), None), "spot"),
        (Do::Deliver("play:q4".into()), "quest"),
        (Do::Give(LOG.into(), 1), "creative"),
        (Do::Cancel(0), "order"),
    ] {
        sim.collect();
        assert_eq!(act.run(&mut sim, &land).unwrap_err().why, why, "{act:?}");
        assert!(sim.dirty().is_empty());
    }
    for _ in 0..10 {
        sim.step();
    }
    sim.hatch(p(8, 6, 0), EAST, None).unwrap();
    sim.place(&[clear(p(5, 5, 0))], &land).unwrap();
    sim.undo(&land).unwrap();
    assert_eq!(sim.records()[&Key::Player], before);
    let tools = json!({"play:mallet":1});
    let mut scenario = yard();
    scenario["stock"] = tools;
    let setup = |mode| Setup {
        id: "w".into(),
        scenario: "yard".into(),
        mode,
        height: 4,
        slots: 9,
        stock: serde_json::from_value(scenario["stock"].clone()).unwrap(),
        generator: land.generator().unwrap().clone(),
    };
    assert!(Sim::new(content.clone(), setup(Mode::Normal)).is_ok());
    assert!(Sim::new(content, setup(Mode::Sandbox)).is_err());
}

// Two layers of rock over an ore nobody can see.
#[test]
fn an_ore_inside_a_mountain_is_as_solid_as_the_rock() {
    let content = Content::load(play_packs()).unwrap();
    let cell = |x: u32, y: u32, z: u32| x + 8 * (y + 8 * z);
    let mut spots = vec![json!([cell(3, 3, 0), "play:vein"])];
    for (x, y, z) in (0..72).map(|i| (1 + i % 6, 1 + i / 6 % 6, i / 36)) {
        if z == 1 || !(3..5).contains(&x) || !(3..5).contains(&y) {
            spots.push(json!([cell(x, y, z), "play:cliff"]))
        }
    }
    let scenario = json!({"size":[8,8,4],"slots":14,"stock":{},"spots":spots});
    let (mut sim, land) = scene(&content, &scenario, [-4, -4], Mode::Creative);
    sim.give("play:iron_pick", 5).unwrap();
    let pick = Some("play:iron_pick");
    let mut take = |x: i32, y: i32, z: u32| {
        sim.gather(at(x - 4, y - 4, z), pick, &land)
            .map_err(|r| r.why)?;
        for _ in 0..100 {
            sim.step();
        }
        Ok(sim.harvest().unwrap().spot.clone())
    };
    let (rock, vein) = (Ok("play:cliff".to_owned()), Ok("play:vein".to_owned()));
    // Neither the ore nor the rock that only touches the ore.
    assert_eq!(take(4, 4, 0), Err("buried"));
    assert_eq!(take(2, 3, 0), Err("buried"));
    assert_eq!(take(5, 3, 0), Err("buried"));
    assert_eq!(take(1, 3, 0), rock);
    assert_eq!(take(3, 3, 0), Err("buried"));
    assert_eq!(take(2, 3, 0), rock);
    // Out in the open it is like any other, and so is the rock behind it.
    assert_eq!(take(4, 4, 0), vein);
    assert_eq!(take(5, 3, 0), rock);
}

// Ground of which some blocks are not there yet.
struct Fog<'a>(&'a Template, Vec<Block>);
impl Terrain for Fog<'_> {
    fn at(&self, p: Pos) -> Ground {
        match self.1.contains(&p.block()) {
            true => Ground::Unloaded,
            false => self.0.at(p),
        }
    }
    fn found(&self, p: Pos) -> Option<Found> {
        self.0.found(p).filter(|_| !self.1.contains(&p.block()))
    }
}
#[test]
fn ground_that_is_not_loaded_is_asked_for() {
    let content = Content::load(play_packs()).unwrap();
    // The mountain lies on both sides of x = 0.
    let corner = [-12, -16];
    let (mut sim, land) = scene(&content, &yard(), corner, Mode::Creative);
    let q = |x: i32, y: i32, z| at(corner[0] + x, corner[1] + y, z);
    let (west, east) = (Block { x: -1, y: -1 }, Block { x: 0, y: -1 });
    let fog = |b: Block| Fog(&land, vec![b]);
    sim.give("play:iron_pick", 2).unwrap();
    sim.collect();
    let pick = Some("play:iron_pick");
    let ask = |b: Block| Err((b, "unloaded"));
    let told = |r: Refused| (r.missing[0], r.why);
    assert_eq!(
        sim.gather(q(12, 1, 2), pick, &fog(east)).map_err(told),
        ask(east)
    );
    // Open to the west, whatever lies to the east.
    sim.gather(q(11, 1, 1), pick, &fog(west))
        .map_err(told)
        .unwrap_err();
    sim.gather(q(10, 1, 0), pick, &fog(east)).unwrap();
    // Shut in as far as anybody can see.
    let inner = q(11, 1, 0);
    assert_eq!(sim.gather(inner, pick, &fog(east)).map_err(told), ask(east));
    assert_eq!(sim.gather(inner, pick, &land).unwrap_err().why, "buried");
    // Once started, what becomes of it needs no ground at all.
    for _ in 0..2 {
        sim.step();
    }
    assert_eq!(sim.harvest().unwrap().error, None);
    assert!(sim.harvest().unwrap().gone);
    sim.gather(q(12, 1, 2), pick, &land).unwrap();
    let records = sim.records();
    let missing = |b| {
        let d = reload(&content, &fog(b), &records).err().unwrap();
        (d.missing, d.why)
    };
    assert_eq!(missing(west), (vec![west], "unloaded"));
    assert_eq!(missing(east), (vec![east], "unloaded"));
    assert_eq!(
        reload(&content, &land, &records).unwrap().records(),
        records
    );
}

// A saved player and saved ground are taken as they are or not at all.
#[test]
fn saved_hands_and_ground_are_checked() {
    let content = Content::load(play_packs()).unwrap();
    let (mut sim, land) = scene(&content, &yard(), CORNER, Mode::Normal);
    let run = |sim: &mut Sim, acts: &[Do], ticks: u32| {
        for act in acts {
            act.run(sim, &land)
                .unwrap_or_else(|r| panic!("{act:?} {}", r.why));
        }
        for _ in 0..ticks {
            sim.step();
        }
    };
    run(&mut sim, &[], 1);
    let bench = place(build(p(5, 5, 0), BENCH, 0));
    run(&mut sim, &[bench, craft("make_pick", 2)], 15);
    let pick = some("play:flint_pick");
    let rock = p(10, 1, 0);
    run(&mut sim, &[Do::Gather(rock, pick.clone())], 4);
    let orders = [
        Do::Gather(p(8, 0, 0), pick),
        craft("make_rod", 2),
        craft("make_hammer", 1),
    ];
    run(&mut sim, &orders, 2);
    let records = sim.records();
    let hands = json_of(&records[&Key::Player]);
    assert_eq!(hands["tools"], json!({"play:flint_pick":[4,5]}));
    assert_eq!(hands["quests"], json!(["play:q1", "play:q2", "play:q3"]));
    assert_eq!(hands["queue"].as_array().unwrap().len(), 2);
    assert!(reload(&content, &land, &records).is_ok());
    let edit = |key: Key, change: &dyn Fn(&mut Value)| {
        let mut records = records.clone();
        let mut v = json_of(&records[&key]);
        change(&mut v);
        records.insert(key, v.to_string());
        match reload(&content, &land, &records) {
            Ok(_) => "loaded",
            Err(d) => {
                let named = [
                    key.to_string(),
                    Key::Player.to_string(),
                    Key::World.to_string(),
                ];
                assert!(named.contains(&d.key), "{d}");
                d.why
            }
        }
    };
    type Case = (&'static str, Box<dyn Fn(&mut Value)>);
    let set = |path: &'static str, to: Value| -> Box<dyn Fn(&mut Value)> {
        Box::new(move |v| *v.pointer_mut(path).expect(path) = to.clone())
    };
    let cases: Vec<Case> = vec![
        ("loaded", set("/picking", json!(null))),
        ("loaded", set("/queue", json!([]))),
        ("loaded", set("/picking/left", json!(1))),
        ("loaded", set("/queue/0/left", json!(0))),
        ("loaded", set("/queue/0/count", json!(99))),
        ("tools", set("/tools", json!({}))),
        ("tools", set("/tools/play:flint_pick", json!([5, 4]))),
        ("tools", set("/tools/play:flint_pick", json!([4, 6]))),
        ("tools", set("/tools/play:flint_pick", json!([0, 5]))),
        ("tools", set("/tools/play:flint_pick", json!([4]))),
        ("tools", set("/tools", json!({"play:log":[1]}))),
        ("unknown", set("/tools", json!({"play:none":[1]}))),
        (
            "inventory",
            Box::new(|v| v["stock"]["play:gear"] = json!("900")),
        ),
        ("queue", set("/queue/0/count", json!(0))),
        ("queue", set("/queue/0/count", json!(100))),
        ("queue", set("/queue/0/left", json!(4))),
        ("queue", set("/queue/1/left", json!(4))),
        ("queue", set("/queue/0/owed", json!({"play:log":"1"}))),
        ("queue", set("/queue/1/owed", json!({"play:log":"1"}))),
        ("queue", set("/queue/1/owed", json!({"play:flint":"3"}))),
        ("queue", set("/queue/1/owed", json!({"play:flint":"0"}))),
        ("loaded", set("/queue/1/owed", json!({"play:flint":"2"}))),
        ("unknown", set("/queue/0/craft", json!("play:none"))),
        (
            "queue",
            Box::new(|v| {
                let one = v["queue"][1].clone();
                v["queue"] = vec![one; 13].into()
            }),
        ),
        ("picking", set("/picking/left", json!(0))),
        ("picking", set("/picking/left", json!(5))),
        ("picking", set("/picking/time", json!(5))),
        ("picking", set("/picking/waste", json!(true))),
        ("picking", set("/picking/tool", json!(null))),
        ("picking", set("/picking/tool", json!("play:log"))),
        ("picking", set("/picking/origin/x", json!(CORNER[0] + 9))),
        ("picking", set("/picking/origin/z", json!(4))),
        ("picking", set("/picking/spot", json!("play:gravel"))),
        ("unknown", set("/picking/spot", json!("play:none"))),
        // The rock that is gone cannot be gathered again.
        (
            "picking",
            Box::new(move |v| {
                v["picking"] = json!({
                    "left":1,"origin":rock,"spot":"play:cliff","time":3,
                    "tool":"play:flint_pick","waste":false
                })
            }),
        ),
        ("seen", set("/seen", json!([]))),
        (
            "seen",
            Box::new(|v| drop(v["seen"].as_array_mut().unwrap().pop())),
        ),
        // A kind with no tool of it, and a tool without its kind.
        (
            "seen",
            Box::new(|v| {
                v["seen"]
                    .as_array_mut()
                    .unwrap()
                    .insert(0, json!("play:axe"))
            }),
        ),
        (
            "seen",
            Box::new(|v| {
                let seen = v["seen"].as_array_mut().unwrap();
                seen.retain(|s| s != "play:pick")
            }),
        ),
        ("unknown", set("/seen/0", json!("play:none"))),
        (
            "form",
            Box::new(|v| v["seen"].as_array_mut().unwrap().reverse()),
        ),
        ("quests", set("/quests", json!(["play:q1", "play:q3"]))),
        ("unknown", set("/quests", json!(["play:none"]))),
        ("form", set("/quests", json!(["play:q1", "play:q1"]))),
        ("mode", set("/stock", json!(null))),
    ];
    for (n, (why, change)) in cases.iter().enumerate() {
        assert_eq!(&edit(Key::Player, change.as_ref()), why, "player {n}");
    }
    let ground = Key::Terrain(rock.block());
    let [x, y] = rock.local();
    let one = |kind: &str, [x, y]: [u32; 2], z: u32, left: u32| json!([{"kind":kind,"left":left,"lx":x,"ly":y,"z":z}]);
    let floor = |id: &str, [x, y]: [u32; 2], z: u32| json!([{"floor":id,"lx":x,"ly":y,"z":z}]);
    let cliff = one("play:cliff", [x, y], 0, 0);
    let cases: Vec<Case> = vec![
        ("loaded", set("/features", cliff.clone())),
        ("empty", set("/features", json!([]))),
        ("left", set("/features/0/left", json!(1))),
        (
            "spot",
            set("/features", one("play:cliff", [x - 1, y], 0, 0)),
        ),
        ("spot", set("/features", one("play:cliff", [x, y], 1, 0))),
        ("bounds", set("/features", one("play:cliff", [x, y], 4, 0))),
        ("bounds", set("/features", one("play:cliff", [32, y], 0, 0))),
        ("unknown", set("/features", one("play:none", [x, y], 0, 0))),
        // Only rocks are ever used up.
        (
            "left",
            set("/features", one("play:vein", p(8, 0, 0).local(), 0, 0)),
        ),
        (
            "form",
            Box::new(move |v| v["features"] = json!([cliff[0], cliff[0]])),
        ),
        ("loaded", set("/floors", floor("play:water", [x, y], 0))),
        ("floor", set("/floors", floor("play:grass", [x, y], 0))),
        ("floor", set("/floors", floor("play:water", [x, y], 1))),
        ("unknown", set("/floors", floor("play:none", [x, y], 0))),
    ];
    for (n, (why, change)) in cases.iter().enumerate() {
        assert_eq!(&edit(ground, change.as_ref()), why, "ground {n}");
    }
    // A floor laid over another decides what may stand there.
    let mut records = records.clone();
    assert_ne!(p(0, 0, 0).block(), p(5, 10, 0).block());
    for (at, id) in [([0, 0], "play:water"), ([5, 10], "play:grass")] {
        let at = p(at[0], at[1], 0);
        let text = json!({"features":[],"floors":floor(id, at.local(), 0)}).to_string();
        records.insert(Key::Terrain(at.block()), text);
    }
    let mut sim = reload(&content, &land, &records).unwrap();
    assert_eq!(sim.records(), records);
    let mut lay = |at: Pos| sim.place(&[pipe(at, BELT, 0)], &land).map_err(|r| r.why);
    assert_eq!(lay(p(0, 0, 0)), Err("floor"));
    assert_eq!(lay(p(5, 10, 0)), Ok(()));
    // Where a world with another drawing begins, this one ends.
    let mut other = yard();
    other["spots"].as_array_mut().unwrap().pop();
    let other = Template::new(&content, "start", &other, CORNER).unwrap();
    let wrong = reload(&content, &other, &records).err().unwrap();
    assert_eq!((wrong.key.as_str(), wrong.why), ("world", "generator"));
}

// On the land worlds are really generated on: things with their origin in another block,
// below zero. What is taken stays taken, and nothing is written about the rest.
#[test]
fn gathering_on_generated_land() {
    let content = base();
    let generator = Wild::describe(5);
    let land = Grown::new(&content, &generator).unwrap();
    let setup = Setup {
        id: "w".into(),
        scenario: "yard".into(),
        mode: Mode::Creative,
        height: 64,
        slots: 60,
        stock: Some(
            [
                ("base:steel_pickaxe".into(), 9),
                ("base:steel_axe".into(), 9),
            ]
            .into(),
        ),
        generator: generator.clone(),
    };
    let mut sim = Sim::new(content.clone(), setup).unwrap();
    let wild = Wild::new(GENERATOR, GENERATOR_VERSION, 5, &Wild::params())
        .ok()
        .unwrap();
    let around = |r: i32| (-r..0).flat_map(move |y| (-r..0).map(move |x| Block { x, y }));
    let take = |sim: &mut Sim, at: Pos, tool: &str| {
        sim.gather(at, Some(tool), &land).map_err(|r| r.why)?;
        while sim.player()["gathering"] != Value::Null {
            sim.step();
        }
        let h = sim.harvest().unwrap().clone();
        assert!(h.error.is_none() && !h.waste, "{h:?}");
        Ok::<_, &str>(h)
    };
    // Trees and ores across a border, by a cell in the block that is not theirs.
    let mut crossed = 0;
    for b in around(9) {
        let here = wild.block(b).unwrap();
        for f in here.spots().iter().filter(|f| f.origin.block() != b) {
            let tool = match f.id() {
                "base:tree" | "base:fir" => "base:steel_axe",
                "base:copper" | "base:iron" | "base:coal_seam" => "base:steel_pickaxe",
                _ => continue,
            };
            let cell = f.cells().find(|c| c.block() == b).unwrap();
            match take(&mut sim, cell, tool) {
                Ok(h) => assert_eq!((h.origin, h.gone), (f.origin, false)),
                Err(why) => {
                    assert_eq!(why, "buried");
                    assert_eq!(f.natural().size[2], 1);
                    continue;
                }
            }
            crossed += 1
        }
        if crossed > 12 {
            break;
        }
    }
    assert!(crossed > 12);
    let terrain = |r: &Records| -> Vec<Block> {
        let keys = r.keys().filter_map(|k| match k {
            Key::Terrain(b) => Some(*b),
            _ => None,
        });
        keys.collect()
    };
    assert_eq!(terrain(&sim.records()), []);
    // A shaft through the rock on both sides of a border, far from where players start.
    let stone = |p: Pos| wild.block(p.block()).unwrap().rock(p).is_some();
    let row = |b: Block| (0..BLOCK).map(move |k| at(b.x * BLOCK, b.y * BLOCK + k, 0));
    let seam = around(9)
        .flat_map(row)
        .find(|&p| (-2..2).all(|d| stone(at(p.x + d, p.y, 0))))
        .unwrap();
    let top = |p: Pos| wild.block(p.block()).unwrap().rock(p).unwrap().1;
    let mut gone = vec![];
    for d in -2..2 {
        let foot = at(seam.x + d, seam.y, 0);
        // From the sky down, so that each is open when its turn comes.
        for z in (0..top(foot)).rev() {
            let cell = at(foot.x, foot.y, z);
            if take(&mut sim, cell, "base:steel_pickaxe").unwrap().gone {
                gone.push(cell)
            }
        }
    }
    assert!(gone.len() >= 4);
    let records = sim.records();
    let both = [seam.block(), at(seam.x - 1, seam.y, 0).block()];
    let mut wrote = terrain(&records);
    wrote.sort();
    assert_eq!(wrote, [both[1], both[0]]);
    // Read on land generated afresh from what the record says.
    let generator = Generator::of(records[&Key::World].as_bytes()).unwrap();
    let again = Grown::new(&content, &generator).unwrap();
    let texts = || records.iter().map(|(k, v)| (k.to_string(), v));
    let mut sim = Sim::load(content.clone(), "yard", 60, &again, texts()).unwrap();
    assert_eq!(sim.records(), records);
    for &cell in &gone {
        assert_eq!(sim.gather(cell, None, &again).unwrap_err().why, "spot");
    }
    // There is room in the shaft now, and none in the rock beside it.
    let pack = base_pack();
    let mut machines = pack["machines"].as_array().unwrap().iter();
    let def = machines.find(|m| m["id"] == "base:item_pipe").unwrap();
    for (id, n) in def["cost"].as_object().unwrap() {
        sim.give(id, n.as_u64().unwrap() as u32).unwrap();
    }
    let beside = at(gone[0].x - 1, gone[0].y, 0);
    let mut lay = |at: Pos| sim.place(&[pipe(at, "base:item_pipe", 0)], &again);
    if stone(beside) {
        assert_eq!(lay(beside).unwrap_err().why, "spot")
    }
    lay(at(gone[0].x, gone[0].y, 0)).unwrap();
    let other = Grown::new(&content, &Wild::describe(6)).unwrap();
    let wrong = Sim::load(content.clone(), "yard", 60, &other, texts())
        .err()
        .unwrap();
    assert_eq!((wrong.key.as_str(), wrong.why), ("world", "generator"));
    let newer = Generator::new(GENERATOR, 2, 5, Wild::params()).unwrap();
    assert_eq!(Grown::new(&content, &newer).err(), Some("version"));
    let odd = Generator::new(GENERATOR, 1, 5, json!({})).unwrap();
    assert_eq!(Grown::new(&content, &odd).err(), Some("params"));
    let bare = Generator::new("bare", 1, 5, json!({})).unwrap();
    assert_eq!(Grown::new(&content, &bare).err(), Some("generator"));
}
