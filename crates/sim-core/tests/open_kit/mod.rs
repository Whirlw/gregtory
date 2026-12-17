// What the tests of the open world share.
#![allow(dead_code)]
pub mod disk;
pub mod play;
use serde_json::{json, Value};
use sim_core::open::*;
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::Arc,
};

pub type Records = BTreeMap<Key, String>;
pub const SLOTS: u64 = 24;
// Link bits and faces: east, south, west, north, up, down.
pub const E: u8 = 1;
pub const S: u8 = 2;
pub const W: u8 = 4;
pub const N: u8 = 8;
pub const UP: u8 = 16;
pub const DOWN: u8 = 32;
pub const EAST: u8 = 0;
pub const SOUTH: u8 = 1;
pub const WEST: u8 = 2;
pub const NORTH: u8 = 3;

pub fn mini_pack() -> Value {
    serde_json::from_str(include_str!("../data/open/pack.json")).unwrap()
}
pub fn base_pack() -> Value {
    serde_json::from_str(include_str!("../../../../public/mods/base.json")).unwrap()
}
pub fn mini() -> Arc<Content> {
    Content::load(vec![mini_pack()]).unwrap()
}
pub fn base() -> Arc<Content> {
    Content::load(vec![base_pack()]).unwrap()
}
pub fn at(x: i32, y: i32, z: u32) -> Pos {
    Pos::new(x, y, z)
}
pub fn world(
    content: &Arc<Content>,
    mode: Mode,
    height: u32,
    stock: Option<&[(&str, u64)]>,
) -> Result<Sim, &'static str> {
    let stock = stock.map(|s| s.iter().map(|&(k, n)| (k.into(), n)).collect());
    let setup = Setup {
        id: "w".into(),
        scenario: "yard".into(),
        mode,
        height,
        slots: SLOTS,
        stock,
        generator: Generator::new("bare", 1, 7, json!({"b":[1,"二"],"a":null})).unwrap(),
    };
    Sim::new(content.clone(), setup)
}
pub fn sandbox(content: &Arc<Content>, height: u32) -> Sim {
    world(content, Mode::Sandbox, height, None).unwrap()
}
// A sandbox with items to carry: building is free and takes no tools.
pub fn stocked(content: &Arc<Content>, height: u32, stock: &[(&str, u64)]) -> Sim {
    world(content, Mode::Sandbox, height, Some(stock)).unwrap()
}
pub fn load(content: &Arc<Content>, records: &Records) -> Result<Sim, Damage> {
    let records = records.iter().map(|(k, v)| (k.to_string(), v));
    Sim::load(content.clone(), "yard", SLOTS, &Bare, records)
}
pub fn build(at: Pos, id: &str, rot: u8) -> Edit {
    Edit {
        at,
        id: Some(id.into()),
        rot,
        links: 0,
    }
}
pub fn pipe(at: Pos, id: &str, links: u8) -> Edit {
    Edit {
        at,
        id: Some(id.into()),
        rot: 0,
        links,
    }
}
pub fn clear(at: Pos) -> Edit {
    Edit {
        at,
        ..Edit::default()
    }
}
pub fn json_of(text: &str) -> Value {
    serde_json::from_str(text).unwrap()
}
pub fn machine(records: &Records, id: Id) -> Value {
    json_of(&records[&Key::Machine(id)])
}
pub fn id_at(sim: &Sim, at: Pos) -> Id {
    match sim.owner(at) {
        Owner::Machine(id) => id,
        other => panic!("{at:?} holds {other:?}"),
    }
}
pub fn stock(sim: &Sim, at: Pos, resource: &str) -> u64 {
    let m = json_of(&sim.record(&Key::Machine(id_at(sim, at))).unwrap());
    let slots = m["slots"].as_array().unwrap();
    let slot = slots.iter().find(|s| s["resource"] == resource).unwrap();
    slot["stock"].as_u64().unwrap()
}
pub fn digest_of(records: &Records) -> String {
    let texts: Vec<_> = records.iter().map(|(k, v)| (k.to_string(), v)).collect();
    digest(texts.iter().map(|(k, v)| (k.as_str(), v.as_bytes()))).unwrap()
}
// The same world with some units put into or taken out of one machine from nowhere.
pub fn conjure(
    sim: &Sim,
    content: &Arc<Content>,
    at: Pos,
    items: &[(&str, i64)],
) -> Result<Sim, Damage> {
    let mut records = sim.records();
    let key = Key::Machine(id_at(sim, at));
    let mut m = json_of(&records[&key]);
    for (id, n) in items {
        let slots = m["slots"].as_array_mut().unwrap();
        let slot = slots.iter_mut().find(|s| s["resource"] == *id).unwrap();
        slot["stock"] = json!(slot["stock"].as_i64().unwrap() + n);
    }
    records.insert(key, m.to_string());
    load(content, &records)
}

// Small and fixed, so a failing run can be named by its seed.
pub struct Rng(pub u64);
impl Rng {
    pub fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e3779b97f4a7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58476d1ce4e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d049bb133111eb);
        z ^ (z >> 31)
    }
    pub fn below(&mut self, n: usize) -> usize {
        (self.next() % n as u64) as usize
    }
    pub fn pick<T: Copy>(&mut self, list: &[T]) -> T {
        list[self.below(list.len())]
    }
}

// Total of every resource in the world, in machines and in the factory stock.
pub fn totals(records: &Records) -> BTreeMap<String, i64> {
    let mut all = BTreeMap::new();
    for (key, text) in records {
        let v = json_of(text);
        match key {
            Key::Machine(_) => {
                for s in v["slots"].as_array().unwrap() {
                    let id = s["resource"].as_str().unwrap().to_owned();
                    *all.entry(id).or_default() += s["stock"].as_i64().unwrap()
                }
            }
            Key::Player => {
                for (id, n) in v["stock"].as_object().into_iter().flatten() {
                    *all.entry(id.clone()).or_default() +=
                        n.as_str().unwrap().parse::<i64>().unwrap()
                }
            }
            _ => {}
        }
    }
    all.retain(|_, n| *n != 0);
    all
}
// What every resource total has to be after one tick, judged only by which batches the
// machines started and finished.
fn after_tick(pack: &Value, before: &Records, after: &Records) -> BTreeMap<String, i64> {
    let mut all = totals(before);
    for key in before.keys().filter(|k| matches!(k, Key::Machine(_))) {
        let (was, now) = (json_of(&before[key]), json_of(&after[key]));
        let Some(recipe) = now["recipe"].as_str() else {
            continue;
        };
        let count = |v: &Value| v["batches"].as_str().unwrap().parse::<i64>().unwrap();
        let switched = was["recipe"] != now["recipe"];
        let done = count(&now) - if switched { 0 } else { count(&was) };
        let idle = was["done"].is_null();
        let started = idle && (!now["done"].is_null() || done != 0);
        let recipes = pack["recipes"].as_array().unwrap();
        let r = recipes.iter().find(|r| r["id"] == recipe).unwrap();
        let mut add = |side: &str, n: i64| {
            for (id, amount) in r[side].as_object().unwrap() {
                *all.entry(id.clone()).or_default() += n * amount.as_i64().unwrap()
            }
        };
        add("inputs", -(started as i64));
        add("outputs", done);
    }
    all.retain(|_, n| *n != 0);
    all
}

// A world that checks itself after everything done to it: each record that says something
// else than before was announced, with what it said before, and refused commands left
// nothing behind.
pub struct Checked {
    pub sim: Sim,
    pub pack: Value,
    pub records: Records,
    // Records announced, and those of them that turned out the same.
    pub announced: usize,
    pub idle: usize,
    // Deliveries made by pipe.
    pub moves: usize,
}
impl Checked {
    pub fn new(mut sim: Sim, pack: Value) -> Self {
        assert!(sim.dirty().is_empty());
        sim.watch();
        Self {
            records: sim.records(),
            sim,
            pack,
            announced: 0,
            idle: 0,
            moves: 0,
        }
    }
    pub fn run<T>(
        &mut self,
        act: impl FnOnce(&mut Sim) -> Result<T, Refused>,
    ) -> Result<T, Refused> {
        let out = act(&mut self.sim);
        let now = self.sim.records();
        let dirty = self.sim.dirty().clone();
        if out.is_err() {
            assert!(dirty.is_empty(), "refused, yet marked {dirty:?}");
            assert_eq!(now, self.records, "refused, yet changed");
            return out;
        }
        let keys: BTreeSet<Key> = now.keys().chain(self.records.keys()).copied().collect();
        for key in keys {
            let was = self.records.get(&key);
            if now.get(&key) != was {
                assert!(dirty.contains(&key), "{key} changed unannounced");
            }
        }
        for key in &dirty {
            let was = self.records.get(key);
            assert_eq!(
                self.sim.was()[key].as_ref(),
                was,
                "{key} announced too late"
            );
            assert_eq!(self.sim.record(key).as_ref(), now.get(key));
            self.announced += 1;
            self.idle += (now.get(key) == was) as usize;
        }
        self.sim.collect();
        self.records = now;
        out
    }
    pub fn step(&mut self, ticks: u32) {
        for _ in 0..ticks {
            let before = self.records.clone();
            let rounds = self.run(|sim| Ok(sim.step())).unwrap();
            self.moves += rounds.iter().map(|(_, r)| r.moves.len()).sum::<usize>();
            // Nothing is built in a tick, so what did not change takes no part in it.
            let part = |records: &Records| -> Records {
                let changed = |k: &Key| before[k] != self.records[k];
                let records = records.iter().filter(|(k, _)| changed(k));
                records.map(|(k, v)| (*k, v.clone())).collect()
            };
            let (was, now) = (part(&before), part(&self.records));
            let want = after_tick(&self.pack, &was, &now);
            assert_eq!(totals(&now), want, "tick {}", self.sim.tick());
        }
    }
    pub fn place(&mut self, edits: &[Edit]) {
        self.run(|sim| sim.place(edits, &Bare)).unwrap()
    }
}
// The small pack with a furnace whose faces are sockets, one hatch of which is built in.
pub fn socket_pack() -> Value {
    let mut pack = mini_pack();
    pack["hatches"] = json!([
        {"id":"mini:in","name":"入口","carries":"item","mode":"in","rate":8},
        {"id":"mini:out","name":"出口","carries":"item","mode":"out","rate":8}
    ]);
    pack["machines"].as_array_mut().unwrap().push(json!({
        "id":"mini:oven","name":"炉","type":"kiln","size":[2,1,2],
        "slots":{"mini:ore":16,"mini:plate":16},
        "sockets":[{"face":"west","hatch":"mini:in"},{"cell":[1,0,1],"face":"east"},{"face":"south"}]
    }));
    pack["recipes"].as_array_mut().unwrap().push(json!({
        "id":"mini:bake","machine":"mini:oven","duration_ticks":7,"energy_per_tick":3,
        "inputs":{"mini:ore":1},"outputs":{"mini:plate":2}
    }));
    pack
}
// A world with something in nearly every field a record has, around the corner four blocks
// meet in and in the far corner of the coordinates, with names that have to be escaped.
pub fn varied() -> Sim {
    let content = Content::load(vec![socket_pack()]).unwrap();
    let stock = [("mini:ore".to_owned(), 400), ("mini:plate".to_owned(), 3)];
    let setup = Setup {
        id: "世\"界\\\n\u{1}".into(),
        scenario: "ya\trd/é".into(),
        mode: Mode::Sandbox,
        height: 5,
        slots: SLOTS,
        stock: Some(stock.into()),
        generator: Generator::new(
            "b\u{7f}\"",
            3,
            u64::MAX,
            json!({"b":[1,-2,"\u{8}"],"a":null}),
        )
        .unwrap(),
    };
    let mut s = Sim::new(content, setup).unwrap();
    let (item, fluid) = ("mini:item_pipe", "mini:fluid_pipe");
    let far = i32::MIN;
    let edits = [
        build(at(27, -1, 0), "mini:crate", 0),
        pipe(at(28, -1, 0), item, E | W),
        pipe(at(29, -1, 0), item, E | W),
        build(at(30, -1, 0), "mini:oven", 0),
        pipe(at(32, -1, 1), item, E | W),
        build(at(33, -1, 1), "mini:crate", 0),
        build(at(-3, 5, 2), "mini:press", 3),
        build(at(far, i32::MAX, 4), "mini:well", 2),
        pipe(at(far, far, 3), fluid, 63),
    ];
    s.place(&edits, &Bare).unwrap();
    s.hatch(at(31, -1, 1), EAST, Some("mini:out")).unwrap();
    s.hatch(at(30, -1, 0), SOUTH, Some("mini:in")).unwrap();
    let open = Config {
        resource: None,
        mode: 3,
        rate: 5,
    };
    s.port(at(33, -1, 1), DOWN.ilog2() as u8, Some(&open))
        .unwrap();
    s.put(at(27, -1, 0), "mini:ore", 300).unwrap();
    s.put(at(-3, 5, 2), "mini:ore", 9).unwrap();
    for _ in 0..200 {
        s.step();
    }
    s.stop(at(27, -1, 0), true).unwrap();
    s
}
