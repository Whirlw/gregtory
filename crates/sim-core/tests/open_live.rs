// The open world against the old core on the game's own pack. Machines follow the same
// rules in both. Logistics do too where one source feeds one destination; which of several
// goes first is decided differently, so every line here has one of each. A new domain
// settles four ticks after it was built, which for one built at tick 0 is when the old
// core settles everything.
mod open_kit;
use open_kit::*;
use serde_json::{json, Value};
use sim_core::{
    factory::{live::Live, Registry, Scenario},
    open::{Bare, Config, Key, Page, Pos},
    Command, Placement,
};
use std::collections::BTreeMap;

const SIZE: [i32; 3] = [22, 12, 3];
// Machine, cell, quarter turns and what it starts with.
type Start = (&'static str, [i32; 3], u8, &'static [(&'static str, i64)]);
const MACHINES: [Start; 9] = [
    // A miner feeds a crusher, and that a chest.
    ("base:miner", [0, 0, 0], 0, &[]),
    ("base:crusher", [5, 1, 0], 0, &[("base:ore", 3)]),
    ("base:chest", [9, 1, 0], 0, &[]),
    // A boiler stands against a furnace that is given four kinds of work, and that fills
    // a chest through a face open to anything.
    (
        "base:boiler",
        [12, 1, 0],
        0,
        &[("base:water", 8000), ("base:log", 4)],
    ),
    (
        "base:steam_furnace",
        [14, 1, 0],
        0,
        &[
            ("base:ore", 6),
            ("base:tin_ore", 5),
            ("base:clay", 2),
            ("base:iron_ore", 3),
        ],
    ),
    ("base:chest", [18, 2, 0], 0, &[]),
    // A kiln with a hatch put into its free socket, and a store that fills up from it. It
    // is turned, so that everything about it is.
    ("base:kiln", [4, 6, 1], 2, &[("base:waste", 8)]),
    ("base:bricks", [8, 7, 1], 0, &[]),
    // Runs until it is full, and stays that way.
    ("base:pump", [0, 9, 0], 3, &[]),
];
const PIPES: [([i32; 3], u8); 7] = [
    ([3, 1, 0], E | W),
    ([4, 1, 0], E | W),
    ([7, 1, 0], E | W),
    ([8, 1, 0], E | W),
    ([16, 2, 0], E | W),
    ([17, 2, 0], E | W),
    ([7, 7, 1], E | W),
];
const PIPE: &str = "base:item_pipe";
fn cell([x, y, z]: [i32; 3]) -> u32 {
    (x + SIZE[0] * (y + SIZE[1] * z)) as u32
}
fn pos(i: u64) -> Pos {
    let [w, h, _] = SIZE;
    let i = i as i32;
    at(i % w, i / w % h, (i / w / h) as u32)
}

struct Both {
    old: Live,
    new: Checked,
    version: u32,
    kinds: Vec<String>,
}
impl Both {
    fn build() -> Self {
        let registry = Registry::load(vec![serde_json::from_value(base_pack()).unwrap()]).unwrap();
        let kinds = registry.machines.keys().cloned().collect();
        let nodes = MACHINES
            .iter()
            .enumerate()
            .map(|(i, &(id, at, rot, start))| {
                let start: BTreeMap<_, _> = start.iter().copied().collect();
                json!({"key":i.to_string(),"machine":id,"cell":cell(at),"rot":rot,"initial":start})
            });
        let pipes = PIPES
            .iter()
            .map(|&(at, links)| json!([cell(at), PIPE, links]));
        let scenario: Scenario = serde_json::from_value(json!({
            "size":SIZE,"links":[],"cases":[],
            "nodes":nodes.collect::<Vec<_>>(),"fixtures":pipes.collect::<Vec<_>>()
        }))
        .unwrap();
        let old = Live::new(registry, scenario, None).unwrap();

        let content = base();
        let mut sim = sandbox(&content, SIZE[2] as u32);
        let p = |[x, y, z]: [i32; 3]| at(x, y, z as u32);
        let machines = MACHINES
            .iter()
            .map(|&(id, at, rot, _)| build(p(at), id, rot));
        let pipes = PIPES.iter().map(|&(at, links)| pipe(p(at), PIPE, links));
        let edits: Vec<_> = machines.chain(pipes).collect();
        sim.place(&edits, &Bare).unwrap();
        for (_, at, _, start) in MACHINES {
            sim = conjure(&sim, &content, p(at), start).unwrap();
        }
        // The old core never rests, and neither does this one beside it.
        sim.restless();
        Self {
            old,
            new: Checked::new(sim, base_pack()),
            version: 0,
            kinds,
        }
    }
    // Everything the old core saves about what stands, found again in the new records.
    fn compare(&self, tick: u32) {
        let save = self.old.save();
        for e in save["entries"].as_array().unwrap() {
            let p = pos(e["cell"].as_u64().unwrap());
            let name = format!("tick {tick}, {} at {p:?}", e["id"]);
            if e["id"] == PIPE {
                let (page, i) = Page::of(p);
                let cells = json_of(&self.new.records[&Key::Pipes(page)])["cells"].clone();
                let t = cells.as_array().unwrap().iter().find(|c| c["i"] == i);
                let t = t.unwrap();
                assert_eq!(t["links"], e["links"], "{name}");
                assert_eq!(t["credit"], e["credit"].to_string(), "{name}");
                continue;
            }
            let m = machine(&self.new.records, id_at(&self.new.sim, p));
            for field in ["recipe", "stopped"] {
                assert_eq!(m[field], e[field], "{name} {field}");
            }
            // The new core keeps the tick a batch ends in, and counts the energy of all
            // of it when it starts.
            let number = |v: &Value| v.as_str().unwrap().parse::<u64>().unwrap();
            let left = match m["done"].is_null() {
                true => 0,
                false => number(&m["done"]) - self.new.sim.tick(),
            };
            assert_eq!(json!(left), e["remaining"], "{name} remaining");
            let recipes = self.new.pack["recipes"].as_array().unwrap();
            let power = recipes.iter().find(|r| r["id"] == m["recipe"]);
            let power = power.map_or(0, |r| r["energy_per_tick"].as_u64().unwrap());
            assert_eq!(m["batches"], e["batches"].to_string(), "{name} batches");
            let spent = number(&m["energy"]) - left * power;
            assert_eq!(json!(spent), e["energy"], "{name} energy");
            let slots = m["slots"].as_array().unwrap();
            assert_eq!(slots.len(), e["stock"].as_object().unwrap().len());
            for s in slots {
                let id = s["resource"].as_str().unwrap();
                assert_eq!(s["stock"], e["stock"][id], "{name} {id}");
                assert_eq!(s["produced"], e["produced"][id].to_string(), "{name} {id}");
            }
            let mut want = BTreeMap::new();
            let mut add = |at: Value, face: u64, c: &Value| {
                if !c.is_null() {
                    want.insert((at.to_string(), face), c.clone());
                }
            };
            for (d, c) in e["ports"].as_array().unwrap().iter().enumerate() {
                add(json!([0, 0, 0]), d as u64, c)
            }
            for extra in e["extra_ports"].as_array().into_iter().flatten() {
                add(extra[0].clone(), extra[1].as_u64().unwrap(), &extra[2])
            }
            let ports = m["ports"].as_array().unwrap();
            assert_eq!(ports.len(), want.len(), "{name}");
            for port in ports {
                let c = &want[&(port["at"].to_string(), port["face"].as_u64().unwrap())];
                assert_eq!(port["credit"], c["credit"].to_string(), "{name}");
                assert_eq!(port["resource"], c["resource"], "{name}");
                assert_eq!((&port["mode"], &port["rate"]), (&c["mode"], &c["rate"]));
            }
        }
    }
    fn place(&mut self, p: [i32; 3], id: Option<&str>, links: u8) {
        let kind = id.map_or(0, |id| {
            1 + self.kinds.iter().position(|k| k == id).unwrap() as u16
        });
        let edits = vec![Placement(cell(p), kind, links, 0)];
        let base = self.version;
        self.old.edit(Command::Place { base, edits }).unwrap();
        self.version += 1;
        let p = at(p[0], p[1], p[2] as u32);
        self.new.place(&[match id {
            Some(id) => pipe(p, id, links),
            None => clear(p),
        }]);
    }
}

#[test]
fn a_small_line_matches_the_old_core() {
    let mut w = Both::build();
    // The free socket of the kiln is on the west of its cell (0,1), which half a turn
    // makes the east of cell (2,1).
    let socket = [6, 7, 1];
    let hatch = Some("base:item_out");
    w.old.hatch(cell(socket) as usize, 0, hatch).unwrap();
    w.new.run(|s| s.hatch(at(6, 7, 1), EAST, hatch)).unwrap();
    let (mut recipes, mut reserved) = (std::collections::BTreeSet::new(), 0);
    for tick in 0..2400 {
        w.compare(tick);
        match tick {
            // Stopped in the middle of a batch, which it still finishes.
            430 | 777 => {
                w.old.stop(cell([5, 1, 0]) as usize).unwrap();
                w.new.run(|s| s.stop(at(5, 1, 0), tick == 430)).unwrap();
            }
            // Between two rounds.
            501 => {
                let c = json!({"resource":"base:copper_ingot","mode":1,"rate":1});
                let (chest, config) =
                    (cell([18, 2, 0]) as usize, serde_json::from_value(c.clone()));
                w.old.configure(chest, 2, config.unwrap()).unwrap();
                let config: Config = serde_json::from_value(c).unwrap();
                w.new
                    .run(|s| s.port(at(18, 2, 0), WEST, Some(&config)))
                    .unwrap();
            }
            1501 => {
                let chest = cell([18, 2, 0]) as usize;
                let c = json!({"mode":3,"rate":7});
                w.old
                    .configure(chest, 2, serde_json::from_value(c).unwrap())
                    .unwrap();
                let config = Config {
                    resource: None,
                    mode: 3,
                    rate: 7,
                };
                w.new
                    .run(|s| s.port(at(18, 2, 0), WEST, Some(&config)))
                    .unwrap();
            }
            902 => w.place([8, 1, 0], None, 0),
            1303 => w.place([8, 1, 0], Some(PIPE), E | W),
            _ => {}
        }
        w.old.step();
        w.new.step(1);
        let furnace = machine(&w.new.records, id_at(&w.new.sim, at(14, 1, 0)));
        recipes.insert(furnace["recipe"].to_string());
        // An output held back by what the running batch has reserved is the old core's
        // own report; that it stays out of the stock is compared above.
        let pump = w.old.status(Some(cell([0, 9, 0]) as usize));
        reserved += (pump["slots"]["base:water"]["reserved"] != 0) as u32;
    }
    w.compare(2400);
    // The comparison is worth something only if all of it happened.
    assert!(recipes.len() >= 4, "{recipes:?}");
    assert!(reserved > 40, "{reserved}");
    assert!(w.new.moves > 60, "{}", w.new.moves);
    let has = |p, id| stock(&w.new.sim, p, id);
    assert!(has(at(9, 1, 0), "base:crushed") > 50);
    assert_eq!(has(at(18, 2, 0), "base:copper_ingot"), 6);
    assert!(has(at(18, 2, 0), "base:tin_ingot") > 0);
    assert_eq!(has(at(8, 7, 1), "base:brick"), 4);
    assert_eq!(has(at(0, 9, 0), "base:water"), 2000);
}
