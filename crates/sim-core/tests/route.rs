// The whole stock-world route on the real start map: from an empty stock to the
// quest that opens LV, driven through the same calls the client makes. Every call
// and every tick checks the stock against a ledger kept here from the pack's own
// numbers, so what goes in and out of the stock adds up item by item.
use serde_json::{json, Value};
use sim_core::factory::{live::Live, Registry, Scenario};
use std::collections::BTreeMap as Map;

const E: u8 = 1;
const S: u8 = 2;
const W: u8 = 4;
const N: u8 = 8;
fn at(x: u32, y: u32) -> u32 {
    x + 64 * y
}
const TREE: u32 = 1753;
const ROCK: u32 = 1763;
const COPPER: u32 = 2150;
const TIN: u32 = 2337;
const IRON: u32 = 2408;

struct Game {
    f: Live,
    pack: Value,
    kinds: Vec<String>,
    base: u32,
    want: Map<String, i64>,
    last: Option<Value>,
}
impl Game {
    fn new() -> Self {
        let pack: Value =
            serde_json::from_str(include_str!("../../../public/mods/base.json")).unwrap();
        // The packs the game loads (public/pack.json).
        let demo = serde_json::from_str(include_str!("../../../public/mods/demo.json")).unwrap();
        let reg =
            Registry::load(vec![serde_json::from_value(pack.clone()).unwrap(), demo]).unwrap();
        let kinds = reg.machines.keys().cloned().collect();
        let world: Scenario =
            serde_json::from_str(include_str!("../../../public/start.json")).unwrap();
        Game {
            f: Live::new(reg, world, None).unwrap(),
            pack,
            kinds,
            base: 0,
            want: Map::new(),
            last: None,
        }
    }
    fn find(&self, list: &str, id: &str) -> Value {
        self.pack[list]
            .as_array()
            .unwrap()
            .iter()
            .find(|x| x["id"] == id)
            .unwrap_or_else(|| panic!("{id}"))
            .clone()
    }
    fn add(&mut self, amounts: &Value, times: i64) {
        for (id, n) in amounts.as_object().unwrap() {
            *self.want.entry(id.clone()).or_default() += times * n.as_i64().unwrap()
        }
    }
    fn check(&self) {
        let got = self.f.status(None)["stock"].clone();
        let want: Map<_, _> = self.want.iter().filter(|(_, &n)| n != 0).collect();
        assert_eq!(
            got,
            json!(want),
            "stock off the ledger at tick {}",
            self.f.status(None)["tick"]
        );
    }
    fn held(&self, id: &str) -> i64 {
        self.want.get(id).copied().unwrap_or(0)
    }
    fn queued(&self) -> (Option<String>, u64) {
        let q = self.f.status(None)["queue"].clone();
        let q = q.as_array().unwrap();
        (
            q.first().map(|o| o["craft"].as_str().unwrap().to_owned()),
            q.iter().map(|o| o["count"].as_u64().unwrap()).sum(),
        )
    }
    // Run ticks: hand crafts finishing and gatherings ending are booked as they happen.
    fn run(&mut self, n: u32) {
        for _ in 0..n {
            let (front, before) = self.queued();
            self.f.step();
            let (_, after) = self.queued();
            if after < before {
                let out = self.find("crafts", &front.unwrap())["outputs"].clone();
                self.add(&out, (before - after) as i64)
            }
            if let Some(h) = self.f.harvest() {
                assert!(h["error"].is_null(), "{h}");
                let spot = self.find("spots", h["spot"].as_str().unwrap());
                self.add(&spot["yields"], 1);
                if let Some(t) = h["broke"].as_str() {
                    *self.want.get_mut(t).unwrap() -= 1
                }
                self.last = Some(h)
            }
            self.check()
        }
    }
    fn done(&self) -> Value {
        self.f.status(None)["quests"].clone()
    }
    fn has(&self, quest: &str) -> bool {
        self.done().as_array().unwrap().iter().any(|q| q == quest)
    }
    fn gather(&mut self, cell: u32, tool: Option<&str>, n: u32) {
        for _ in 0..n {
            if let Some(t) = tool {
                if self.held(t) == 0 {
                    self.make(&format!("base:craft_{}", &t[5..]), 1)
                }
            }
            self.f.gather(cell as usize, tool).unwrap();
            self.last = None;
            while self.last.is_none() {
                self.run(1)
            }
        }
    }
    fn logs(&mut self, n: i64) {
        while self.held("base:log") < n {
            let axe = (self.held("base:axe") > 0).then_some("base:axe");
            self.gather(TREE, axe, 1)
        }
    }
    // Queue a hand craft and wait for the whole queue.
    fn make(&mut self, craft: &str, n: u32) {
        let c = self.find("crafts", craft);
        if craft != "base:craft_axe" && craft != "base:craft_pickaxe" {
            for (id, k) in c["inputs"].as_object().unwrap() {
                let need = k.as_i64().unwrap() * n as i64;
                if id == "base:log" {
                    self.logs(need)
                }
                assert!(self.held(id) >= need, "{craft} needs {need} {id}");
            }
        } else {
            self.logs(3 * n as i64)
        }
        self.f.order(craft, n).unwrap();
        self.add(&c["inputs"], -(n as i64));
        self.check();
        while self.queued().1 > 0 {
            self.run(1)
        }
    }
    fn build(&mut self, edits: &[(u32, &str, u8)]) {
        let list: Vec<Value> = edits
            .iter()
            .map(|&(cell, id, links)| {
                let k = 1 + self.kinds.iter().position(|s| s == id).unwrap();
                json!([cell, k, links])
            })
            .collect();
        let cmd =
            serde_json::from_value(json!({"op":"edit","base":self.base,"edits":list})).unwrap();
        self.f.edit_with(cmd, None).unwrap();
        self.base += 1;
        for &(_, id, _) in edits {
            let cost = self.find("machines", id)["cost"].clone();
            self.add(&cost, -1)
        }
        self.check()
    }
    fn refused(&mut self, cell: u32, id: &str) -> String {
        let k = 1 + self.kinds.iter().position(|s| s == id).unwrap();
        let cmd =
            serde_json::from_value(json!({"op":"edit","base":self.base,"edits":[[cell,k,0]]}))
                .unwrap();
        self.f.edit_with(cmd, None).unwrap_err()
    }
    fn carry(&mut self, cell: u32, id: &str, n: u32, take: bool) -> i64 {
        let v = self.f.carry(cell as usize, id, n, take).unwrap();
        let moved = v["moved"].as_i64().unwrap();
        *self.want.entry(id.to_owned()).or_default() += if take { moved } else { -moved };
        self.check();
        moved
    }
    fn slot(&self, cell: u32, id: &str) -> u64 {
        self.f.status(Some(cell as usize))["slots"][id]["stock"]
            .as_u64()
            .unwrap_or(0)
    }
    // Smelt ore in the stone furnace, up to a slot at a time, and take the ingots.
    fn smelt(&mut self, furnace: u32, ore: &str, ingot: &str, mut n: u32) {
        while n > 0 {
            let k = n.min(16);
            self.logs(k as i64);
            assert_eq!(self.carry(furnace, ore, k, false), k as i64);
            assert_eq!(self.carry(furnace, "base:log", k, false), k as i64);
            while self.slot(furnace, ingot) < k as u64 {
                self.run(20)
            }
            assert_eq!(self.carry(furnace, ingot, k, true), k as i64);
            n -= k
        }
    }
}

#[test]
fn from_an_empty_stock_to_lv() {
    let mut g = Game::new();
    g.check();
    assert_eq!(g.done(), json!([]));
    // Primitive age: logs by hand, a bench, tools.
    g.gather(TREE, None, 4);
    g.run(1);
    assert!(g.has("base:q01_wood"));
    g.build(&[(at(10, 10), "base:bench", 0)]);
    g.run(1);
    assert!(g.has("base:q02_bench"));
    g.make("base:craft_pickaxe", 1);
    g.make("base:craft_axe", 1);
    g.run(1);
    assert!(g.has("base:q03_tools"));
    g.gather(ROCK, Some("base:pickaxe"), 8);
    g.gather(COPPER, Some("base:pickaxe"), 3);
    g.gather(TIN, Some("base:pickaxe"), 1);
    g.run(1);
    assert!(g.has("base:q04_ore"));
    let furnace = at(12, 10);
    g.build(&[(furnace, "base:furnace", 0)]);
    g.run(1);
    assert!(g.has("base:q05_furnace"));
    // 28 bronze plates by hand: 56 bronze ingots from 42 copper and 14 tin.
    g.gather(COPPER, Some("base:pickaxe"), 39);
    g.gather(TIN, Some("base:pickaxe"), 13);
    g.smelt(furnace, "base:ore", "base:copper_ingot", 42);
    g.smelt(furnace, "base:tin_ore", "base:tin_ingot", 14);
    g.run(1);
    assert!(g.has("base:q06_ingots"));
    g.gather(ROCK, Some("base:pickaxe"), 2);
    g.make("base:craft_hammer", 1);
    g.make("base:craft_bronze", 14);
    g.make("base:craft_bronze_plate", 28);
    g.run(1);
    assert!(g.has("base:q07_bronze"));
    // Steam: a well and a boiler, joined by a fluid pipe.
    g.make("base:craft_fitting", 6);
    g.gather(ROCK, Some("base:pickaxe"), 36);
    g.logs(2);
    let boiler = at(12, 14);
    g.build(&[
        (at(10, 14), "base:well", 0),
        (at(11, 14), "base:fluid_pipe", E | W),
        (boiler, "base:boiler", 0),
    ]);
    g.run(1);
    assert!(g.has("base:q08_steam"));
    g.build(&[
        (at(13, 14), "base:fluid_pipe", E | W),
        (at(14, 14), "base:fluid_pipe", E | W | S),
        (at(15, 14), "base:steam_furnace", 0),
    ]);
    g.run(1);
    assert!(g.has("base:q09_steam_furnace"));
    // The bronze line: steam down the west side, items down the east side.
    g.logs(10);
    let (alloy, hammer, chest, rack) = (at(15, 18), at(15, 21), at(18, 21), at(16, 23));
    let mut line = vec![
        (alloy, "base:alloy_smelter", 0),
        (hammer, "base:forge_hammer", 0),
        (chest, "base:chest", 0),
        (rack, "base:chest", 0),
        (at(14, 18), "base:fluid_pipe", N | E | S),
        (at(14, 21), "base:fluid_pipe", N | E),
    ];
    for y in [15, 16, 17, 19, 20] {
        line.push((at(14, y), "base:fluid_pipe", N | S))
    }
    let item = "base:item_pipe";
    line.extend([
        (at(17, 14), item, W | S),
        (at(17, 15), item, N | W | S),
        (at(17, 16), item, N | S),
        (at(17, 17), item, N | W | S),
        (at(16, 16), item, N | S),
        (at(16, 17), item, N | E | W | S),
        (at(15, 17), item, E | S),
        (at(17, 18), item, N | S | W),
        (at(17, 19), item, N | S),
        (at(17, 20), item, N | W),
        (at(16, 20), item, E | W | S),
        (at(15, 20), item, E | S),
        (at(17, 21), item, W | E),
        (at(16, 22), item, N | S),
    ]);
    g.build(&line);
    g.run(1);
    assert!(g.has("base:q10_line"));
    // LV stays locked until the delivery.
    assert_eq!(g.refused(at(30, 10), "base:press"), "locked");
    // Ores into the steam furnace, logs into the boiler; plates come out in the chests.
    let sf = at(15, 14);
    g.gather(COPPER, Some("base:pickaxe"), 20);
    g.gather(TIN, Some("base:pickaxe"), 4);
    g.gather(IRON, Some("base:pickaxe"), 10);
    g.carry(sf, "base:ore", 12, false);
    g.carry(sf, "base:tin_ore", 4, false);
    g.carry(sf, "base:iron_ore", 10, false);
    let mut ticks = 0;
    while g.slot(rack, "base:iron_plate") < 10 || g.slot(chest, "base:bronze_plate") < 10 {
        if g.slot(boiler, "base:log") < 4 {
            g.logs(12);
            g.carry(boiler, "base:log", 12, false);
        }
        g.run(20);
        ticks += 20;
        assert!(ticks < 20000, "line stalled");
    }
    // Copper for the circuits: the alloy smelter holds it, having no tin left.
    g.carry(sf, "base:ore", 8, false);
    while g.slot(alloy, "base:copper_ingot") < 8 {
        if g.slot(boiler, "base:log") < 4 {
            g.logs(12);
            g.carry(boiler, "base:log", 12, false);
        }
        g.run(20)
    }
    g.carry(alloy, "base:copper_ingot", 8, true);
    g.carry(chest, "base:bronze_plate", 10, true);
    g.carry(rack, "base:iron_plate", 10, true);
    g.run(1);
    assert!(g.has("base:q11_iron"));
    g.make("base:craft_circuit", 4);
    g.run(1);
    assert!(g.has("base:q12_circuit"));
    let v = g.f.deliver("base:lv").unwrap();
    g.add(&g.find("quests", "base:lv")["have"].clone(), -1);
    g.check();
    assert_eq!(v["quests"].as_array().unwrap().len(), 13);
    // LV is open: the press is made of iron plates, stone and a circuit, and only
    // short of them now.
    assert_eq!(g.refused(at(30, 10), "base:press"), "cost");
    eprintln!("route took {} ticks", g.f.status(None)["tick"]);
}
